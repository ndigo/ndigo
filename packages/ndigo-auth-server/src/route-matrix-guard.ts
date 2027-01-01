/**
 * Route interceptor that tries multiple auth schemes in order.
 */
import {
    type RouteHandlerInterceptor,
    type ModelAndView,
    RouteHandlerMethod,
    type InterceptorDenial,
    denialOf,
} from '@ndigo/dispatcher';
import { type Route } from '@ndigo/router';
import { authenticatedSpec, authorizedRoles, authorizedScopesSpec, type Principal } from '@ndigo/auth-core';
import { type AuthServer } from './server';

/**
 * One authentication scheme: an explicit adapter id plus a function that pulls
 * that scheme's raw credential off the route. The guard tries the schemes in
 * declaration order and validates the first non-empty credential it finds — so
 * a single route can accept, say, a session cookie AND a `Bearer` token without
 * either being validated against the wrong adapter.
 *
 * @example
 * ```ts
 * const value = {} as AuthScheme;
 * ```
 */
export interface AuthScheme {
    /** The explicit adapter id this scheme's credential is validated against. */
    readonly adapterId: string;
    /** Extracts this scheme's raw credential from the route, or `null`/'' when absent. */
    readonly extract: (route: Route) => string | null;
}

/** Options for {@link AuthMatrixGuard}. */
export interface AuthMatrixGuardInit {
    /** The schemes to try, in fallback order — explicit adapter ids only. */
    readonly schemes: readonly AuthScheme[];
    /**
     * Called with the resolved principal and the winning token so the caller can
     * stash it (e.g. into `request.session`) for handlers to bind. Omit for a
     * pure allow/deny guard.
     */
    readonly onAuthenticated?: (route: Route, principal: Principal, token: string) => void;
    /**
     * `WWW-Authenticate` challenge for a `401` denial. Omitted defaults to
     * `'Bearer'`; `null` omits the header for cookie-session routes so MCP
     * clients do not try a bearer/OAuth flow. A custom string is sent verbatim.
     */
    readonly wwwAuthenticate?: string | null;
}

/**
 * A {@link RouteHandlerInterceptor} that enforces `@authenticated` /
 * `@authorized` over **multiple** schemes — the multi-scheme counterpart to
 * {@link "route-guard".AuthRouteGuard | AuthRouteGuard}, which validates a single explicit adapter id from a
 * single place.
 *
 * It reads the same metadata keys as {@link "route-guard".AuthRouteGuard | AuthRouteGuard} (`@ndigo/auth-core`'s
 * `AUTH_REQUIRED_KEY`/`AUTH_ROLES_KEY`), resolves the principal through
 * `AuthServer.validateAny(token, […explicit scheme order…])` — the documented
 * ordered-fallback seam, never "try every registered adapter" — and denies
 * exactly like the framework guard: `401` unauthenticated, `403` insufficient
 * role. Both are {@link InterceptorDenial}s, so the platform finalizes them as
 * RFC 9457 problem documents.
 *
 * The credential extraction is injected per scheme (transport-agnostic), so this
 * guard carries no platform dependency — the caller supplies how each scheme's
 * credential is read and, optionally, where the resolved principal is stored.
 *
 * @example
 * ```ts
 * import { AuthMatrixGuard, AuthServer } from '@ndigo/auth-server';
 * import { authenticated } from '@ndigo/auth-core';
 * import { PathRoute } from '@ndigo/router';
 *
 * class AdminController {
 *     @authenticated
 *     purge(): void {}
 * }
 *
 * const guard = new AuthMatrixGuard(new AuthServer(), {
 *     schemes: [{ adapterId: 'credentials', extract: () => null }],
 * });
 * const denial = await guard.preHandle(new PathRoute('/admin'), { handler: new AdminController(), method: 'purge' });
 *
 * console.log(JSON.stringify(denial)); // '{"statusCode":401,"body":{"error":"Unauthorized"}}'
 * ```
 */
