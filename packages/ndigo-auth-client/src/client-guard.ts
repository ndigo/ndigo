/**
 * Router guard enforcing `@authenticated` / `@authorized` metadata.
 */
import { authenticatedSpec, authorizedRoles, authorizedScopesSpec } from '@ndigo/auth-core';
import { type AuthClient } from './client';

/**
 * Metadata for a route's authentication requirements.
 *
 * @example
 * ```ts
 * const value = {} as AuthRouteMetadata;
 * ```
 */
export interface AuthRouteMetadata {
    /** Whether authentication is required. */
    requiresAuth: boolean;
    /** Roles required to proceed. */
    requiredRoles: string[];
    /** OAuth scopes required to proceed (a scope requirement implies auth). */
    requiredScopes: string[];
}

/**
 * Extracts authentication metadata from a route's handler.
 *
 * @param handler - The route handler object.
 * @returns The authentication metadata for the route.
 *
 * @example
 * ```ts
 * extractAuthMetadata();
 * ```
 */
export function extractAuthMetadata(handler: object | undefined): AuthRouteMetadata {
    // The server AuthRouteGuard reads metadata from `methodHandler.handler`, and the
    // router hands out a RouteHandlerMethod — unwrap that shape (a wrapped controller
    // instance plus the method name). Anything else (a plain controller instance, or
    // a hand-built `{ constructor: metadata, method }` object) is its own target, with
    // `method` read directly when present.
    const candidate = handler as { handler?: unknown; method?: unknown } | undefined;
    const isWrapped =
        candidate !== undefined &&
        candidate !== null &&
        typeof candidate.handler === 'object' &&
        candidate.handler !== null &&
        typeof candidate.method === 'string';
    const target: object | undefined = isWrapped ? (candidate.handler as object) : handler;
    const rawMethod: unknown = isWrapped ? candidate.method : candidate?.method;
    const methodName: string | null = typeof rawMethod === 'string' ? rawMethod : null;

    // The handles unwrap the instance and walk the hierarchy; a handler with
    // no recorded metadata reads as absent.
    const classRequiresAuth = authenticatedSpec.has(target);
    const methodRequiresAuth = methodName !== null && authenticatedSpec.has(target, methodName);
    const classRoles = authorizedRoles.of(target) ?? [];
    const methodRoles = methodName !== null ? (authorizedRoles.of(target, methodName) ?? []) : [];
    const classScopes = authorizedScopesSpec.of(target) ?? [];
    const methodScopes = methodName !== null ? (authorizedScopesSpec.of(target, methodName) ?? []) : [];
    const requiredRoles = [...classRoles, ...methodRoles];
    const requiredScopes = [...classScopes, ...methodScopes];

    return {
        // A scope requirement implies auth, exactly like the server guards.
        requiresAuth: classRequiresAuth || methodRequiresAuth || requiredScopes.length > 0,
        requiredRoles,
        requiredScopes,
    };
}

/**
 * Options for the login redirect a {@link ClientAuthGuard} produces.
 *
 * @example
 * ```ts
 * const init: ClientAuthGuardInit = { returnTo: true };
 * ```
 */
export interface ClientAuthGuardInit {
    /**
     * Append the requested route to the login redirect as a query parameter, so
     * the login page can send the user back after signing in. Default `false`.
     */
    readonly returnTo?: boolean;
    /**
     * The query-parameter name carrying the requested route when
     * {@link ClientAuthGuardInit.returnTo} is on. Default `'returnTo'`.
     */
    readonly returnToParam?: string;
}

/**
 * A client-side guard for the Ndigo router that enforces authentication
 * and authorization requirements declared via the `@authenticated` and `@authorized` decorators.
 *
 * This guard prevents unauthorized access to views by checking the {@link AuthClient}
 * state before allowing navigation to proceed.
 *
 * @example
 * ```ts
 * import { AuthClient, ClientAuthGuard } from '@ndigo/auth-client';
 * import { authenticated } from '@ndigo/auth-core';
 *
 * @authenticated
 * class ProfileController {
 *     show(): string {
 *         return 'profile';
 *     }
 * }
 *
 * const guard = new ClientAuthGuard(new AuthClient());
 *
 * console.log(await guard.preNavigate(new ProfileController())); // '/login'
 * ```
 */
