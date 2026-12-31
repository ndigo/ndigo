/**
 * LibSQL-backed {@link OutboxStore} — the transactional outbox on the
 * application's data source.
 *
 * **Construction is the wiring.** Hand the store the *same client* the
 * application's `DrizzleDataSource` uses, and an `append()` made inside a
 * `@transactional` method writes through that connection — joining the open
 * `BEGIN`/`COMMIT`/`ROLLBACK` bracket `DrizzleTransactionManager` runs. The
 * side effect therefore commits or rolls back with the business data; the
 * `OutboxRelay` publishes what actually committed:
 *
 * ```ts
 * class OrderService {
 *     transactionManager: TransactionManager;
 *     readonly #outbox: LibSQLOutboxStore;
 *
 *     @transactional()
 *     async placeOrder(order: Order): Promise<void> {
 *         await this.#repo.save(order);
 *         await this.#outbox.append({ type: 'order.placed', payload: { id: order.id } });
 *         // commit ⇒ relay publishes; throw ⇒ neither survives
 *     }
 * }
 * ```
 *
 * Claims are lease-based (`claimPending` sets a lease; expired leases are
 * re-claimable), so a crashed relay or failed publish re-surfaces the entry —
 * at-least-once, consumers subscribe idempotently. Published rows
 * are retained until `prunePublished`.
 *
 * Same options/dispose semantics as the sibling durable stores: owned
 * URL-created clients, borrowed injected clients unless `ownsClient`.
 * By default construction starts schema provisioning eagerly (as before);
 * pass `autoInitialize: false` to defer all SQL past `beforeStart`
 * migrations/pragmas, then call `await outbox.initialize()` (or rely on the
 * first operation outside a transaction). The DDL is idempotent and
 * `SQLITE_BUSY` retried, so concurrent slots booting together are safe.
 */
import type { Client } from '@libsql/client';
import { createLibSQLClient } from './_libsql-client';
import type { LibSQLConnectionOptions } from './libsql-connection-options';
import { SqliteBusyRetrier, SqliteSchemaReady, type SqliteBusyRetryOptions } from './sqlite-busy';
import { IllegalStateError } from '@ndigo/core';
import { randomUUID } from 'node:crypto';
import type { JobId } from '@ndigo/jobs';
import {
    parseJobPayload,
    serializeJobPayload,
    type OutboxAppendInput,
    type OutboxClaimOptions,
    type OutboxEntry,
    type OutboxStore,
} from '@ndigo/jobs';

/** Table/column layout (column names stay stable for migrations). One
 * statement each — `execute` is single-statement; schema DDL runs through
 * `batch`. */
