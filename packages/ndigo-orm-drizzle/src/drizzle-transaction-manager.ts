/**
 * LibSQL/Drizzle-backed transaction manager ( completion).
 */
import { TransactionManager } from '@ndigo/orm';
import { currentScope, runInTransaction } from './_transaction-scope';
import { DrizzleDataSource } from './drizzle-data-source';

/**
 * Executes `fn` inside an interactive libSQL transaction: everything `fn`
 * issues through the data source's client — raw statements, the Drizzle
 * database, the durable stores built on the same client — runs in the
 * transaction, and it is committed on success or rolled back on failure.
 *
 * The boundary is bound to `fn`'s async context (`runInTransaction` in
 * `_transaction-scope.ts`), so statements from elsewhere — `@libsql/client`
 * 0.18 pools connections, one per statement — keep running on their own
 * connections instead of joining it.
 *
 * The transaction opens with `BEGIN IMMEDIATE` (`mode: 'write'`): with a pooled
 * client the write lock is claimed at BEGIN rather than upgraded on the first
 * write, which is the mode libSQL's own clients default to and what keeps a
 * concurrent writer from failing the upgrade mid-transaction.
 *
 * A `run()` from inside an open boundary's own async context **joins** it —
 * the body executes in the same transaction and the outermost boundary owns
 * commit and rollback. A `run()` from a different async context **queues**:
 * each boundary waits for the previous one to commit or roll back before it
 * opens its own transaction, so an HTTP server can wrap every mutation
 * without serializing its callers by hand. Do not await work that itself
 * calls `run()` from a queued boundary: the boundary ahead of you cannot
 * commit while you hold the queue.
 *
 * @example
 * ```ts
 * import { DrizzleDataSource, DrizzleTransactionManager } from '@ndigo/orm-drizzle';
 *
 * const transactions = new DrizzleTransactionManager(new DrizzleDataSource());
 * const result = await transactions.run(() => 'committed');
 * console.log(result); // 'committed'
 * console.log(transactions.isActive()); // false
 * ```
 */
export class DrizzleTransactionManager implements TransactionManager {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DrizzleTransactionManager".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DrizzleTransactionManager]"
     */
    get [Symbol.toStringTag](): string {
        return 'DrizzleTransactionManager';
    }

    readonly #dataSource: DrizzleDataSource;
    #tail: Promise<unknown> = Promise.resolve();
    #active = false;

    /**
     * Creates the manager over a Drizzle data source.
     *
     * @param dataSource - The Drizzle data source whose connection is
     *   bracketed by the transaction.
     */
    constructor(dataSource: DrizzleDataSource) {
        this.#dataSource = dataSource;
    }

    /**
     * Whether a transaction is currently active.
     *
     * @returns Whether a run is in progress (queued runs are not yet active).
     */
    isActive(): boolean {
        return this.#active;
    }

    /**
     * Runs `fn` inside an interactive libSQL transaction, after every earlier
     * boundary settled; from inside the boundary's own async context the call
     * joins it instead of opening a second transaction.
     *
     * @param fn - The work to run.
     * @returns The work's result.
     */
    run<T>(fn: () => T | Promise<T>): Promise<T> {
        if (currentScope(this.#dataSource.client) !== undefined) {
            // Joined: the outermost boundary owns commit and rollback; a
            // throw here propagates to it and rolls everything back. Only a
            // boundary of this data source is joined — another data source's
            // open transaction must not capture this manager's statements.
            return Promise.resolve().then(() => fn());
        }

        const task = this.#tail.then(
            () => this.#execute(fn),
            () => this.#execute(fn)
        );
        // The tail must never reject: the next boundary waits on settlement,
        // not on success.
        this.#tail = task.then(
            () => undefined,
            () => undefined
        );
        return task;
    }

    /** Opens the transaction, runs the body, and commits or rolls back. */
    async #execute<T>(fn: () => T | Promise<T>): Promise<T> {
        this.#active = true;
        try {
            const transaction = await this.#dataSource.client.transaction('write');

            try {
                const result = await runInTransaction(this.#dataSource.client, transaction, async () => fn());
                await transaction.commit();
                return result;
            } catch (error) {
                // A failed body or a failed COMMIT: the original error must
                // surface, not a rollback error. `close()` is the last resort
                // when the transaction is already gone.
                await transaction.rollback().catch(() => transaction.close());
                throw error;
            }
        } finally {
            this.#active = false;
        }
    }
}
