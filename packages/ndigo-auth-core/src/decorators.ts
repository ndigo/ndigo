/**
 * `@authenticated` / `@authorized` metadata decorators.
 *
 * The decorators are thin wrappers over the annotation handles; the guards
 * and client-side readers (`@ndigo/auth-client`, `@ndigo/auth-server`) share
 * them, so a key rename or value shape change cannot split the two.
 */
import '@tsmetadata/polyfill';
import { annotationHandle, appendMetadata, assertDecoratorTarget, dualAnnotation } from '@ndigo/core';

/** Metadata key for `@authenticated` — class-level or per-method. */
export const AUTH_REQUIRED_KEY = 'auth:authenticated';
/** Metadata key for `@authorized` — an accumulated role array. */
export const AUTH_ROLES_KEY = 'auth:roles';
/** Metadata key for `@authorizedScopes` — an accumulated scope array. */
export const AUTH_SCOPES_KEY = 'auth:scopes';

/**
 * The auth handles. `authenticated` is a bare dual decorator; roles and
 * scopes accumulate (stacked declarations union), so their handles carry no
 * decorator factory and the decorators append through `appendMetadata`.
 */
export const authenticatedSpec = dualAnnotation<true>(AUTH_REQUIRED_KEY, { advised: false }),
    authorizedRoles = annotationHandle<string[]>(AUTH_ROLES_KEY, { advised: false }),
    authorizedScopesSpec = annotationHandle<string[]>(AUTH_SCOPES_KEY, { advised: false });

/**
 * Marks a class or method as requiring authentication.
 *
 * This is a passive metadata decorator. The actual enforcement is handled
 * by the `AuthRouteGuard` (server-side) or `ClientAuthGuard` (client-side).
 *
 * @param target - The decorated class or method.
 * @param context - The decorator context.
 * @returns Nothing; metadata is recorded on the context.
 *
 * @example
 * ```ts
 * authenticated();
 * ```
 */
export function authenticated(target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
    authenticatedSpec(true)(target, context);
}

/**
 * Marks a class or method as requiring a specific role.
 *
 * Matching is exact membership (`Principal.hasRole`), not a hierarchy:
 * `@authorized('observer')` denies a `commander` that does not literally hold
 * `observer`. Multiple `@authorized` decorators may be stacked — all declared
 * roles must be present on the principal for access to be granted (AND, never
 * OR). For "at least this rank", authenticate with `@authenticated` and check
 * `hasAnyRole(...)` in the handler, or grant every higher account the lower
 * roles.
 *
 * This is a passive metadata decorator.
 *
 * @param role - The role name that the principal must possess.
 * @returns The class/method decorator.
 *
 * @example
 * ```ts
 * class AdminController {
 *     @authorized('admin')
 *     deleteAll(): void {}
 * }
 * ```
 */
export function authorized(role: string) {
    return function (target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
        assertDecoratorTarget(context, ['class', 'method'], 'authorized');
        const key = context.kind === 'class' ? authorizedRoles.key : `${authorizedRoles.key}:${String(context.name)}`;
        appendMetadata(context.metadata, key, role);
    };
}

/**
 * Marks a class or method as requiring specific OAuth scopes.
 *
 * Multiple `@authorizedScopes` decorators may be stacked — every declared
 * scope must be present on the principal for access to be granted. A route
 * with scope requirements also requires authentication.
 *
 * This is a passive metadata decorator.
 *
 * @param scopes - The scopes the principal must possess.
 * @returns The class/method decorator.
 *
 * @example
 * ```ts
 * class OrderTools {
 *     @authorizedScopes('tools.read')
 *     listOrders(): void {}
 * }
 * ```
 */
export function authorizedScopes(...scopes: string[]) {
    return function (target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
        assertDecoratorTarget(context, ['class', 'method'], 'authorizedScopes');
        const key =
            context.kind === 'class' ? authorizedScopesSpec.key : `${authorizedScopesSpec.key}:${String(context.name)}`;
        for (const scope of scopes) {
            appendMetadata(context.metadata, key, scope);
        }
    };
}
