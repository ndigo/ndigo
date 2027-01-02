/**
 * Public API of `@ndigo/auth-core` — principals, sessions, and adapters.
 *
 * Provides `Principal`, `AuthSession`, password encoders, and adapter
 * contracts for authentication flows.
 *
 * The Node-only scrypt password encoder lives behind the `@ndigo/auth-core/scrypt`
 * subpath, so this barrel (and packages re-exporting it, like
 * `@ndigo/auth-client`) stays browser-bundlable without a `node:crypto` shim.
 *
 * @example
 * ```ts
 * import { DefaultAuthSession, DefaultPrincipal } from '@ndigo/auth-core';
 *
 * const session = new DefaultAuthSession();
 * const principal = new DefaultPrincipal('usr_42', 'Ada Lovelace', ['admin']);
 *
 * session.setPrincipal(principal, 'tok_abc123');
 *
 * console.log(session.isAuthenticated); // true
 * console.log(session.principal?.name); // 'Ada Lovelace'
 * console.log(session.principal?.hasRole('admin')); // true
 * ```
 */
export * from './principal';
export * from './state';
export * from './session';
export * from './oidc-store';
export * from './adapter';
export * from './registry';
export * from './password-encoder';
export * from './delegating-password-encoder';
export * from './user-store';
export * from './session-store';
export * from './jwt-claims';
export * from './trusted-url';
export {
    authenticated,
    authorized,
    authorizedScopes,
    authenticatedSpec,
    authorizedRoles,
    authorizedScopesSpec,
    AUTH_REQUIRED_KEY,
    AUTH_ROLES_KEY,
    AUTH_SCOPES_KEY,
} from './decorators';
