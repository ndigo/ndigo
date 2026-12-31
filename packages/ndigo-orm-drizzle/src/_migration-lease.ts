/**
 * The SQLite-native migration lease: one expiry-compared row in
 * `_ndigo_migration_locks`, so exactly one runner migrates at a time.
 */
import { randomUUID } from 'node:crypto';
import type { InValue } from '@libsql/client';
import { IllegalStateError } from '@ndigo/core';
import type { DrizzleDataSource } from './drizzle-data-source';
import { withSqliteBusyRetry } from './sqlite-busy';

/** The one-row lease table. */
export const MIGRATION_LOCK_TABLE = '_ndigo_migration_locks';

/** DDL for the one-row lease table. */
export const LOCK_DDL = `CREATE TABLE IF NOT EXISTS "${MIGRATION_LOCK_TABLE}" (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  holder TEXT NOT NULL,
  expires_at TEXT NOT NULL
)`;

/** The default lease duration for the migration lock. */
export const DEFAULT_LOCK_TTL_MS = 60_000;

/**
 * Validates the lease duration: a positive integer, or `undefined` for the
 * default. A zero, negative, fractional, or non-finite TTL would make the
 * lease expire immediately and defeat the one-runner-at-a-time guarantee.
 *
 * @param ttlMs - The requested lease duration in milliseconds.
 * @returns The validated duration, or `undefined`.
 */
export function validateLockTTL(ttlMs: number | undefined): number | undefined {
    if (ttlMs === undefined) {
        return undefined;
    }
    if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
        throw new IllegalStateError(
            `DrizzleMigrator: lockTTLMs must be a positive integer, got ${JSON.stringify(ttlMs)}`
        );
    }
    return ttlMs;
}

/**
 * Validates the lease wait budget: a non-negative integer, or `undefined`
 * (`0` wait = fail immediately).
 *
 * @param waitMs - The requested wait budget in milliseconds.
 * @returns The validated budget, defaulting to `0`.
 */
export function validateLockWaitMs(waitMs: number | undefined): number {
    if (waitMs === undefined) {
        return 0;
    }
    if (!Number.isInteger(waitMs) || waitMs < 0) {
        throw new IllegalStateError(
            `DrizzleMigrator: lockWaitMs must be a non-negative integer, got ${JSON.stringify(waitMs)}`
        );
    }
    return waitMs;
}

/**
 * Details of the holder whose lease blocked an acquisition.
 *
 * @example
 * ```ts
 * const contention: MigrationLeaseContention = {
 *     holder: '4242:uuid',
 *     expiresAt: '2026-12-30T00:01:00.000Z',
 * };
 * ```
 */
export interface MigrationLeaseContention {
    /** The holder id (`pid:uuid`) that owns the lease. */
    readonly holder: string;
    /** The holder's ISO-8601 lease expiry. */
    readonly expiresAt: string;
}

/**
 * The migration lease held for the duration of one run.
 *
 * The expired-lease clear and the insert are separate autocommit statements,
 * but the insert itself is atomic (SQLite single-writer), so exactly one
 * contender wins. Losing the lease mid-run (expiry plus a takeover) aborts the
 * run: the successor re-runs pending migrations idempotently. All lease SQL
 * uses the event-loop-yielding `SQLITE_BUSY` retry, so a transient release
 * failure cannot strand the lease for its full TTL.
 *
 * @example
 * ```ts
 * const lease = new MigrationLease(dataSource, 60_000);
 * await lease.acquire();
 * try {
 *     // ...apply migrations, renewing around each one...
 * } finally {
 *     await lease.release();
 * }
 * ```
 */
export class MigrationLease {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MigrationLease".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MigrationLease]"
     */
    get [Symbol.toStringTag](): string {
        return 'MigrationLease';
    }

    readonly #dataSource: DrizzleDataSource;
    readonly #holder: string;
    readonly #ttlMs: number;
    #contention: MigrationLeaseContention | null = null;

