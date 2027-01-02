/**
 * LibSQL-backed {@link RateLimiter} — fixed-window budgets in a shared
 * SQLite/libSQL database, so every process on one database file (or remote
 * libSQL URL) counts against the same limits without Redis.
 *
 * One row per budget in the fixed `ndigo_rate_limits` table:
 * - **Atomic accounting** — one `INSERT … ON CONFLICT DO UPDATE … RETURNING`
 *   statement increments a live bucket or resets an expired one, so concurrent
 *   writers from several processes cannot lose an update. `SQLITE_BUSY`
 *   contention retries with an event-loop-yielding pause.
 * - **Window** — anchored at the first request of the window (`expires_at` =
 *   first request + `windowMs`), matching the other drivers; a bucket whose
 *   `expires_at` is at or before `now` starts a fresh window at count 1.
 * - **Bounds** — expired rows are deleted by a throttled sweep, and live rows
 *   above `maxEntries` are evicted oldest-expiry first. `sweep()` runs it
 *   deterministically; `sweepIntervalMs: 0` disables automatic sweeps.
 * - **Failure policy** — fail-closed by default (the store failure rejects);
 *   `onError: 'fail-open'` logs through `@ndigo/log` and allows the request.
 *   Malformed policies always throw `RangeError`, independent of `onError`.
 *
 * The bucket is stored under `ndigo:rl:<namespace>:<windowMs>:<key>`, the same
 * key shape as `RedisRateLimiter`. The platform interceptor supplies
 * `key = <route pattern>:<peer>`, so the effective budget is
 * `(windowMs, route pattern, peer)`.
 */
import type { Client, InStatement } from '@libsql/client';
import { FrameworkError } from '@ndigo/core';
import type { AsyncDestroyable } from '@ndigo/factory';
import { getLogger } from '@ndigo/log';
import {
    validateRateLimitPolicy,
    type RateLimiter,
    type RateLimitPolicy,
    type RateLimitResult,
} from '@ndigo/rate-limit';
import { toError } from '@ndigo/util';
import { createLibSQLClient } from './_libsql-client';
import type { LibSQLConnectionOptions } from './libsql-connection-options';
import { SqliteBusyRetrier, SqliteSchemaReady, type SqliteBusyRetryOptions } from './sqlite-busy';

/** The shared fixed-window bucket table. */
const TABLE = 'ndigo_rate_limits';

/** Schema DDL: one bucket row per `(namespace, windowMs, route pattern, peer)`. */
const SCHEMA: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
  bucket TEXT PRIMARY KEY NOT NULL,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`,
    `CREATE INDEX IF NOT EXISTS ${TABLE}_expiry ON ${TABLE} (expires_at)`,
];

/**
 * Atomic consume: insert a fresh bucket at count 1, or on conflict increment a
 * live bucket (`expires_at > now`) or reset an expired one. `RETURNING` gives
 * the resulting count and window expiry in the same statement.
 */
const CONSUME_SQL = `INSERT INTO ${TABLE} (bucket, count, expires_at)
VALUES (?, 1, ?)
ON CONFLICT(bucket) DO UPDATE SET
  count = CASE WHEN ${TABLE}.expires_at <= ? THEN 1 ELSE ${TABLE}.count + 1 END,
  expires_at = CASE WHEN ${TABLE}.expires_at <= ? THEN ? ELSE ${TABLE}.expires_at END
