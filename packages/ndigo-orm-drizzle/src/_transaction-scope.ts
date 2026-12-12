/**
 * Async-context binding between `DrizzleTransactionManager.run(fn)` and the
 * client every statement inside `fn` is issued through.
 *
 * The binding is what makes a transaction boundary real on a pooled client:
 * `@libsql/client` 0.18 gives every local `execute()` its own pooled
 * connection, so an open transaction can only cover the statements that are
 * routed to it. `AsyncLocalStorage` keeps that routing to the async context
 * that entered `run(fn)` (and its descendants); statements issued from another
 * context — a different request, a background job — keep using the pool instead
 * of silently joining someone else's transaction.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Transaction } from '@libsql/client';

/**
 * The transaction bound to the running async context, together with the
 * client wrapper that owns it.
 *
 * The owner is part of the store because the binding is process-wide: a
 * second data source in the same process (tests, multi-tenant apps, a
 * main DB plus an auth DB) must not have its statements routed into the
 * first data source's transaction, and a nested `run()` on the second
 * manager must not "join" the first.
 */
export interface TransactionScope {
    /** The client wrapper whose data source opened the transaction. */
    readonly owner: object;
    /** The open transaction. */
    readonly transaction: Transaction;
}

const scope = new AsyncLocalStorage<TransactionScope>();

/**
 * The transaction scope of the calling async context, when it belongs to
 * `owner`.
 *
 * @param owner - The client wrapper asking; omit to read the scope regardless
 *   of owner.
 * @returns The matching scope, or `undefined` outside a transaction boundary
 *   (or inside another data source's).
 */
export const currentScope = (owner?: object): TransactionScope | undefined => {
    const store = scope.getStore();
    if (store === undefined) {
        return undefined;
    }
    return owner === undefined || store.owner === owner ? store : undefined;
};

/**
 * The transaction belonging to `owner` in the calling async context.
 *
 * @param owner - The client wrapper asking; omit to read the transaction
 *   regardless of owner.
 * @returns The open transaction, or `undefined` outside a transaction boundary.
 */
export const currentTransaction = (owner?: object): Transaction | undefined => currentScope(owner)?.transaction;

/**
 * Runs `fn` with `transaction` bound to its async context for `owner`.
 *
 * @param owner - The client wrapper whose statements route to the transaction.
 * @param transaction - The transaction statements should be routed to.
 * @param fn - The transaction body.
 * @returns The body's result once it settles.
 */
export const runInTransaction = <T>(owner: object, transaction: Transaction, fn: () => Promise<T>): Promise<T> =>
    scope.run({ owner, transaction }, fn);
