/**
 * Event-loop-yielding retry for SQLite `SQLITE_BUSY` contention and
 * recoverable lazy schema provisioning, shared by the libSQL stores.
 */
import type { Client, InStatement, ResultSet, TransactionMode } from '@libsql/client';
import { delay } from '@ndigo/util';

/**
 * Retry policy for SQLite `SQLITE_BUSY` ("database is locked") failures.
 * The pause between attempts is a real timer — it yields the Node event
 * loop so a concurrent writer in the same process can commit.
 *
 * @example
 * ```ts
 * const retry: SqliteBusyRetryOptions = { attempts: 10, delayMs: 20 };
 * ```
 */
export interface SqliteBusyRetryOptions {
    /** Total attempts per operation (first try + retries); default `20`. `1` disables retries. */
    attempts?: number;
    /** Pause between attempts in milliseconds; default `25`. */
    delayMs?: number;
}

/** A validated, resolved retry policy. */
export interface ResolvedSqliteBusyRetry {
    /** Total attempts per operation (≥ 1). */
    readonly attempts: number;
    /** Pause between attempts in milliseconds (≥ 0). */
    readonly delayMs: number;
}

/**
 * Default policy: 20 attempts with a 25 ms event-loop-yielding pause
 * (≈ 0.5 s total wait). Long enough for a sibling writer's short transaction
 * to commit, short enough that real contention still surfaces promptly.
 */
export const DEFAULT_SQLITE_BUSY_RETRY: ResolvedSqliteBusyRetry = Object.freeze({
    attempts: 20,
    delayMs: 25,
});

/**
 * Validates and defaults a retry policy.
 *
 * @param options - The caller's retry options, or `undefined` for defaults.
 * @returns The resolved policy.
 * @throws When `attempts` is not a positive integer or `delayMs` is negative/non-finite.
 *
 * @example
 * ```ts
 * resolveSqliteBusyRetry({ attempts: 10, delayMs: 20 }); // { attempts: 10, delayMs: 20 }
 * ```
 */
export function resolveSqliteBusyRetry(options: SqliteBusyRetryOptions | undefined): ResolvedSqliteBusyRetry {
    if (options === undefined) {
        return DEFAULT_SQLITE_BUSY_RETRY;
    }
    if (options === null || typeof options !== 'object') {
        throw new TypeError(`busyRetry must be an object, got ${String(options)}`);
    }
    const attempts = options.attempts ?? DEFAULT_SQLITE_BUSY_RETRY.attempts;
    if (!Number.isSafeInteger(attempts) || attempts < 1) {
        throw new TypeError(`busyRetry.attempts must be a positive integer, got ${String(attempts)}`);
    }
    const delayMs = options.delayMs ?? DEFAULT_SQLITE_BUSY_RETRY.delayMs;
    if (typeof delayMs !== 'number' || !Number.isFinite(delayMs) || delayMs < 0) {
        throw new TypeError(`busyRetry.delayMs must be a non-negative finite number, got ${String(delayMs)}`);
    }
    return { attempts, delayMs };
}

/**
 * Whether an error is SQLite busy/locked contention (`SQLITE_BUSY`,
 * `database is locked`, `database table is locked`) — including nested
 * `cause` chains.
 *
 * @param error - The thrown value.
 * @returns `true` when the failure is transient lock contention.
 *
 * @example
 * ```ts
 * isSqliteBusyError(new Error('SQLITE_BUSY: database is locked')); // true
 * ```
 */
export function isSqliteBusyError(error: unknown): boolean {
    if (error === null || typeof error !== 'object') {
        return false;
    }
    const candidate = error as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string' && candidate.code.startsWith('SQLITE_BUSY')) {
        return true;
    }
    if (typeof candidate.message === 'string' && /SQLITE_BUSY|database (?:table )?is locked/i.test(candidate.message)) {
        return true;
    }
    return candidate.cause !== undefined && isSqliteBusyError(candidate.cause);
}

/**
 * Runs an operation, retrying transient SQLite busy failures with an
 * event-loop-yielding pause between attempts.
 *
 * @param operation - The async operation to run.
 * @param retry - The resolved retry policy.
 * @returns The operation's result.
 * @throws The last failure when retries exhaust or the error is not busy.
 *
 * @example
 * ```ts
 * const value = await withSqliteBusyRetry(() => client.execute('SELECT 1'));
 * ```
 */