    /**
     * Creates a lease for one run.
     *
     * @param dataSource - The data source whose client the lease lives in.
     * @param ttlMs - The validated lease duration in milliseconds.
     */
    constructor(dataSource: DrizzleDataSource, ttlMs: number) {
        this.#dataSource = dataSource;
        this.#holder = `${process.pid}:${randomUUID()}`;
        this.#ttlMs = ttlMs;
    }

    /**
     * The lease holder id (pid + random uuid), for diagnostics.
     */
    get holder(): string {
        return this.#holder;
    }

    /**
     * Attempts to take the lease without throwing on contention: clears an
     * expired row, inserts this holder's row atomically, and reports whether
     * this holder now owns the lease. On contention the observed holder is
     * kept for {@link MigrationLease.contendedError}.
     *
     * @returns `true` when this lease now owns the table row.
     */
    async tryAcquire(): Promise<boolean> {
        return withSqliteBusyRetry(async () => {
            const now = new Date().toISOString();
            await this.#dataSource.client.execute(
                `DELETE FROM "${MIGRATION_LOCK_TABLE}" WHERE id = 1 AND expires_at <= ?`,
                [now] as InValue[]
            );
            await this.#dataSource.client.execute(
                `INSERT INTO "${MIGRATION_LOCK_TABLE}" (id, holder, expires_at) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING`,
                [this.#holder, new Date(Date.now() + this.#ttlMs).toISOString()] as InValue[]
            );
            const rows = await this.#dataSource.client.execute(
                `SELECT holder, expires_at FROM "${MIGRATION_LOCK_TABLE}" WHERE id = 1`
            );
            const row = (rows.rows as Record<string, unknown>[])[0];
            if (row !== undefined && row.holder === this.#holder) {
                this.#contention = null;
                return true;
            }
            this.#contention = {
                holder: String(row?.holder ?? '<none>'),
                expiresAt: String(row?.expires_at ?? '<unknown>'),
            };
            return false;
        });
    }

    /**
     * An `IllegalStateError` describing the holder that last blocked
     * {@link MigrationLease.tryAcquire}.
     *
     * @returns The contention error naming the holder and expiry.
     */
    contendedError(): IllegalStateError {
        const contention = this.#contention;
        return new IllegalStateError(
            `DrizzleMigrator: another migration run holds the lease ` +
                `(holder ${contention?.holder ?? '<none>'}, expires ${contention?.expiresAt ?? '<unknown>'}). ` +
                'Only one migrator runs at a time; wait for the holder to finish or for its lease to expire.'
        );
    }

    /**
     * Takes the lease, or fails loud when another holder owns it.
     *
     * @throws `IllegalStateError` naming the current holder and expiry.
     */
    async acquire(): Promise<void> {
        if (!(await this.tryAcquire())) {
            throw this.contendedError();
        }
    }

    /**
     * Extends the lease around an applied migration.
     *
     * @throws `IllegalStateError` when another holder took the lease over.
     */
    async renew(): Promise<void> {
        const result = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(
                `UPDATE "${MIGRATION_LOCK_TABLE}" SET expires_at = ? WHERE id = 1 AND holder = ?`,
                [new Date(Date.now() + this.#ttlMs).toISOString(), this.#holder] as InValue[]
            )
        );
        if (result.rowsAffected === 0) {
            throw new IllegalStateError(
                `DrizzleMigrator: lost the migration lease (holder ${this.#holder}) — another run took over after expiry. ` +
                    'Pending migrations are idempotent to re-run; fix the lease contention and start again.'
            );
        }
    }

    /**
     * Releases the lease when the run ends (success, failure, or abort) —
     * only if this holder still owns it. Retries transient SQLite busy
     * failures with an event-loop-yielding pause.
     */
    async release(): Promise<void> {
        await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`DELETE FROM "${MIGRATION_LOCK_TABLE}" WHERE id = 1 AND holder = ?`, [
                this.#holder,
            ] as InValue[])
        );
    }
}