export class AuthMatrixGuard implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthMatrixGuard".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthMatrixGuard]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthMatrixGuard';
    }

    #authServer: AuthServer;
    #schemes: readonly AuthScheme[];
    #onAuthenticated?: (route: Route, principal: Principal, token: string) => void;
    #wwwAuthenticate: string | null | undefined;

    /**
     * Creates the guard with the explicit scheme list.
     *
     * @param authServer - The server-side auth coordinator (adapter resolution).
     * @param init - The explicit scheme list and optional principal sink.
     */
    constructor(authServer: AuthServer, init: AuthMatrixGuardInit) {
        this.#authServer = authServer;
        this.#schemes = [...init.schemes];
        this.#onAuthenticated = init.onAuthenticated;
        this.#wwwAuthenticate = init.wwwAuthenticate;
    }

    #deny(statusCode: number): InterceptorDenial {
        return denialOf(statusCode, {
            body: { error: statusCode === 401 ? 'Unauthorized' : 'Forbidden' },
            ...(statusCode === 401 && this.#wwwAuthenticate !== undefined
                ? { wwwAuthenticate: this.#wwwAuthenticate }
                : {}),
        });
    }

    /**
     * Checks authentication and authorization metadata on the handler before
     * allowing execution to proceed.
     *
     * @param route - The route being dispatched.
     * @param handler - The route handler carrying decorator metadata.
     * @returns `true` to proceed, or a denial response.
     */
    async preHandle(route: Route, handler: object | undefined): Promise<boolean | InterceptorDenial> {
        const methodHandler = handler as RouteHandlerMethod | undefined;
        // Handles unwrap the instance and walk the hierarchy; a handler with
        // no recorded metadata reads as absent.
        const target = methodHandler?.handler;
        const methodName: string | null = typeof methodHandler?.method === 'string' ? methodHandler.method : null;

        const classRequiresAuth = authenticatedSpec.has(target);
        const methodRequiresAuth = methodName !== null && authenticatedSpec.has(target, methodName);
        const classRoles = authorizedRoles.of(target) ?? [];
        const methodRoles = methodName !== null ? (authorizedRoles.of(target, methodName) ?? []) : [];
        const classScopes = authorizedScopesSpec.of(target) ?? [];
        const methodScopes = methodName !== null ? (authorizedScopesSpec.of(target, methodName) ?? []) : [];

        const requiredRoles = [...classRoles, ...methodRoles];
        const requiredScopes = [...classScopes, ...methodScopes];
        const requiresAuth = classRequiresAuth || methodRequiresAuth || requiredScopes.length > 0;

        if (!requiresAuth && requiredRoles.length === 0) {
            return true;
        }

        // First non-empty credential wins, in declared scheme order, and the
        // token is validated against THAT scheme's adapter only: offering it
        // to every scheme lets a credential from one transport be accepted by
        // an unrelated adapter.
        let token: string | null = null;
        let adapterId: string | null = null;
        for (const scheme of this.#schemes) {
            const candidate = scheme.extract(route);
            if (candidate !== null && candidate !== '') {
                token = candidate;
                adapterId = scheme.adapterId;
                break;
            }
        }
        if (token === null || adapterId === null) {
            return this.#deny(401);
        }

        // Fail closed: an unregistered adapter id is a configuration error, but the
        // request is still denied — never let an error open a guarded route.
        const principal: Principal | null = await this.#authServer.validateAny(token, [adapterId]).catch(() => null);
        if (principal === null) {
            return this.#deny(401);
        }

        if (requiredRoles.length > 0 && !requiredRoles.every((role) => principal.hasRole(role))) {
            return this.#deny(403);
        }

        if (requiredScopes.length > 0 && !requiredScopes.every((scope) => principal.hasScope(scope))) {
            return this.#deny(403);
        }

        this.#onAuthenticated?.(route, principal, token);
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
        // no-op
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
        // no-op
    }
}
