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
    // The handles unwrap the instance and walk the hierarchy; a handler with
    // no recorded metadata reads as absent.
    const methodName: string | null =
        typeof (handler as { method?: unknown } | undefined)?.method === 'string'
            ? ((handler as { method?: unknown } | undefined)?.method as string)
            : null;

    const classRequiresAuth = authenticatedSpec.has(handler);
    const methodRequiresAuth = methodName !== null && authenticatedSpec.has(handler, methodName);
    const classRoles = authorizedRoles.of(handler) ?? [];
    const methodRoles = methodName !== null ? (authorizedRoles.of(handler, methodName) ?? []) : [];
    const classScopes = authorizedScopesSpec.of(handler) ?? [];
    const methodScopes = methodName !== null ? (authorizedScopesSpec.of(handler, methodName) ?? []) : [];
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

    /**
     * Creates the guard with the given redirects.
     *
     * @param authClient - The client-side authentication manager.
     * @param loginRedirect - The route to redirect to if unauthenticated.
     * @param forbiddenRedirect - The route to redirect to if unauthorized.
     */
    constructor(authClient: AuthClient, loginRedirect: string = '/login', forbiddenRedirect: string = '/forbidden') {
        this.#authClient = authClient;
        this.#loginRedirect = loginRedirect;
        this.#forbiddenRedirect = forbiddenRedirect;
    }

    /**
     * Checks authentication and authorization requirements before navigation.
     *
     * @param handler - The route handler object.
     * @returns A redirect path if access is denied, or `null` to allow navigation.
     */
    async preNavigate(handler: object | undefined): Promise<string | null> {
        const metadata = extractAuthMetadata(handler);

        if (!metadata.requiresAuth && metadata.requiredRoles.length === 0 && metadata.requiredScopes.length === 0) {
            return null;
        }

        if (!this.#authClient.isAuthenticated) {
            return this.#loginRedirect;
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
}
