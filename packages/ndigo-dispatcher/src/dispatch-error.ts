/**
 * Swallowed dispatch failure recording (DSV-B1).
 */
import { Route } from '@ndigo/router';

/**
 * Route attribute key under which the dispatcher records a dispatch/render
 * failure that it swallowed (DSV-B1).
 *
 * The dispatcher must not reject `dispatch()` — browser callers invoke
 * `void dispatcher.dispatch(route)` — so a handler-adapter, view-resolution,
 * or render failure that remains after `completeHandle` interceptors have run
 * is written to `route.attributes[DISPATCH_ERROR_ATTRIBUTE]` instead. A
 * platform adapter that owns an HTTP response reads it back with
 * {@link getDispatchError} to finalize a deterministic error response rather
 * than leaving the request open. The value is the `Error` that remained
 * unhandled; the attribute is absent when dispatch completed cleanly (or when
 * a resolved error view / streaming view already produced a response).
 */
export const DISPATCH_ERROR_ATTRIBUTE = '__dispatch:error';

/**
 * Records a swallowed dispatch failure on the route (DSV-B1).
 *
 * @param route - The route the dispatch was processing.
 * @param error - The error that remained unhandled after `completeHandle`.
 *
 * @example
 * ```ts
 * setDispatchError(route, error);
 * const recorded = getDispatchError(route);
 * ```
 */
export function setDispatchError(route: Route, error: Error): void {
    if (route.attributes) {
        route.attributes[DISPATCH_ERROR_ATTRIBUTE] = error;
    }
}

/**
 * Reads the swallowed dispatch failure recorded on the route, if any.
 *
 * @param route - The route the dispatch was processing.
 * @returns The recorded error, or `null` when dispatch completed
 *   without an unhandled failure.
 *
 * @example
 * ```ts
 * const error = getDispatchError(route);
 * ```
 */
export function getDispatchError(route: Route): Error | null {
    return (route.attributes?.[DISPATCH_ERROR_ATTRIBUTE] as Error | undefined) ?? null;
}
