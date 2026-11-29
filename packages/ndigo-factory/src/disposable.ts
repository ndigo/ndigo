/**
 * Bridges the standard explicit-resource-management protocol
 * (`Symbol.dispose` / `Symbol.asyncDispose`) onto the container's lifecycle
 * contracts.
 *
 * The two are different axes and stay different contracts (the lifecycle
 * consolidation and the explicit-resource-management decisions): `using` is
 * *lexical* — the language releases the binding at scope exit —
 * while `Destroyable`/`AsyncDestroyable` are *ownership* — the container
 * releases the value on entry destroy or context close. These adapters move a
 * standard resource across that boundary explicitly; the release path never
 * recognizes the symbols on its own.
 */
import type { AsyncDestroyable, Destroyable } from './lifecycle';

/**
 * Adapts a standard disposable (`Disposable`, a `DisposableStack`, a handle
 * from a dependency) to the container's {@link Destroyable} contract.
 *
 * The adapter is idempotent — the container requires a safe double release,
 * the protocol does not promise one — and it propagates errors instead of
 * swallowing them. A resource that only implements `Symbol.asyncDispose` is
 * rejected: the synchronous close path could never await it, so use
 * {@link toAsyncDestroyable} and hand the adapter to an awaited drain.
 *
 * @param resource - The disposable resource, or `null`/`undefined` (a no-op
 *   adapter, mirroring `using x = null`).
 * @returns A `Destroyable` forwarding to `resource[Symbol.dispose]`.
 * @throws `TypeError` when the resource implements no usable dispose method.
 *
 * @example
 * ```ts
 * class Database implements Destroyable {
 *     readonly #release = toDestroyable(openClient());
 *     destroy(): void {
 *         this.#release.destroy();
 *     }
 * }
 * ```
 */
export function toDestroyable(resource: unknown): Destroyable {
    const dispose = disposeMethodOf(resource, false);
    let released = false;

    return {
        destroy(): void {
            if (released || dispose === undefined) {
                return;
            }
            released = true;
            dispose();
        },
    };
}

/**
 * Adapts a standard disposable to {@link AsyncDestroyable}: `destroy()`
 * awaits `resource[Symbol.asyncDispose]()` when present, otherwise the
 * synchronous `Symbol.dispose` (the `await using` fallback). Register the
 * adapter where the release is actually awaited — the platform
 * `gracefulShutdown` drain — or await it yourself; the container calls
 * `destroy()` without awaiting.
 *
 * @param resource - The disposable resource, or `null`/`undefined` (a no-op
 *   adapter).
 * @returns An `AsyncDestroyable` forwarding to the resource's dispose method.
 * @throws `TypeError` when the resource implements no usable dispose method.
 *
 * @example
 * ```ts
 * gracefulShutdown(context, {
 *     resources: [toAsyncDestroyable(resource)],
 * });
 * ```
 */
export function toAsyncDestroyable(resource: unknown): AsyncDestroyable {
    const dispose = disposeMethodOf(resource, true);
    let released = false;

    return {
        destroy(): Promise<void> {
            if (released || dispose === undefined) {
                return Promise.resolve();
            }
            released = true;
            // Promise.try converts a synchronous throw from the resource's
            // dispose into a rejection — the AsyncDestroyable contract must
            // never throw synchronously.
            return Promise.try(dispose).then(() => undefined);
        },
    };
}

/**
 * Resolves the resource's dispose method, preferring the async symbol when
 * `preferAsync` is set (the `await using` order).
 *
 * @param resource - The candidate resource.
 * @param preferAsync - Whether `Symbol.asyncDispose` is acceptable.
 * @returns A bound-callable dispose function, or `undefined` for a nullish
 *   resource.
 * @throws `TypeError` when the resource has no usable method, or an
 *   async-only resource is requested synchronously.
 */
function disposeMethodOf(resource: unknown, preferAsync: boolean): (() => unknown) | undefined {
    if (resource === null || resource === undefined) {
        return undefined;
    }

    const candidate = resource as Partial<Record<symbol, unknown>>;
    const asyncDispose = candidate[Symbol.asyncDispose];
    const syncDispose = candidate[Symbol.dispose];

    if (typeof asyncDispose === 'function' && preferAsync) {
        return (): unknown => asyncDispose.call(resource);
    }
    if (typeof syncDispose === 'function') {
        return (): unknown => syncDispose.call(resource);
    }
    if (typeof asyncDispose === 'function') {
        throw new TypeError(
            'toDestroyable: the resource only implements Symbol.asyncDispose — the synchronous close path ' +
                'cannot await it. Use toAsyncDestroyable and register the adapter where the release is awaited ' +
                '(the graceful-shutdown drain).'
        );
    }
    throw new TypeError(
        'toDestroyable: the resource implements neither Symbol.dispose nor Symbol.asyncDispose — ' +
            'it is not a disposable resource.'
    );
}