export async function withSqliteBusyRetry<T>(
    operation: () => Promise<T>,
    retry: ResolvedSqliteBusyRetry = DEFAULT_SQLITE_BUSY_RETRY
): Promise<T> {
    let attempt = 1;
    for (;;) {
        try {
            // oxlint-disable-next-line no-await-in-loop -- the retry loop must await each attempt before deciding to retry
            return await operation();
        } catch (error) {
            if (attempt >= retry.attempts || !isSqliteBusyError(error)) {
                throw error;
            }
            attempt += 1;
            // oxlint-disable-next-line no-await-in-loop -- the retry pause is a real timer; it must yield the event loop so a same-process writer can commit
            await delay(retry.delayMs);
        }
    }
}

/**
 * Retries the libSQL client operations shared by the stores. One instance per
 * store wraps `execute`, `batch`, and arbitrary multi-step operations (e.g.
 * `append`'s conflict fallback).
 *
 * @internal
 *
 * @example
 * ```ts
 * const retry = new SqliteBusyRetrier();
 * await retry.execute(client, 'SELECT 1');
 * ```
 */
export class SqliteBusyRetrier {
    readonly #policy: ResolvedSqliteBusyRetry;

    /**
     * @param options - Retry options; defaults to {@link DEFAULT_SQLITE_BUSY_RETRY}.
     */
    constructor(options?: SqliteBusyRetryOptions) {
        this.#policy = resolveSqliteBusyRetry(options);
    }

    /**
     * Runs an arbitrary operation with busy retry.
     *
     * @param operation - The operation.
     * @returns The operation's result.
     */
    run<T>(operation: () => Promise<T>): Promise<T> {
        return withSqliteBusyRetry(operation, this.#policy);
    }

    /**
     * Executes one statement with busy retry.
     *
     * @param client - The libSQL client.
     * @param statement - The statement to execute.
     * @returns The result set.
     */
    execute(client: Client, statement: InStatement): Promise<ResultSet> {
        return withSqliteBusyRetry(() => client.execute(statement), this.#policy);
    }

    /**
     * Executes a batch with busy retry.
     *
     * @param client - The libSQL client.
     * @param statements - The statements to execute atomically.
     * @param mode - The transaction mode.
     * @returns The result sets.
     */
    batch(client: Client, statements: Array<InStatement>, mode?: TransactionMode): Promise<ResultSet[]> {
        return withSqliteBusyRetry(() => client.batch(statements, mode), this.#policy);
    }
}

/**
 * Recoverable lazy schema provisioning for a libSQL store. The initial
 * attempt starts eagerly (preserving construction-time provisioning), but a
 * failed attempt is NOT sticky: the memo clears so the next operation retries
 * the DDL instead of rejecting forever.
 *
 * @internal
 *
 * @example
 * ```ts
 * const schema = new SqliteSchemaReady(client, ['CREATE TABLE IF NOT EXISTS events (id TEXT)'], retry);
 * await schema.ensure();
 * ```
 */
export class SqliteSchemaReady {
    readonly #client: Client;
    readonly #statements: readonly InStatement[];
    readonly #retry: SqliteBusyRetrier;
    #pending: Promise<void> | null = null;

    /**
     * @param client - The libSQL client whose schema this guards.
     * @param statements - The DDL statements, run as one atomic batch.
     * @param retry - The store's retrier.
     */
    constructor(client: Client, statements: readonly string[], retry: SqliteBusyRetrier) {
        this.#client = client;
        this.#statements = statements.map((sql) => ({ sql }));
        this.#retry = retry;
    }

    /**
     * Begins provisioning eagerly and swallows the initial rejection; the
     * first operation observes it via {@link SqliteSchemaReady.ensure}.
     */
    start(): void {
        void this.ensure().catch(() => undefined);
    }

    /**
     * Waits for schema provisioning, retrying (schema creation and any prior
     * failed attempt) on the next call after a transient failure.
     *
     * @returns A promise that resolves once the schema exists.
     */
    ensure(): Promise<void> {
        if (this.#pending === null) {
            const pending = this.#retry.batch(this.#client, [...this.#statements]).then(() => undefined);
            this.#pending = pending;
            void pending.catch(() => {
                if (this.#pending === pending) {
                    this.#pending = null;
                }
            });
        }
        return this.#pending;
    }
}