RETURNING count, expires_at`;

const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_SWEEP_INTERVAL_MS = 30_000;
const logger = getLogger('ndigo-orm-drizzle:rate-limit');

/**
 * The DDL provisioning the shared `ndigo_rate_limits` table and its expiry
 * index, exported so an application migration can provision the same layout
 * instead of copying the compiled constant. The limiter also runs this layout
 * idempotently on first use.
 *
 * @returns The DDL statements in execution order.
 *
 * @example
 * ```ts
 * import type { Client } from '@libsql/client';
 * import { ndigoRateLimitsStatements } from '@ndigo/orm-drizzle';
 *
 * declare const client: Client;
 * for (const sql of ndigoRateLimitsStatements()) await client.execute(sql);
 * ```
 */
export function ndigoRateLimitsStatements(): readonly string[] {
    return [...SCHEMA];
}

/**
 * Options for {@link LibSQLRateLimiter}.
 *
 * @example
 * ```ts
 * const value = {} as LibSQLRateLimiterInit;
 * ```
 */
export interface LibSQLRateLimiterInit extends LibSQLConnectionOptions {
    /**
     * A borrowed libsql client (reuse an application client). Borrowed by
     * default; transfer ownership with `ownsClient`.
     */
    client?: Client;
    /** Transfer ownership of an injected client; defaults to false. */
    ownsClient?: boolean;
    /**
     * Isolates limit spaces sharing one table (default `'ndigo'`); the stored
     * bucket is `ndigo:rl:<namespace>:<windowMs>:<key>`.
     */
    namespace?: string;
    /**
     * Bucket cap (default 10 000). Expired rows are swept and live rows above
     * the cap are evicted oldest-expiry first at the sweep.
     */
    maxEntries?: number;
    /**
     * Minimum milliseconds between automatic sweeps (default 30 000); `0`
     * disables automatic sweeps (`sweep()` remains available).
     */
    sweepIntervalMs?: number;
    /**
     * Retry policy for transient SQLite busy/locked contention
     * (`SQLITE_BUSY`): event-loop-yielding pauses between attempts (default
     * 20 attempts × 25 ms). Set `{ attempts: 1 }` to disable retries.
     */
    busyRetry?: SqliteBusyRetryOptions;
    /** Injectable epoch-ms clock (defaults to `Date.now`), for deterministic window tests. */
    clock?: () => number;
    /**
     * Store-failure posture: `'fail-closed'` (default) rejects the consume;
     * `'fail-open'` logs through `@ndigo/log` and allows the request. Malformed
     * policies always throw `RangeError`.
     */
    onError?: 'fail-closed' | 'fail-open';
}

/**
 * The count of rows a {@link LibSQLRateLimiter.sweep} removed.
 *
 * @example
 * ```ts
 * const result: RateLimitSweepResult = { expired: 2, evicted: 0 };
 * ```
 */
export interface RateLimitSweepResult {
    /** Rows deleted because their window had expired. */
    readonly expired: number;
    /** Live rows evicted to bring the table back under `maxEntries`. */
    readonly evicted: number;
}

/**
 * Shared-file {@link RateLimiter} on libSQL/SQLite. Construct independently
 * in every process pointing at the same database; the `ndigo_rate_limits`
 * rows are the shared truth. Clients created by the limiter are owned;
 * injected clients are borrowed unless `ownsClient: true`.
 *
 * @example
 * ```ts
 * import { LibSQLRateLimiter } from '@ndigo/orm-drizzle';
 *
 * const limiter = new LibSQLRateLimiter({ url: 'file:./app.db' });
 * const policy = { limit: 2, windowMs: 60_000 };
 * const allowed: boolean[] = [];
 * for (let request = 0; request < 3; request += 1) {
 *     allowed.push((await limiter.consume('client-1', policy)).allowed);
 * }
 * console.log(allowed); // [true, true, false]
 * await limiter.destroy();
 * ```
 */
export class LibSQLRateLimiter implements RateLimiter, AsyncDestroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "LibSQLRateLimiter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object LibSQLRateLimiter]"
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLRateLimiter';
    }

    /** Backend identifier for diagnostics. */
    readonly kind = 'libsql';

    readonly #client: Client;
    readonly #retry: SqliteBusyRetrier;
    readonly #schema: SqliteSchemaReady;
    readonly #ownsClient: boolean;
    readonly #namespace: string;
    readonly #prefix: string;
    readonly #maxEntries: number;
    readonly #sweepIntervalMs: number;
    readonly #clock: () => number;
    readonly #onError: 'fail-closed' | 'fail-open';
    #lastSweep: number | null = null;
    #destroyed = false;

    /**
     * Creates a shared-file rate limiter over a borrowed client or an owned
     * URL-created client.
     *
     * @param init - Client/URL, namespace, bounds, retry policy, clock, and failure posture.
     * @throws TypeError or RangeError when an option is invalid.
     */
    constructor(init: LibSQLRateLimiterInit = {}) {
        const namespace = init.namespace ?? 'ndigo';
        if (typeof namespace !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(namespace)) {
            throw new TypeError(
                `LibSQLRateLimiter: namespace must be a non-empty [A-Za-z0-9._:-] string, got ${JSON.stringify(namespace)}`
            );
        }
        const maxEntries = init.maxEntries ?? DEFAULT_MAX_ENTRIES;
        if (!Number.isInteger(maxEntries) || maxEntries < 1) {
            throw new RangeError(`LibSQLRateLimiter maxEntries must be a positive integer, got ${String(maxEntries)}`);
        }
        const sweepIntervalMs = init.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
        if (!Number.isFinite(sweepIntervalMs) || sweepIntervalMs < 0) {
            throw new RangeError(
                `LibSQLRateLimiter sweepIntervalMs must be a non-negative finite number, got ${String(sweepIntervalMs)}`
            );
        }
        const onError = init.onError ?? 'fail-closed';
        if (onError !== 'fail-closed' && onError !== 'fail-open') {
            throw new TypeError("LibSQLRateLimiter onError must be 'fail-closed' or 'fail-open'");
        }
        if (init.clock !== undefined && typeof init.clock !== 'function') {
            throw new TypeError('LibSQLRateLimiter clock must be a function');
        }
        this.#client = init.client ?? createLibSQLClient(init);
        this.#ownsClient = init.client === undefined || init.ownsClient === true;
        this.#retry = new SqliteBusyRetrier(init.busyRetry);
        this.#schema = new SqliteSchemaReady(this.#client, SCHEMA, this.#retry);
        this.#schema.start();
        this.#namespace = namespace;
        this.#prefix = `ndigo:rl:${namespace}:`;
        this.#maxEntries = maxEntries;
        this.#sweepIntervalMs = sweepIntervalMs;
        this.#clock = init.clock ?? Date.now;
        this.#onError = onError;
    }

    /**
     * Accounts one request for `key` under `policy`.
     *
     * @param key - The budget key (the platform interceptor passes `<route pattern>:<peer>`).
     * @param policy - The fixed-window limit and length.
     * @returns Whether the request may proceed and, when denied, the wait before retry.
     * @throws RangeError on a malformed policy; store errors only when `onError: 'fail-closed'`.
     */
    async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
        validateRateLimitPolicy(policy);
        this.#assertOpen();
        if (key.length === 0 || key.includes(' ')) {
            throw new FrameworkError('LibSQLRateLimiter: limit key must be a non-empty space-free string');
        }
        const now = this.#clock();
        const expiresAt = now + policy.windowMs;
        try {
            await this.#schema.ensure();
            await this.#maybeSweep(now);
            const result = await this.#execute({
                sql: CONSUME_SQL,
                args: [`${this.#prefix}${policy.windowMs}:${key}`, expiresAt, now, now, expiresAt],
            });
            const row = result.rows[0];
            if (row === undefined) {
                throw new FrameworkError('LibSQLRateLimiter: consume returned no row');
            }
            const count = Number(row[0]);
            const windowExpiresAt = Number(row[1]);
            if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(windowExpiresAt)) {
                throw new FrameworkError('LibSQLRateLimiter: consume returned a malformed row');
            }
            if (count > policy.limit) {
                return { allowed: false, retryAfterMs: Math.max(0, windowExpiresAt - now) };
            }
            return { allowed: true, retryAfterMs: 0 };
        } catch (error) {
            return this.#storeFailed(error);
        }
    }

    /**
     * Deletes expired buckets and evicts the oldest-expiring live buckets
     * above `maxEntries`.
     *
     * Runs automatically at most once per `sweepIntervalMs`; exposed so an
     * operator or test can sweep deterministically.
     *
     * @param now - Sweep instant (epoch ms); defaults to the limiter clock.
     * @returns How many expired and evicted rows were removed.
     * @throws FrameworkError after `destroy`; store errors reject.
     */
    async sweep(now: number = this.#clock()): Promise<RateLimitSweepResult> {
        this.#assertOpen();
        await this.#schema.ensure();
        return this.#sweep(now);
    }

    /**
     * Seals this limiter and closes an owned client. Idempotent; borrowed
     * clients stay open.
     *
     * @returns A promise that resolves once sealed.
     */
    destroy(): Promise<void> {
        if (this.#destroyed) {
            return Promise.resolve();
        }
        this.#destroyed = true;
        if (this.#ownsClient) {
            this.#client.close();
        }
        return Promise.resolve();
    }

    #assertOpen(): void {
        if (this.#destroyed) {
            throw new FrameworkError('LibSQLRateLimiter is destroyed — a destroyed limiter accepts no operations');
        }
    }

    #execute(statement: InStatement) {
        return this.#retry.execute(this.#client, statement);
    }

    /** Throttled expired-bucket cleanup; a cleanup failure never fails the consume. */
    async #maybeSweep(now: number): Promise<void> {
        if (this.#sweepIntervalMs <= 0) {
            return;
        }
        if (this.#lastSweep !== null && now - this.#lastSweep < this.#sweepIntervalMs) {
            return;
        }
        this.#lastSweep = now;
        try {
            await this.#sweep(now);
        } catch (error) {
            logger.warn('LibSQLRateLimiter: sweep failed', {
                namespace: this.#namespace,
                error: toError(error).message,
            });
        }
    }

    async #sweep(now: number): Promise<RateLimitSweepResult> {
        const expired = await this.#execute({
            sql: `DELETE FROM ${TABLE} WHERE expires_at <= ?`,
            args: [now],
        });
        const expiredCount = Number(expired.rowsAffected ?? 0);
        const count = await this.#execute(`SELECT COUNT(*) AS total FROM ${TABLE}`);
        const total = Number(count.rows[0]?.[0] ?? 0);
        let evictedCount = 0;
        if (total > this.#maxEntries) {
            const evicted = await this.#execute({
                sql: `DELETE FROM ${TABLE} WHERE bucket IN (
                    SELECT bucket FROM ${TABLE}
                    ORDER BY expires_at ASC, bucket ASC
                    LIMIT ?
                )`,
                args: [total - this.#maxEntries],
            });
            evictedCount = Number(evicted.rowsAffected ?? 0);
        }
        return { expired: expiredCount, evicted: evictedCount };
    }

    /** Applies the failure policy: allow (logged) or rethrow. */
    #storeFailed(error: unknown): RateLimitResult {
        if (this.#onError === 'fail-closed') {
            throw error;
        }
        logger.error('LibSQLRateLimiter: allowing request — shared-store consume failed (fail-open)', toError(error), {
            namespace: this.#namespace,
        });
        return { allowed: true, retryAfterMs: 0 };
    }
}
