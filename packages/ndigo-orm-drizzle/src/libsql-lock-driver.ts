/**
 * LibSQL-backed {@link LockDriver} — the shared-file lock for multi-process
 * apps on one machine (SQLite `file:` database).
 *
 * One row per lock key carries the current fence token and absolute expiry:
 * claiming is a single `INSERT … ON CONFLICT DO UPDATE … WHERE expires_at <= ?`
 * statement, so two processes racing the same file cannot both hold the lease.
 * Releasing clears the expiry but keeps the row, so the per-key token counter
 * is monotonic forever — pruning or release can never reset a fence. TTL
 * expiry needs no sweeper: an expired row is claimable by the next acquirer.
 *
 * Contract parity with `InProcessLockDriver` / `RedisLockDriver`: non-blocking
 * `acquire` (returns `null` while held), fencing tokens monotonic per key and
 * starting at `1`, token-checked `renew`/`release`/`isHeld`, and `destroy()`
 * releases only this driver's leases then seals the instance. Every statement
 * uses the shared event-loop-yielding `SQLITE_BUSY` retry from
 * `withSqliteBusyRetry`.
 */
import type { Client } from '@libsql/client';
import { createLibSQLClient } from './_libsql-client';
import type { LibSQLConnectionOptions } from './libsql-connection-options';
import { FrameworkError } from '@ndigo/core';
import type { LockAcquireOptions, LockDriver, LockHandle } from '@ndigo/locks';
import { SqliteBusyRetrier, SqliteSchemaReady, type SqliteBusyRetryOptions } from './sqlite-busy';

/** The lock lease table (one tombstone-free row per physical key). */
const TABLE = 'ndigo_locks';