export class ClientAuthGuard {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ClientAuthGuard".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ClientAuthGuard]"
     */
    get [Symbol.toStringTag](): string {
        return 'ClientAuthGuard';
    }

    #authClient: AuthClient;
    #loginRedirect: string;
    #forbiddenRedirect: string;
    readonly #returnTo: boolean;
    readonly #returnToParam: string;

    /**
     * Creates the guard with the given redirects.
     *
     * @param authClient - The client-side authentication manager.
     * @param loginRedirect - The route to redirect to if unauthenticated.
     * @param forbiddenRedirect - The route to redirect to if unauthorized.
     * @param init - Login-redirect options (carry the requested route as `returnTo`).
     */
    constructor(
        authClient: AuthClient,
        loginRedirect: string = '/login',
        forbiddenRedirect: string = '/forbidden',
        init: ClientAuthGuardInit = {}
    ) {
        this.#authClient = authClient;
        this.#loginRedirect = loginRedirect;
        this.#forbiddenRedirect = forbiddenRedirect;
        this.#returnTo = init.returnTo === true;
        this.#returnToParam = init.returnToParam ?? 'returnTo';
    }

    /**
     * Checks authentication and authorization requirements before navigation.
     *
     * @param handler - The route handler (a `RouteHandlerMethod` or a controller instance).
     * @param requestedPath - The route being requested (e.g. `route.raw`), appended
     *   to the login redirect as `?<returnToParam>=` when the guard was created with `returnTo: true`.
     * @returns A redirect path if access is denied, or `null` to allow navigation.
     */
    async preNavigate(handler: object | undefined, requestedPath?: string): Promise<string | null> {
        const metadata = extractAuthMetadata(handler);

        if (!metadata.requiresAuth && metadata.requiredRoles.length === 0 && metadata.requiredScopes.length === 0) {
            return null;
        }

        if (!this.#authClient.isAuthenticated) {
            return this.#loginRedirectWithReturnTo(requestedPath);
        }

        const principal = this.#authClient.principal;
        if (metadata.requiredRoles.length > 0 && principal) {
            // Narrowed local so the `.every` callback closes over a non-null principal.
            const hasRequiredRoles = metadata.requiredRoles.every((role) => principal.hasRole(role));
            if (!hasRequiredRoles) {
                return this.#forbiddenRedirect;
            }
        }

        if (metadata.requiredScopes.length > 0 && principal) {
            const hasRequiredScopes = metadata.requiredScopes.every((scope) => principal.hasScope(scope));
            if (!hasRequiredScopes) {
                return this.#forbiddenRedirect;
            }
        }

        return null;
    }

    /**
     * Updates the redirect paths.
     *
     * @param loginRedirect - The new login redirect path.
     * @param forbiddenRedirect - The new forbidden redirect path.
     */
    setRedirects(loginRedirect: string, forbiddenRedirect: string): void {
        this.#loginRedirect = loginRedirect;
        this.#forbiddenRedirect = forbiddenRedirect;
    }

    /**
     * The login redirect, carrying the requested route when the guard is
     * configured with `returnTo: true` and the caller supplied one.
     */
    #loginRedirectWithReturnTo(requestedPath: string | undefined): string {
        if (!this.#returnTo || requestedPath === undefined || requestedPath.length === 0) {
            return this.#loginRedirect;
        }
        const separator = this.#loginRedirect.includes('?') ? '&' : '?';
        return `${this.#loginRedirect}${separator}${this.#returnToParam}=${encodeURIComponent(requestedPath)}`;
    }
}
