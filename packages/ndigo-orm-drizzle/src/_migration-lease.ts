/**
 * The SQLite-native migration lease: one expiry-compared row in
 * `_ndigo_migration_locks`, so exactly one runner migrates at a time.
 */
import { randomUUID } from 'node:crypto';
import type { InValue } from '@libsql/client';
import { IllegalStateError } from '@ndigo/core';
import type { DrizzleDataSource } from './drizzle-data-source';

/** The one-row lease table. */
const LOCK_TABLE = '_ndigo_migration_locks';

/** DDL for the one-row lease table. */
export const LOCK_DDL = `CREATE TABLE IF NOT EXISTS "${LOCK_TABLE}" (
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
 * The migration lease held for the duration of one run.
 *
 * The expired-lease clear and the insert are separate autocommit statements,
 * but the insert itself is atomic (SQLite single-writer), so exactly one
 * contender wins. Losing the lease mid-run (expiry plus a takeover) aborts the
 * run: the successor re-runs pending migrations idempotently.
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
     * instance as `"[object <tag>]"` (see MDN: Symbol.toStringTag).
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
     * Takes the lease, or fails loud when another holder owns it.
     *
     * @throws `IllegalStateError` naming the current holder and expiry.
     */
    async acquire(): Promise<void> {
        const now = new Date().toISOString();
        await this.#dataSource.client.execute(`DELETE FROM "${LOCK_TABLE}" WHERE id = 1 AND expires_at <= ?`, [
            now,
        ] as InValue[]);
        await this.#dataSource.client.execute(
            `INSERT INTO "${LOCK_TABLE}" (id, holder, expires_at) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING`,
            [this.#holder, new Date(Date.now() + this.#ttlMs).toISOString()] as InValue[]
        );
        const rows = await this.#dataSource.client.execute(
            `SELECT holder, expires_at FROM "${LOCK_TABLE}" WHERE id = 1`
        );
        const row = (rows.rows as Record<string, unknown>[])[0];
        if (row === undefined || row.holder !== this.#holder) {
            throw new IllegalStateError(
                `DrizzleMigrator: another migration run holds the lease ` +
                    `(holder ${String(row?.holder ?? '<none>')}, expires ${String(row?.expires_at ?? '<unknown>')}). ` +
                    'Only one migrator runs at a time; wait for the holder to finish or for its lease to expire.'
            );
        }
    }

    /**
     * Extends the lease around an applied migration.
     *
     * @throws `IllegalStateError` when another holder took the lease over.
     */
    async renew(): Promise<void> {
        const result = await this.#dataSource.client.execute(
            `UPDATE "${LOCK_TABLE}" SET expires_at = ? WHERE id = 1 AND holder = ?`,
            [new Date(Date.now() + this.#ttlMs).toISOString(), this.#holder] as InValue[]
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
     * only if this holder still owns it.
     */
    async release(): Promise<void> {
        await this.#dataSource.client.execute(`DELETE FROM "${LOCK_TABLE}" WHERE id = 1 AND holder = ?`, [
            this.#holder,
        ] as InValue[]);
    }
}
