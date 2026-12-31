/**
 * LibSQL-backed {@link JobDriver} — the durable SQL jobs backend.
 *
 * The driver contract lives in `@ndigo/jobs` (platform-neutral); this is the
 * libsql implementation over one table, the third member of the durable-store
 * family beside {@link LibSQLSessionStore} and `LibSQLQueueMessageStore`
 * (same options shape, same awaited schema, same dispose semantics).
 *
 * Contract parity with `InProcessJobDriver` (the reference): `runAt` ordering
 * (`runAt`, then `createdAt`), attempts incremented at claim, expired leases
 * reclaimed by the next `claim`, and terminal `complete`/`fail` removal.
 * `claim` is a single `UPDATE … WHERE id IN (SELECT …) RETURNING` statement,
 * so two workers racing the same table cannot lease the same job.
 *
 * Connection note: a store created with `url` owns an isolated connection —
 * the recommended shape for a worker process. A store borrowing an
 * application's client shares that connection, including any transaction open
 * through it (`DrizzleTransactionManager`); run the worker on its own client
 * when both are in the same process.
 */
import { createClient, type Client } from '@libsql/client';
import { SqliteBusyRetrier, SqliteSchemaReady, type SqliteBusyRetryOptions } from './sqlite-busy';
import { randomUUID } from 'node:crypto';
import type { ClaimOptions, JobId, JobRecord, JobRequest } from '@ndigo/jobs';
import { IllegalStateError } from '@ndigo/core';
import { parseJobPayload, resolveJobRequest, serializeJobPayload, type JobDriver } from '@ndigo/jobs';

/** Table/column layout (column names stay stable for migrations). One
 * statement each — `execute` is single-statement; schema DDL runs through
 * `batch`. */
const TABLE = 'ndigo_jobs';
const SCHEMA: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS ${TABLE} (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  run_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  timeout_ms INTEGER,
  last_error TEXT,
  state TEXT NOT NULL DEFAULT 'queued',
  lease_expires_at INTEGER
)`,
    `CREATE INDEX IF NOT EXISTS ${TABLE}_ready ON ${TABLE} (state, run_at)`,
    // The claim's expired-lease branch filters state='running' rows on
    // lease_expires_at (unindexed otherwise — a linear scan of every running
    // row per claim pass). Idempotent DDL: existing databases gain it on the
    // next store open.
    `CREATE INDEX IF NOT EXISTS ${TABLE}_lease ON ${TABLE} (state, lease_expires_at)`,
];

const RETURNING_COLUMNS = 'id, type, payload, attempts, max_attempts, run_at, created_at, timeout_ms, last_error';

/**
 * Row shape of {@link LibSQLJobStore}'s `RETURNING` clause, positionally.
 */
type Row = [
    id: string,
    type: string,
    payload: string,
    attempts: number,
    maxAttempts: number,
    runAt: number,
    createdAt: number,
    timeoutMs: number | null,
    lastError: string | null,
];

/**
 * Options for {@link LibSQLJobStore}.
 *
 * @example
 * ```ts
 * const value = {} as LibSQLJobStoreInit;
 * ```
 */
export interface LibSQLJobStoreInit {
    /**
     * A borrowed libsql client (reuse an existing connection — including an
     * application's transactional data-source client). Disposal leaves it
     * open unless `ownsClient` explicitly transfers ownership.
     */
    client?: Client;
    /** Transfer ownership of an injected client; defaults to false. */
    ownsClient?: boolean;
    /** LibSQL URL (`'file:jobs.db'`, `':memory:'`, remote `libsql://` URL). */
    url?: string;
    /** Authentication token for remote libsql servers. */
    authToken?: string;
    /**
     * Retry policy for transient SQLite busy/locked contention
     * (`SQLITE_BUSY`): event-loop-yielding pauses between attempts (default
     * 20 attempts × 25 ms). Set `{ attempts: 1 }` to disable retries.
     */
    busyRetry?: SqliteBusyRetryOptions;
    /**
     * Id factory override; defaults to `crypto.randomUUID`.
     */
    idFactory?: () => string;
}

