/**
 * Interceptor that attaches the request session.
 */
import { type RouteHandlerInterceptor, type ModelAndView } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';
import { type SessionStore } from '@ndigo/auth-core';
import { getNodeRequest } from './node-request';
import { hasDuplicateCookie } from './cookie-parser';
import { SESSION_COOKIE } from './session-cookie';

/**
 * Bridges the session cookie into the documented `request.session` seam:
 * reads the `__Host-ndigo-session` cookie, resolves it through a
 * {@link SessionStore} and populates the session bag with `principal` and `token` **before**
 * dispatch — so `requestSessionValue('principal')` / `@session` bindings
 * work for cookie-authenticated requests.
 *
 * Add to your handler mapping alongside `AuthRouteGuard` (which enforces
 * `@authenticated`/`@authorized` and fails closed with 401/403):
 *
 * ```ts
 * const sessionToken = (route: Route) => getNodeRequest(route)?.cookies[SESSION_COOKIE] ?? null;
 * mapping.interceptors.push(new NodeSessionRouteHandlerInterceptor(sessionStore));
 * mapping.interceptors.push(new AuthRouteGuard(authServer, sessionToken, 'credentials'));
 * ```
 *
 * Security contract:
 * - an absent, unknown or expired session leaves the bag **empty**
 *   (anonymous) — the guard then denies; nothing is ever fabricated;
 * - a request presenting the session cookie name more than once is treated
 *   as unauthenticated (cookie tossing / planting fails closed);
 * - the interceptor only reads cookies + the store; it never sets cookies
 *   (login/logout own that — see `setSessionCookie`/`clearSessionCookie`);
 * - token values are the opaque ids issued by the store.
 *
 * @example
 * ```ts
 * import { DefaultPrincipal } from '@ndigo/auth-core';
 * import { NODE_REQUEST_ATTRIBUTE, NodeSessionRouteHandlerInterceptor, SESSION_COOKIE } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const principal = new DefaultPrincipal('user-42', 'Ada', ['admin']);
 * const store = {
 *     kind: 'memory', create: async () => 'session-1', get: async () => ({ principal, tokenVersion: 1, issuedAt: Date.now() }),
 *     rotate: async () => ({ id: 'session-2', expiresAt: Date.now() + 60_000 }), delete: async () => {}, deleteForUser: async () => 0,
 * };
 * const route = new PathRoute('/account');
 * const request = { headers: {}, body: {}, cookies: { [SESSION_COOKIE]: 'token-1' }, session: {} as Record<string, unknown> };
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = request;
 *
 * console.log(await new NodeSessionRouteHandlerInterceptor(store).preHandle(route)); // true
 * console.log(request.session['token']); // 'token-1'
 * ```
 */
export class NodeSessionRouteHandlerInterceptor implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NodeSessionRouteHandlerInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NodeSessionRouteHandlerInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'NodeSessionRouteHandlerInterceptor';
    }

    readonly #sessionStore: SessionStore;
    readonly #cookieName: string;

    /**
     * @param sessionStore - Resolves opaque session ids to records.
     * @param cookieName - The session cookie name to read (default
     *   {@link SESSION_COOKIE}); pass the same name given to
     *   `setSessionCookie` when a deployment overrides it.
     */
    constructor(sessionStore: SessionStore, cookieName: string = SESSION_COOKIE) {
        this.#sessionStore = sessionStore;
        this.#cookieName = cookieName;
    }

    /**
     * Restores the session principal from the session cookie before dispatch.
     *
     * @param route - The route being dispatched.
     * @returns Whether to proceed.
     */
    async preHandle(route: Route): Promise<boolean> {
        const request = getNodeRequest(route);
        if (!request) return true;
        // Cookie tossing / planting: more than one cookie with the session
        // name is attacker-controlled ambiguity — fail closed (anonymous)
        // instead of trusting the first or last occurrence.
        if (hasDuplicateCookie(request.headers?.['cookie'], this.#cookieName)) return true;
        const token = request.cookies?.[this.#cookieName];
        if (!token) return true;

        const record = await this.#sessionStore.get(token);
        if (!record) return true;

        request.session['principal'] = record.principal;
        request.session['token'] = token;
        return true;
    }

    /**
     * No-op post-handle hook.
     *
     * @param _route - The dispatched route.
     * @param _handler - The handler that ran.
     * @param _modelAndView - The produced model and view.
     * @returns A promise that resolves immediately.
     */
    async postHandle(_route: Route, _handler: object | undefined, _modelAndView: ModelAndView): Promise<void> {
        // no-op — session restoration happens before dispatch.
    }

    /**
     * No-op completion hook.
     *
     * @param _route - The dispatched route.
     * @param _handler - The handler that ran.
     * @param _error - The error raised, if any.
     * @returns A promise that resolves immediately.
     */
    async completeHandle(_route: Route, _handler: object | undefined, _error: Error | null): Promise<void> {
        // no-op.
    }
}