/** Schema DDL: one row per physical lock key with its token and expiry. */
const SCHEMA: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
  key TEXT PRIMARY KEY NOT NULL,
  token INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`,
];

/**
 * The DDL provisioning the shared `ndigo_locks` table, exported so an
 * application migration can provision the same layout instead of copying the
 * compiled constant.
 *
 * @returns The DDL statements.
 *
 * @example
 * ```ts
 * import type { Client } from '@libsql/client';
 * import { ndigoLocksStatements } from '@ndigo/orm-drizzle';
 *
 * declare const client: Client;
 * for (const sql of ndigoLocksStatements()) await client.execute(sql);
 * ```
 */
export function ndigoLocksStatements(): readonly string[] {
    return [...SCHEMA];
}

/**
 * Options for {@link LibSQLLockDriver}.
 *
 * @example
 * ```ts
 * const options: LibSQLLockDriverInit = { url: 'file:./app.db', namespace: 'prod' };
 * ```
 */
export interface LibSQLLockDriverInit extends LibSQLConnectionOptions {
    /**
     * A borrowed libsql client (reuse an application's client). Borrowed by
     * default; transfer ownership with `ownsClient`.
     */
    client?: Client;
    /** Transfer ownership of an injected client; defaults to false. */
    ownsClient?: boolean;
    /**
     * Namespace isolating independent lock spaces sharing one database
     * (default `'ndigo'`). Keys are hex-encoded, so a key can never alias
     * another namespace's key.
     */
    namespace?: string;
    /**
     * Retry policy for transient SQLite busy/locked contention (`SQLITE_BUSY`):
     * event-loop-yielding pauses between attempts (default 20 attempts × 25 ms).
     */
    busyRetry?: SqliteBusyRetryOptions;
    /** Injectable epoch-ms clock (defaults to `Date.now`), for expiry tests. */
    clock?: () => number;
}

/**
 * Shared-file `LockDriver` on libSQL/SQLite. Construct independently in every
 * process pointing at the same database; the `ndigo_locks` rows are the shared
 * truth. Owned URL-created clients are closed by {@link LibSQLLockDriver.destroy};
 * borrowed clients stay open.
 *
 * @example
 * ```ts
 * import { LibSQLLockDriver } from '@ndigo/orm-drizzle';
 *
 * const driver = new LibSQLLockDriver({ url: 'file:./app.db' });
 * const handle = await driver.acquire('job:1', { ttlMs: 30_000 });
 * if (handle === null) throw new Error('job:1 is held by another process');
 *
 * console.log(handle.token); // 1 — first acquisition of this key
 * console.log(await handle.release()); // true
 * await driver.destroy();
 * ```
 */
export class LibSQLLockDriver implements LockDriver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "LibSQLLockDriver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object LibSQLLockDriver]"
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLLockDriver';
    }

    /** Backend identifier for diagnostics. */
    readonly kind = 'libsql';

    readonly #client: Client;
    readonly #retry: SqliteBusyRetrier;
    readonly #schema: SqliteSchemaReady;
    readonly #ownsClient: boolean;
    readonly #prefix: string;
    readonly #clock: () => number;
    /** Physical keys this instance acquired, with the token that won. */
    readonly #acquired = new Map<string, number>();
    #closed = false;

    /**
     * Creates a shared-file lock driver over a borrowed client or an owned
     * URL-created client.
     *
     * @param init - Client/URL, namespace, retry policy, and clock.
     */
    constructor(init: LibSQLLockDriverInit = {}) {
        const namespace = init.namespace ?? 'ndigo';
        if (typeof namespace !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(namespace)) {
            throw new TypeError(
                `LibSQLLockDriver: namespace must be a non-empty [A-Za-z0-9._:-] string, got ${JSON.stringify(namespace)}`
            );
        }
        this.#client = init.client ?? createLibSQLClient(init);
        this.#ownsClient = init.client === undefined || init.ownsClient === true;
        this.#retry = new SqliteBusyRetrier(init.busyRetry);
        this.#schema = new SqliteSchemaReady(this.#client, SCHEMA, this.#retry);
        this.#schema.start();
        this.#prefix = namespace;
        this.#clock = init.clock ?? Date.now;
    }

    /**
     * Acquires a lease for `key`, or returns `null` while another holder owns
     * it. The token starts at `1` for a fresh key and increments on every later
     * acquisition (release/expiry never reset it).
     *
     * @param key - The lock key.
     * @param options - The lease duration.
     * @returns The held handle, or `null` when the key is already held.
     */
    async acquire(key: string, options: LockAcquireOptions): Promise<LockHandle | null> {
        this.#assertOpen();
        requireTTL(options?.ttlMs);
        if (key.length === 0) {
            throw new FrameworkError('LibSQLLockDriver: lock key must not be empty');
        }
        await this.#schema.ensure();
        this.#assertOpen();
        const lockKey = this.#leaseKey(key);
        const now = this.#clock();
        const expiresAt = now + options.ttlMs;
        // Atomic claim: insert token 1 for a fresh key, or bump + re-lease only
        // when the existing row is expired (expires_at <= now). A held row
        // updates nothing and RETURNING yields no row.
        const result = await this.#retry.execute(this.#client, {
            sql: `INSERT INTO ${TABLE} (key, token, expires_at) VALUES (?, 1, ?)
                  ON CONFLICT(key) DO UPDATE SET
                    token = ${TABLE}.token + 1,
                    expires_at = excluded.expires_at
                  WHERE ${TABLE}.expires_at <= ?
                  RETURNING token, expires_at`,
            args: [lockKey, expiresAt, now],
        });
        const row = result.rows[0];
        if (row === undefined) {
            return null;
        }
        const token = Number(row[0]);
        const expiry = Number(row[1]);
        this.#acquired.set(lockKey, token);
        return this.#handle(lockKey, token, expiry);
    }

    /**
     * Releases every lease this instance acquired (token-guarded so a
     * successor's lease is never touched), seals the driver, and closes an
     * owned client. Idempotent; borrowed clients stay open.
     *
     * @returns A promise that resolves once released.
     */
    async destroy(): Promise<void> {
        if (this.#closed) {
            return;
        }
        const owned = [...this.#acquired.entries()];
        try {
            await Promise.allSettled(
                owned.map(([lockKey, token]) =>
                    this.#retry.execute(this.#client, {
                        // Tombstone: expiry 0 leaves the row (and its monotonic
                        // token) in place so a later acquire continues counting.
                        sql: `UPDATE ${TABLE} SET expires_at = 0 WHERE key = ? AND token = ?`,
                        args: [lockKey, token],
                    })
                )
            );
        } finally {
            this.#acquired.clear();
            this.#closed = true;
            if (this.#ownsClient) {
                this.#client.close();
            }
        }
    }

    #handle(lockKey: string, token: number, expiresAt: number): LockHandle {
        let expiry = expiresAt;
        return {
            token,
            get expiresAt(): number {
                return expiry;
            },
            isHeld: async (): Promise<boolean> => this.#isHeldNow(lockKey, token),
            renew: async (ttlMs: number): Promise<boolean> => {
                requireTTL(ttlMs);
                this.#assertOpen();
                const now = this.#clock();
                const next = now + ttlMs;
                const updated = await this.#retry.execute(this.#client, {
                    sql: `UPDATE ${TABLE} SET expires_at = ?
                          WHERE key = ? AND token = ? AND expires_at > ?`,
                    args: [next, lockKey, token, now],
                });
                if (updated.rowsAffected === 0) {
                    return false;
                }
                expiry = next;
                return true;
            },
            release: async (): Promise<boolean> => {
                this.#assertOpen();
                const released = await this.#retry.execute(this.#client, {
                    // `expires_at <> 0` excludes an already-released tombstone:
                    // a second release of the same handle is a no-op (`false`).
                    sql: `UPDATE ${TABLE} SET expires_at = 0 WHERE key = ? AND token = ? AND expires_at <> 0`,
                    args: [lockKey, token],
                });
                if (released.rowsAffected === 0) {
                    return false; // a successor took over after expiry, or already released
                }
                this.#acquired.delete(lockKey);
                return true;
            },
        };
    }

    async #isHeldNow(lockKey: string, token: number): Promise<boolean> {
        const result = await this.#retry.execute(this.#client, {
            sql: `SELECT 1 FROM ${TABLE} WHERE key = ? AND token = ? AND expires_at > ? LIMIT 1`,
            args: [lockKey, token, this.#clock()],
        });
        return result.rows.length > 0;
    }

    #leaseKey(key: string): string {
        // Hex never carries ':', so a user key cannot alias another namespace
        // or another lock key sharing the table.
        return `${this.#prefix}:${Buffer.from(key, 'utf8').toString('hex')}`;
    }

    #assertOpen(): void {
        if (this.#closed) {
            throw new FrameworkError('LibSQLLockDriver is closed — a closed driver accepts no operations');
        }
    }
}

/**
 * Validates a lease duration.
 *
 * @param ttlMs - The lease duration in milliseconds.
 * @throws When the value is not a finite positive number.
 */
function requireTTL(ttlMs: number): void {
    if (Number.isFinite(ttlMs) && ttlMs > 0) {
        return;
    }
    throw new TypeError(`LibSQLLockDriver: ttlMs must be a finite positive number (got ${String(ttlMs)})`);
}
