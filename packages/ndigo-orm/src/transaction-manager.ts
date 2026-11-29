/**
 * Transaction contracts and the in-memory snapshot manager.
 */
import { IllegalStateError } from '@ndigo/core';
import { InMemoryDataSource } from './data-source';

/**
 * Manages transaction boundaries for a data source.
 *
 * Concrete implementations (e.g., `DrizzleTransactionManager`) wrap
 * the underlying database's begin/commit/rollback primitives.
 *
 * Inject a `TransactionManager` into a service class, declare the boundary
 * with {@link annotations.transactional | transactional}, and advise the
 * instance with `TransactionalInterceptor` — the declaration alone opens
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
 *     { when: hasAnnotation(transactionalMethod), use: new TransactionalInterceptor() },
 * ]);
 * ```
 *
 * A transactional method that calls another one joins the open boundary rather
 * than opening a second, because both implementations reject an
 * already-active transaction.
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
     * Runs `fn` in a transaction, rolling the snapshot back on failure.
     *
     * @param fn - The work to run.
     * @returns The work's result.
     */
    async run<T>(fn: () => T | Promise<T>): Promise<T> {
        if (this.#active) {
            throw new IllegalStateError('InMemoryTransactionManager: a transaction is already active');
        }

        // Set the latch synchronously (no await in between) so a concurrent
        // run() started before this one's first await observes it.
        this.#active = true;
        const snapshot = this.#dataSource.snapshot();
        try {
            const result = await fn();
            // Commit: keep the writes (the snapshot is simply discarded).
            return result;
        } catch (error) {
            // Rollback: rewind the data source to the pre-transaction state.
            this.#dataSource.restore(snapshot);
            throw error;
        } finally {
            this.#active = false;
        }
    }
}
