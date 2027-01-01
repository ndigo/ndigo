/**
 * Route interceptor enforcing `@authenticated` / `@authorized` metadata.
 */
import {
    type RouteHandlerInterceptor,
    type ModelAndView,
    RouteHandlerMethod,
    type InterceptorDenial,
    denialOf,
} from '@ndigo/dispatcher';
import { type Route } from '@ndigo/router';
import { authenticatedSpec, authorizedRoles, authorizedScopesSpec } from '@ndigo/auth-core';
import { type AuthServer } from './server';

/** Denial behavior overrides for {@link AuthRouteGuard}. */
export interface AuthGuardDenialInit {
    /** Status for missing/invalid credentials (default `401`). */
    unauthenticatedStatus?: number;
    /** Status for insufficient roles (default `403`). */
    forbiddenStatus?: number;
    /**
     * `WWW-Authenticate` challenge for a `401` denial. Omitted defaults to
     * `'Bearer'`; `null` omits the header for cookie-session routes so MCP
     * clients do not try a bearer/OAuth flow. A custom string is sent verbatim.
     */
    wwwAuthenticate?: string | null;
}

/**
 * A {@link RouteHandlerInterceptor} that enforces authentication and authorization
 * requirements declared via the `@authenticated` and `@authorized` decorators.
 *
 * This guard integrates with {@link AuthServer} to verify the principal's identity
 * and roles before allowing the request to proceed to the handler.
 *
 * Validation targets one explicitly selected authentication adapter (scheme);
 * the guard never tries every registered adapter, which could accept tokens
 * issued for an unrelated scheme.
 *
 * Denials fail closed with an explicit {@link InterceptorDenial}: `401` for
 * missing/invalid credentials, `403` for insufficient roles. The platform
 * adapter finalizes the response, so denied requests never stay open.
 *
 * @example
 * ```ts
 * import { AuthRouteGuard, AuthServer } from '@ndigo/auth-server';
 * import { authenticated } from '@ndigo/auth-core';
 * import { PathRoute } from '@ndigo/router';
 *
 * class ProfileController {
 *     @authenticated
 *     show(): string {
 *         return 'profile';
 *     }
 * }
 *
 * const guard = new AuthRouteGuard(new AuthServer(), () => null, 'credentials');
 * const denial = await guard.preHandle(new PathRoute('/me'), { handler: new ProfileController(), method: 'show' });
 *
 * console.log(JSON.stringify(denial)); // '{"statusCode":401,"body":{"error":"Unauthorized"}}'
 * ```
 */
export class AuthRouteGuard implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthRouteGuard".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthRouteGuard]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthRouteGuard';
    }

    #authServer: AuthServer;
    #adapterId: string;
    #tokenExtractor: (route: Route) => string | null;
    #denialOptions: AuthGuardDenialInit;

    /**
     * Creates the guard with the given token extraction and denial policy.
     *
     * @param authServer - The server-side auth coordinator.
     * @param tokenExtractor - A function to extract the auth token from the route/request.
     * @param adapterId - The ID of the authentication adapter to validate with.
     * @param denialOptions - Denial status overrides.
     */
    constructor(
        authServer: AuthServer,
        tokenExtractor: (route: Route) => string | null,
        adapterId: string,
        denialOptions: AuthGuardDenialInit = {}
    ) {
        this.#authServer = authServer;
        this.#adapterId = adapterId;
        this.#tokenExtractor = tokenExtractor;
        this.#denialOptions = denialOptions;
    }

    #deny(statusCode: number): InterceptorDenial {
        return denialOf(statusCode, {
            body: { error: statusCode === 401 ? 'Unauthorized' : 'Forbidden' },
            ...(statusCode === 401 && this.#denialOptions.wwwAuthenticate !== undefined
                ? { wwwAuthenticate: this.#denialOptions.wwwAuthenticate }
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

        const token = this.#tokenExtractor(route);
        if (!token) {
            return this.#deny(this.#denialOptions.unauthenticatedStatus ?? 401);
        }

        // Fail closed: an unregistered adapter is a configuration error, but
        // the request is still denied with 401 rather than thrown open.
        const principal = await this.#authServer.validate(this.#adapterId, token).catch(() => null);
        if (!principal) {
            return this.#deny(this.#denialOptions.unauthenticatedStatus ?? 401);
        }

        if (requiredRoles.length > 0 && !requiredRoles.every((role) => principal.hasRole(role))) {
            return this.#deny(this.#denialOptions.forbiddenStatus ?? 403);
        }

        if (requiredScopes.length > 0 && !requiredScopes.every((scope) => principal.hasScope(scope))) {
            return this.#deny(this.#denialOptions.forbiddenStatus ?? 403);
        }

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
