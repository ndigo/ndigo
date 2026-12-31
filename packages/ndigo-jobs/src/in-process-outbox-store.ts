/**
 * The in-process reference outbox store (development and tests).
 */
import { FrameworkError, chainComparisons, compareBy, stringComparator } from '@ndigo/core';
import { Heap } from '@ndigo/collections';
import { randomUUID } from 'node:crypto';
import type { JobId } from './job';
import type { OutboxAppendInput, OutboxClaimOptions, OutboxEntry, OutboxStore } from './outbox';
import { parseJobPayload, serializeJobPayload } from './request';

/**
 * A stored entry plus its relay state. `leaseExpiresAt` is set while a relay
 * claim is outstanding; `publishedAt` once publication succeeded.
 */
interface StoredOutboxEntry {
    entry: OutboxEntry;
    leaseExpiresAt?: number;
    publishedAt?: number;
}

/**
 * Options for {@link InProcessOutboxStore}.
 *
 * @example
 * ```ts
 * const value = {} as InProcessOutboxStoreInit;
 * ```
 */
export interface InProcessOutboxStoreInit {
    /** Clock override for deterministic tests; defaults to `Date.now`. */
    clock?: () => number;
    /** Id factory override; defaults to `crypto.randomUUID`. */
    idFactory?: () => string;
}

const DEFAULT_CLAIM_LIMIT = 100;
const DEFAULT_LEASE_MS = 60_000;

/**
 * Map-backed {@link OutboxStore} with the full claim/lease semantics but **no
 * transaction to join**: `append` succeeds unconditionally, so it is a test
 * double and development default, not a correctness guarantee.
 * Entries vanish with the process.
 *
 * @example
 * ```ts
 * import { InProcessOutboxStore } from '@ndigo/jobs';
 *
 * const store = new InProcessOutboxStore({ clock: () => 1_000 });
 * const entry = await store.append({ type: 'email.send', payload: { to: 'ada@example.com' } });
 * const claimed = await store.claimPending({ limit: 10 });
 *
 * console.log(entry.occurredAt); // 1000
 * console.log(claimed.length); // 1
 * console.log(await store.size()); // 1 (unpublished)
 * ```
 */
export class InProcessOutboxStore implements OutboxStore {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "InProcessOutboxStore".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InProcessOutboxStore]"
     */
    get [Symbol.toStringTag](): string {
        return 'InProcessOutboxStore';
    }

    readonly #entries = new Map<JobId, StoredOutboxEntry>();
    readonly #clock: () => number;
    readonly #idFactory: () => string;
    #closed = false;

    /**
     * Creates a store with optional clock/id overrides.
     *
     * @param init - Clock/id overrides for deterministic tests.
     */
    constructor(init: InProcessOutboxStoreInit = {}) {
        this.#clock = init.clock ?? Date.now;
        this.#idFactory = init.idFactory ?? randomUUID;
    }

    /**
     * Records one side effect.
     *
     * @param input - Type, payload, and optional per-job `maxAttempts` / `timeoutMs`.
     * @returns The stored entry (with id and `occurredAt`).
     */
    async append(input: OutboxAppendInput): Promise<OutboxEntry> {
        this.#assertOpen();
        if (
            input === null ||
            typeof input !== 'object' ||
            typeof input.type !== 'string' ||
            input.type.trim().length === 0
        ) {
            throw new TypeError(`outbox append: 'type' must be a non-empty string, got ${JSON.stringify(input?.type)}`);
        }
        if (input.maxAttempts !== undefined && (!Number.isSafeInteger(input.maxAttempts) || input.maxAttempts < 1)) {
            throw new TypeError(
                `outbox append: maxAttempts must be a positive integer, got ${String(input.maxAttempts)}`
            );
        }
        if (input.timeoutMs !== undefined && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1)) {
            throw new TypeError(`outbox append: timeoutMs must be a positive integer, got ${String(input.timeoutMs)}`);
        }
        const entry: OutboxEntry = {
            id: this.#idFactory(),
            type: input.type,
            payload: parseJobPayload(serializeJobPayload(input.payload)),
            occurredAt: this.#clock(),
            ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        };
        this.#entries.set(entry.id, { entry });
        return structuredClone(entry);
    }

    /**
     * Leases up to `limit` unpublished entries whose lease is absent or
     * expired, in `occurredAt` order.
     *
     * @param options - Claim window.
     * @returns The claimed entries.
     */
    async claimPending(options: OutboxClaimOptions = {}): Promise<OutboxEntry[]> {
        this.#assertOpen();
        const limit = options.limit ?? DEFAULT_CLAIM_LIMIT;
        const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
        if (!Number.isSafeInteger(limit) || limit < 1) {
            throw new TypeError(`outbox claim: limit must be a positive integer, got ${String(options.limit)}`);
        }
        if (!Number.isFinite(leaseMs) || leaseMs <= 0) {
            throw new TypeError(`outbox claim: leaseMs must be a positive number, got ${String(options.leaseMs)}`);
        }

        const now = this.#clock();
        const filtered = [...this.#entries.values()].filter(
            (stored) =>
                stored.publishedAt === undefined &&
                (stored.leaseExpiresAt === undefined || stored.leaseExpiresAt <= now)
        );
        const heap = new Heap<(typeof filtered)[number]>(
            chainComparisons(
                compareBy(
                    (stored) => stored.entry.occurredAt,
                    (left, right) => left - right
                ),
                compareBy((stored) => stored.entry.id, stringComparator.compare)
            )
        );
        for (const stored of filtered) heap.push(stored);
        const claimable = [];
        for (let i = 0; i < limit && heap.size > 0; i++) {
            claimable.push(heap.pop() as (typeof filtered)[number]);
        }

        const claimed: OutboxEntry[] = [];
        for (const stored of claimable) {
            stored.leaseExpiresAt = now + leaseMs;
            claimed.push(structuredClone(stored.entry));
        }
        return claimed;
    }

    /**
     * Marks an entry as published.
     *
     * @param id - The entry identifier.
     * @returns A promise that resolves once the entry is marked.
     */
    async markPublished(id: JobId): Promise<void> {
        this.#assertOpen();
        const stored = this.#entries.get(id);
        if (stored !== undefined) {
            stored.publishedAt = this.#clock();
        }
    }

    /**
     * Deletes published entries older than the given age.
     *
     * @param olderThanMs - Age in milliseconds.
     * @returns Number of pruned entries.
     */
    async prunePublished(olderThanMs: number): Promise<number> {
        this.#assertOpen();
        const cutoff = this.#clock() - olderThanMs;
        let pruned = 0;
        for (const [id, stored] of this.#entries) {
            if (stored.publishedAt !== undefined && stored.publishedAt <= cutoff) {
                this.#entries.delete(id);
                pruned += 1;
            }
        }
        return pruned;
    }

    /**
     * Number of unpublished entries.
     *
     * @returns The pending count.
     */
    async size(): Promise<number> {
        this.#assertOpen();
        let pending = 0;
        for (const stored of this.#entries.values()) {
            if (stored.publishedAt === undefined) {
                pending += 1;
            }
        }
        return pending;
    }

    /**
     * Releases the store's in-memory entries; idempotent.
     *
     * @returns A promise that resolves once the store is closed.
     */
    async destroy(): Promise<void> {
        this.#closed = true;
        this.#entries.clear();
    }

    #assertOpen(): void {
        if (this.#closed) {
            throw new FrameworkError('InProcessOutboxStore is closed — a closed store accepts no operations');
        }
    }
}
