/**
 * Transaction contracts and the in-memory snapshot manager.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { InMemoryDataSource } from './data-source';

/**
 * Manages transaction boundaries for a data source.
 *
 * Concrete implementations (e.g., `DrizzleTransactionManager`) wrap
 * the underlying database's begin/commit/rollback primitives.
 *
 * Inject a `TransactionManager` into a service class, declare the boundary
 * with {@link annotations.transactional | transactional}, and advise the
 * instance with `TransactionalMethodInterceptor` — the declaration alone opens
 * nothing:
 *
 * @example
 * ```typescript
 * class OrderService {
 *     transactionManager: TransactionManager;
 *
 *     constructor(txManager: TransactionManager) {
 *         this.transactionManager = txManager;
 *     }
 *
 *     @transactional()
 *     async placeOrder(order: Order): Promise<void> {
 *         // runs inside a transaction once the instance is advised
 *     }
 * }
 *
 * const orders = interceptMethods(new OrderService(tx), [
 *     { when: hasAnnotation(transactionalMethod), use: new TransactionalMethodInterceptor() },
 * ]);
 * ```
 *
 * A transactional method that calls another one joins the open boundary rather
 * than opening a second: a `run()` from inside the boundary's own async
 * context executes in the same transaction, and a `run()` from a different
 * context queues until the boundary settles. Both implementations honor the
 * same contract.
 */
export interface TransactionManager {
    /**
     * Executes `fn` within a transaction.
     * If `fn` throws or rejects, the transaction is rolled back.
     * Otherwise, the transaction is committed.
     * @param fn - The work to execute inside the transaction.
     * @returns A promise that resolves to the return value of `fn`.
     */
    run<T>(fn: () => T | Promise<T>): Promise<T>;

    /**
     * Returns `true` if a transaction is currently active.
     */
    isActive(): boolean;
}

/**
 * The open-boundary marker for the in-memory managers: a nested `run()` from
 * the boundary's own async context joins instead of taking a second snapshot.
 *
 * Stores the owning manager, not a bare flag: the binding is process-wide, so
 * a nested `run()` on a *different* manager must open its own boundary (and
 * snapshot its own data source) rather than joining someone else's.
 */
const inTransaction = new AsyncLocalStorage<InMemoryTransactionManager>();

/**
 * An in-memory implementation of {@link TransactionManager} with snapshot
 * rollback.
 *
 * On `run()`, the backing {@link InMemoryDataSource}'s stores are
 * deep-snapshotted; if `fn` throws, the stores are restored to that snapshot
 * (rollback). Otherwise the transaction commits (writes stay).
 *
 * Rollback restores the store-visible state: entities read back afterwards
 * are clones of their pre-transaction values. References callers held to
 * entities before the transaction keep their own later mutations — the stores
 * no longer alias them after a rollback.
 *
 * Overlapping `run()` calls are rejected (the backing store can only hold one
 * snapshot at a time); a second concurrent call fails loud rather than
 * silently discarding the first run's commits on rollback.
 *
 * @example
 * ```ts
 * import { InMemoryDataSource, InMemoryTransactionManager } from '@ndigo/orm';
 *
 * const dataSource = new InMemoryDataSource();
 * const transactions = new InMemoryTransactionManager(dataSource);
 * dataSource.createStore('users');
 * dataSource.getStore('users').set(1, 'Ada');
 *
 * await transactions.run(() => {
 *     dataSource.getStore('users').set(2, 'Grace');
 *     throw new Error('rollback');
 * }).catch(() => undefined);
 *
 * console.log(dataSource.getStore('users').size); // 1
 * ```
 */
export class InMemoryTransactionManager implements TransactionManager {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "InMemoryTransactionManager".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InMemoryTransactionManager]"
     */
    get [Symbol.toStringTag](): string {
        return 'InMemoryTransactionManager';
    }

    #tail: Promise<unknown> = Promise.resolve();
    #active = false;
    #dataSource: InMemoryDataSource;

    /**
     * Creates the manager over an in-memory data source.
     *
     * @param dataSource - The in-memory data source to snapshot/roll back.
     */
    constructor(dataSource: InMemoryDataSource) {
        this.#dataSource = dataSource;
    }

    /**
     * Whether a transaction is currently active.
     *
     * @returns Whether a run is in progress.
     */
    isActive(): boolean {
        return this.#active;
    }

    /**
     * Runs `fn` in a transaction, rolling the snapshot back on failure; from
     * inside the boundary's own async context the call joins it instead of
     * taking a second snapshot.
     *
     * @param fn - The work to run.
     * @returns The work's result.
     */
    run<T>(fn: () => T | Promise<T>): Promise<T> {
        if (inTransaction.getStore() === this) {
            // Joined: the outermost boundary owns commit and rollback.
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

    /** Takes the snapshot, runs the body, and commits or restores. */
    async #execute<T>(fn: () => T | Promise<T>): Promise<T> {
        this.#active = true;
        const snapshot = this.#dataSource.snapshot();
        try {
            return await inTransaction.run(this, async () => fn());
        } catch (error) {
            // Rollback: rewind the data source to the pre-transaction state.
            this.#dataSource.restore(snapshot);
            throw error;
        } finally {
            this.#active = false;
        }
    }
}