/**
 * Durable {@link JobDriver} on libSQL. Clients created by the store are
 * owned; injected clients are borrowed by default.
 *
 * @example
 * ```ts
 * import { LibSQLJobStore } from '@ndigo/orm-drizzle';
 *
 * const jobs = new LibSQLJobStore(); // owns an in-memory libSQL database
 * const job = await jobs.enqueue({ type: 'send-email', payload: { to: 'ada@example.com' } });
 *
 * console.log(job.attempts); // 0
 * console.log(await jobs.size()); // 1
 * await jobs.destroy();
 * ```
 */
export class LibSQLJobStore implements JobDriver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "LibSQLJobStore".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object LibSQLJobStore]"
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLJobStore';
    }

    /** Backend identifier (`'libsql'`). */
    readonly kind = 'libsql';
    readonly #client: Client;
    readonly #retry: SqliteBusyRetrier;
    readonly #schema: SqliteSchemaReady;
    readonly #ownsClient: boolean;
    readonly #idFactory: () => string;
    #disposed = false;

    /**
     * @param init - A borrowed client, or url/authToken to create an owned
     *   client (url defaults to `':memory:'`, matching `DrizzleDataSource`).
     */
    constructor(init: LibSQLJobStoreInit = {}) {
        this.#client = init.client ?? createClient({ url: init.url ?? ':memory:', authToken: init.authToken });
        this.#ownsClient = init.client === undefined || init.ownsClient === true;
        this.#idFactory = init.idFactory ?? randomUUID;
        this.#retry = new SqliteBusyRetrier(init.busyRetry);
        this.#schema = new SqliteSchemaReady(this.#client, SCHEMA, this.#retry);
        // Eager first attempt (construction-time provisioning); a failed
        // attempt clears the schema memo so the next operation retries DDL.
        this.#schema.start();
    }

    /**
     * Stores one job and makes it eligible at its resolved `runAt`.
     *
     * @param request - The producer-supplied job request.
     * @returns The stored record.
     */
    async enqueue(request: JobRequest): Promise<JobRecord> {
        await this.#schema.ensure();
        this.#assertOpen();
        const now = Date.now();
        const resolved = resolveJobRequest(request, now);
        const record: JobRecord = {
            id: this.#idFactory(),
            type: resolved.type,
            payload: parseJobPayload(serializeJobPayload(resolved.payload)),
            attempts: 0,
            maxAttempts: resolved.maxAttempts,
            runAt: resolved.runAt,
            createdAt: now,
            ...(resolved.timeoutMs !== undefined ? { timeoutMs: resolved.timeoutMs } : {}),
        };
        await this.#retry.execute(this.#client, {
            sql: `INSERT INTO ${TABLE} (id, type, payload, attempts, max_attempts, run_at, created_at, timeout_ms)
                  VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
            args: [
                record.id,
                record.type,
                serializeJobPayload(record.payload),
                record.maxAttempts,
                record.runAt,
                record.createdAt,
                record.timeoutMs ?? null,
            ],
        });
        return record;
    }

    /**
     * Atomically leases up to `limit` eligible jobs.
     *
     * @param options - Claim window.
     * @returns The claimed records (possibly empty).
     */
    async claim(options: ClaimOptions): Promise<JobRecord[]> {
        await this.#schema.ensure();
        this.#assertOpen();
        assertClaimOptions(options);
        const now = Date.now();
        const result = await this.#retry.execute(this.#client, {
            // One statement: expired leases and ready rows are selected
            // together and claimed atomically — two workers cannot lease the
            // same job (the reference driver's reclaim-then-pick equivalent).
            sql: `UPDATE ${TABLE}
                  SET state = 'running', attempts = attempts + 1, lease_expires_at = ?
                  WHERE id IN (
                    SELECT id FROM ${TABLE}
                    WHERE (state = 'queued' AND run_at <= ?)
                       OR (state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
                    ORDER BY run_at ASC, created_at ASC
                    LIMIT ?
                  )
                  RETURNING ${RETURNING_COLUMNS}`,
            args: [now + options.leaseMs, now, now, options.limit],
        });
        // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
        return result.rows.map((row) => decodeRow(row as unknown as Row));
    }

    /**
     * Removes a finished job.
     *
     * @param id - The job identifier.
     * @returns A promise that resolves once removed.
     */
    async complete(id: JobId): Promise<void> {
        await this.#schema.ensure();
        this.#assertOpen();
        await this.#retry.execute(this.#client, { sql: `DELETE FROM ${TABLE} WHERE id = ?`, args: [id] });
    }

    /**
     * Returns a job to the queue at `runAt` with the failure recorded.
     *
     * @param id - The job identifier.
     * @param runAt - Next eligible time (epoch milliseconds).
     * @param lastError - Message from the failed attempt.
     * @returns A promise that resolves once requeued.
     */
    async retry(id: JobId, runAt: number, lastError: string): Promise<void> {
        await this.#schema.ensure();
        this.#assertOpen();
        await this.#retry.execute(this.#client, {
            sql: `UPDATE ${TABLE}
                  SET state = 'queued', run_at = ?, last_error = ?, lease_expires_at = NULL
                  WHERE id = ?`,
            args: [runAt, lastError, id],
        });
    }

    /**
     * Terminally fails a job, removing it from the queue.
     *
     * @param id - The job identifier.
     * @param lastError - Message from the final failed attempt.
     * @returns A promise that resolves once removed.
     */
    async fail(id: JobId, lastError: string): Promise<void> {
        await this.#schema.ensure();
        this.#assertOpen();
        void lastError; // terminal errors surface through telemetry/logs, not storage
        await this.#retry.execute(this.#client, { sql: `DELETE FROM ${TABLE} WHERE id = ?`, args: [id] });
    }

    /**
     * Extends the lease of a running job.
     *
     * @param id - The job identifier.
     * @param leaseMs - New lease duration from now.
     * @returns A promise that resolves once extended.
     */
    async heartbeat(id: JobId, leaseMs: number): Promise<void> {
        await this.#schema.ensure();
        this.#assertOpen();
        await this.#retry.execute(this.#client, {
            sql: `UPDATE ${TABLE} SET lease_expires_at = ? WHERE id = ? AND state = 'running'`,
            args: [Date.now() + leaseMs, id],
        });
    }

    /**
     * Number of jobs pending delivery.
     *
     * @returns The pending count.
     */
    async size(): Promise<number> {
        await this.#schema.ensure();
        this.#assertOpen();
        const result = await this.#retry.execute(this.#client, { sql: `SELECT COUNT(*) FROM ${TABLE}`, args: [] });
        return Number(result.rows[0]?.[0] ?? 0);
    }

    /**
     * Release this store. Idempotent; closes only owned clients. Later
     * operations reject with a disposed-store error, including when the
     * client is borrowed. Pending operations are not drained; callers must
     * stop and drain the runner first.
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

    #assertOpen(): void {
        if (this.#disposed) {
            throw new IllegalStateError('libsql job store is disposed');
        }
    }
}

/**
 * Decodes one `RETURNING` row into a {@link JobRecord}.
 *
 * @param row - The positional row.
 * @returns The record.
 */
function decodeRow(row: Row): JobRecord {
    return {
        id: row[0],
        type: row[1],
        payload: parseJobPayload(row[2]),
        attempts: Number(row[3]),
        maxAttempts: Number(row[4]),
        runAt: Number(row[5]),
        createdAt: Number(row[6]),
        ...(row[7] !== null ? { timeoutMs: Number(row[7]) } : {}),
        ...(row[8] !== null ? { lastError: row[8] } : {}),
    };
}

/**
 * Validates a claim window (positive integer limit, positive finite lease).
 *
 * @param options - The claim options to validate.
 */
function assertClaimOptions(options: ClaimOptions): void {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1) {
        throw new TypeError(`claim: limit must be a positive integer, got ${String(options.limit)}`);
    }
    if (!Number.isFinite(options.leaseMs) || options.leaseMs <= 0) {
        throw new TypeError(`claim: leaseMs must be a positive number, got ${String(options.leaseMs)}`);
    }
}