const TABLE = 'ndigo_outbox';
const SCHEMA: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  lease_expires_at INTEGER,
  published_at INTEGER,
  max_attempts INTEGER,
  timeout_ms INTEGER
)`,
    `CREATE INDEX IF NOT EXISTS ${TABLE}_pending ON ${TABLE} (published_at, occurred_at)`,
];

const DEFAULT_CLAIM_LIMIT = 100;
const DEFAULT_LEASE_MS = 60_000;

/**
 * Row shape of {@link LibSQLOutboxStore}'s `RETURNING` clause, positionally.
 */
type Row = [
    id: string,
    type: string,
    payload: string,
    occurredAt: number,
    maxAttempts: number | null,
    timeoutMs: number | null,
];

/**
 * Options for {@link LibSQLOutboxStore}.
 *
 * @example
 * ```ts
 * const value = {} as LibSQLOutboxStoreInit;
 * ```
 */
export interface LibSQLOutboxStoreInit extends LibSQLConnectionOptions {
    /**
     * The application's libsql client — pass the `DrizzleDataSource.client`
     * to join `@transactional` boundaries. Borrowed by default.
     */
    client?: Client;
    /** Transfer ownership of an injected client; defaults to false. */
    ownsClient?: boolean;
    /**
     * Retry policy for transient SQLite busy/locked contention
     * (`SQLITE_BUSY`): event-loop-yielding pauses between attempts (default
     * 20 attempts × 25 ms). Set `{ attempts: 1 }` to disable retries.
     */
    busyRetry?: SqliteBusyRetryOptions;
    /** Id factory override; defaults to `crypto.randomUUID`. */
    idFactory?: () => string;
    /**
     * Clock override (`() => epoch ms`) for `occurredAt`, claim-lease expiry,
     * `publishedAt`, and prune cutoffs; defaults to `Date.now`. Lets lease
     * expiry tests advance time deterministically instead of spying on
     * `Date.now`.
     */
    clock?: () => number;
    /**
     * Whether construction starts schema provisioning eagerly (default
     * `true`, the historical behavior). Set `false` when the store is wired
     * during configuration instantiation and the table must wait for
     * `beforeStart` migrations/pragmas: construction then performs no SQL and
     * `await initialize()` provisions the table (operations before that
     * still ensure lazily, but a lazy first use inside an open transaction
     * would join — and roll back with — that transaction; call
     * `initialize()` before transactional work).
     */
    autoInitialize?: boolean;
}

/**
 * Durable {@link OutboxStore} on libSQL. By default construction starts
 * schema provisioning eagerly; with `autoInitialize: false` construction
 * performs no SQL and {@link LibSQLOutboxStore.initialize} (idempotent)
 * provisions the table when called, falling back to lazy ensure on first
 * operation — safe under concurrent slots. Clients created by the store are
 * owned, injected clients are borrowed by default.
 *
 * @example
 * ```ts
 * import { LibSQLOutboxStore } from '@ndigo/orm-drizzle';
 *
 * const outbox = new LibSQLOutboxStore();
 * const entry = await outbox.append({ type: 'order.placed', payload: { id: 1 } });
 *
 * console.log(entry.type); // 'order.placed'
 * console.log(await outbox.size()); // 1
 * await outbox.destroy();
 * ```
 */
export class LibSQLOutboxStore implements OutboxStore {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "LibSQLOutboxStore".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object LibSQLOutboxStore]"
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLOutboxStore';
    }

    readonly #client: Client;
    readonly #retry: SqliteBusyRetrier;
    readonly #schema: SqliteSchemaReady;
    readonly #ownsClient: boolean;
    readonly #idFactory: () => string;
    readonly #clock: () => number;
    #ready: Promise<void> | null = null;
    #disposed = false;

    /**
     * @param init - The data-source client (recommended), or url/authToken
     *   to create an owned client (url defaults to `':memory:'`).
     */
    constructor(init: LibSQLOutboxStoreInit = {}) {
        this.#client = init.client ?? createLibSQLClient(init);
        this.#ownsClient = init.client === undefined || init.ownsClient === true;
        this.#idFactory = init.idFactory ?? randomUUID;
        this.#clock = init.clock ?? Date.now;
        this.#retry = new SqliteBusyRetrier(init.busyRetry);
        this.#schema = new SqliteSchemaReady(this.#client, SCHEMA, this.#retry);
        if (init.autoInitialize !== false) {
            // Historical eager behavior: construction starts provisioning; a
            // failed attempt clears the schema memo so the next operation
            // retries DDL.
            this.#schema.start();
        }
    }

    /**
     * Explicit, idempotent provisioning of the outbox table (and the
     * in-place columns upgrade for pre-existing tables). Pair with
     * `autoInitialize: false` to keep DDL out of the construction window and
     * call this after `beforeStart` migrations and pool pragmas (before any
     * transactional append); operations fall back to lazy ensure if you do
     * not. Safe when concurrent slots initialize the same file:
     * `CREATE TABLE IF NOT EXISTS` plus the shared event-loop-yielding
     * `SQLITE_BUSY` retry.
     *
     * @returns A promise that resolves once the schema exists.
     */
    async initialize(): Promise<void> {
        this.#assertOpen();
        await this.#ensureReady();
    }

    /**
     * Records one side effect.
     *
     * @param input - Type, payload, and optional per-job `maxAttempts` / `timeoutMs`.
     * @returns The stored entry.
     */
    async append(input: OutboxAppendInput): Promise<OutboxEntry> {
        await this.#ensureReady();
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
        await this.#retry.execute(this.#client, {
            sql: `INSERT INTO ${TABLE} (id, type, payload, occurred_at, max_attempts, timeout_ms) VALUES (?, ?, ?, ?, ?, ?)`,
            args: [
                entry.id,
                entry.type,
                serializeJobPayload(entry.payload),
                entry.occurredAt,
                entry.maxAttempts ?? null,
                entry.timeoutMs ?? null,
            ],
        });
        return entry;
    }

    /**
     * Leases up to `limit` unpublished entries.
     *
     * @param options - Claim window.
     * @returns The claimed entries.
     */
    async claimPending(options: OutboxClaimOptions = {}): Promise<OutboxEntry[]> {
        await this.#ensureReady();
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
        const result = await this.#retry.execute(this.#client, {
            sql: `UPDATE ${TABLE}
                  SET lease_expires_at = ?
                  WHERE id IN (
                    SELECT id FROM ${TABLE}
                    WHERE published_at IS NULL
                      AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
                    ORDER BY occurred_at ASC, id ASC
                    LIMIT ?
                  )
                  RETURNING id, type, payload, occurred_at, max_attempts, timeout_ms`,
            args: [now + leaseMs, now, limit],
        });
        // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
        return result.rows.map((row) => decodeRow(row as unknown as Row));
    }

    /**
     * Marks an entry as published.
     *
     * @param id - The entry identifier.
     * @returns A promise that resolves once marked.
     */
    async markPublished(id: JobId): Promise<void> {
        await this.#ensureReady();
        this.#assertOpen();
        await this.#retry.execute(this.#client, {
            sql: `UPDATE ${TABLE} SET published_at = ? WHERE id = ?`,
            args: [this.#clock(), id],
        });
    }

    /**
     * Deletes published entries older than the given age.
     *
     * @param olderThanMs - Age in milliseconds.
     * @returns Number of pruned entries.
     */
    async prunePublished(olderThanMs: number): Promise<number> {
        await this.#ensureReady();
        this.#assertOpen();
        const result = await this.#retry.execute(this.#client, {
            sql: `DELETE FROM ${TABLE} WHERE published_at IS NOT NULL AND published_at <= ?`,
            args: [this.#clock() - olderThanMs],
        });
        return result.rowsAffected;
    }

    /**
     * Number of unpublished entries — the relay delivery backlog. Published
     * rows stay in `ndigo_outbox` until `prunePublished` and are not counted
     * here, so 0 means the backlog is drained, not that the table is empty.
     *
     * @returns The pending (unpublished) count.
     */
    async size(): Promise<number> {
        await this.#ensureReady();
        this.#assertOpen();
        const result = await this.#retry.execute(this.#client, {
            sql: `SELECT COUNT(*) FROM ${TABLE} WHERE published_at IS NULL`,
            args: [],
        });
        return Number(result.rows[0]?.[0] ?? 0);
    }

    /**
     * Release this store. Idempotent; closes only owned clients. Later
     * operations reject with a disposed-store error, including when the
     * client is borrowed. Pending operations are not drained; stop the relay
     * first.
     */
    async destroy(): Promise<void> {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        if (this.#ownsClient) {
            this.#client.close();
        }
    }

    /**
     * Awaits schema provisioning plus the idempotent column upgrade for
     * existing `ndigo_outbox` tables created before job options were added.
     */
    async #ensureReady(): Promise<void> {
        if (this.#ready === null) {
            const ready = this.#ensureColumns();
            this.#ready = ready;
            void ready.catch(() => {
                if (this.#ready === ready) {
                    this.#ready = null;
                }
            });
        }
        await this.#ready;
    }

    async #ensureColumns(): Promise<void> {
        await this.#schema.ensure();
        const columns = await this.#retry.execute(this.#client, `PRAGMA table_info("${TABLE}")`);
        const names = new Set((columns.rows as Record<string, unknown>[]).map((row) => String(row.name)));
        for (const [column, ddl] of [
            ['max_attempts', 'max_attempts INTEGER'],
            ['timeout_ms', 'timeout_ms INTEGER'],
        ] as const) {
            if (names.has(column)) {
                continue;
            }
            try {
                // oxlint-disable-next-line no-await-in-loop -- DDL upgrades run sequentially on the single-writer SQLite file
                await this.#retry.execute(this.#client, `ALTER TABLE ${TABLE} ADD COLUMN ${ddl}`);
            } catch (error) {
                // Two stores opening an old table can race the ALTER: if the
                // column now exists, the loser reached the wanted state.
                // oxlint-disable-next-line no-await-in-loop -- the post-race re-check must run inside this catch
                const after = await this.#retry.execute(this.#client, `PRAGMA table_info("${TABLE}")`);
                const afterNames = new Set((after.rows as Record<string, unknown>[]).map((row) => String(row.name)));
                if (!afterNames.has(column)) {
                    throw error;
                }
            }
        }
    }

    #assertOpen(): void {
        if (this.#disposed) {
            throw new IllegalStateError('libsql outbox store is disposed');
        }
    }
}

/**
 * Decodes one `RETURNING` row into an {@link OutboxEntry}.
 *
 * @param row - The positional row.
 * @returns The entry.
 */
function decodeRow(row: Row): OutboxEntry {
    return {
        id: row[0],
        type: row[1],
        payload: parseJobPayload(row[2]),
        occurredAt: Number(row[3]),
        ...(row[4] !== null && row[4] !== undefined ? { maxAttempts: Number(row[4]) } : {}),
        ...(row[5] !== null && row[5] !== undefined ? { timeoutMs: Number(row[5]) } : {}),
    };
}
