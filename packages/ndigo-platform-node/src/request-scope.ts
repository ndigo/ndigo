/**
 * The per-request scope: ambient access to the request that is dispatching.
 *
 * HTTP dispatch runs inside an `AsyncLocalStorage` frame holding the current
 * {@link Route} and its {@link NodeRequest}, so code with no plumbing — a
 * woven `MethodInterceptor`, a service, a view renderer — can read the
 * dispatching request (its session bag, its principal) without every layer
 * passing it down. Outside dispatch (startup, timers, standalone weaving,
 * tests driving a dispatcher directly) the scope is empty and the readers
 * return `undefined`/`null`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { likePrincipal, type Principal } from '@ndigo/auth-core';
import type { Route } from '@ndigo/router';

import { getNodeRequest, type NodeRequest } from './node-request';

/**
 * One dispatch's ambient frame.
 */
interface RequestScopeFrame {
    /** The route being dispatched. */
    readonly route: Route;
    /** The node request hanging off the route's attributes. */
    readonly request: NodeRequest;
}

/** The dispatch-time storage. One process-wide instance: frames nest per request. */
const scope = new AsyncLocalStorage<RequestScopeFrame>();

/**
 * Runs `action` with `route` as the ambient request scope.
 *
 * The HTTP request pipeline wraps every dispatch in this call. Routes without
 * a `NodeRequest` attribute (hand-made test doubles, socket-adjacent paths)
 * run `action` unwrapped — the readers then behave exactly as they do outside
 * dispatch.
 *
 * @param route - The route being dispatched.
 * @param action - The dispatch step to run (sync or async).
 * @returns Whatever `action` returns.
 *
 * @example
 * ```ts
 * import { runWithRequestScope } from '@ndigo/platform-node';
 * import type { Route } from '@ndigo/router';
 *
 * declare const route: Route;
 * const value = runWithRequestScope(route, () => 'ok');
 * ```
 */
export function runWithRequestScope<T>(route: Route, action: () => T): T {
    const request = getNodeRequest(route);
    if (request === undefined) {
        return action();
    }
    return scope.run({ route, request }, action);
}

/**
 * The route currently being dispatched, or `undefined` outside dispatch.
 *
 * @returns The ambient route.
 *
 * @example
 * ```ts
 * import { currentRoute } from '@ndigo/platform-node';
 *
 * const route = currentRoute(); // undefined outside dispatch
 * ```
 */
export function currentRoute(): Route | undefined {
    return scope.getStore()?.route;
}

/**
 * The node request of the dispatch in progress, or `undefined` outside
 * dispatch (startup, timers, standalone weaving, direct dispatcher calls).
 *
 * @returns The ambient node request.
 *
 * @example
 * ```ts
 * import { currentNodeRequest } from '@ndigo/platform-node';
 *
 * const request = currentNodeRequest(); // undefined outside dispatch
 * ```
 */
export function currentNodeRequest(): NodeRequest | undefined {
    return scope.getStore()?.request;
}

/**
 * The principal of the dispatch in progress, or `null` when there is none.
 *
 * Reads the same session bag the session/identity interceptors fill before
 * dispatch (`request.session['principal']`), so it is visible only when such
 * an interceptor ran ahead of the call. Auth pipelines that validate a token
 * without filling the bag yield `null` — an audit that must not miss the
 * actor should require the session interceptor in its pipeline.
 *
 * @returns The ambient principal, or `null` when anonymous or outside dispatch.
 *
 * @example
 * ```ts
 * import { currentPrincipal } from '@ndigo/platform-node';
 * import type { MethodInterceptor } from '@ndigo/advice';
 *
 * const audit = { record: (_actor: string, _method: string): void => {} };
 * const auditor: MethodInterceptor = {
 *     invoke(invocation, next) {
 *         const actor = currentPrincipal(); // null when anonymous
 *         audit.record(actor?.id ?? 'anonymous', String(invocation.methodName));
 *         return next();
 *     },
 * };
 * ```
 */
export function currentPrincipal(): Principal | null {
    const principal = scope.getStore()?.request.session['principal'];
    return likePrincipal(principal) ? principal : null;
}
