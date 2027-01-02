/**
 * Server-side authentication: adapters, session stores, and route guards.
 *
 * Provides credentials/JWT adapters, in-memory session/user stores, and
 * route guards for securing server endpoints.
 *
 * @example
 * ```ts
 * import { AuthServer, JWTAdapter } from '@ndigo/auth-server';
 *
 * const jwt = new JWTAdapter({
 *     issuer: 'https://auth.example.com',
 *     audience: 'api.example.com',
 *     algorithm: 'HS256',
 *     secret: 'ndigo-docs-demo-secret-at-least-32-bytes',
 * });
 * const server = new AuthServer().register(jwt);
 *
 * const { accessToken } = await jwt.issueTokens({ id: 'usr_42' });
 * console.log((await server.validate('jwt', accessToken))?.id); // 'usr_42'
 * ```
 */
export * from './server';
export * from './route-guard';
export * from './route-matrix-guard';
export * from './jwt-adapter';
export * from './in-memory-session-store';
export * from './in-memory-user-store';
export * from './credentials-auth-adapter';
export * from './oidc-session-bridge';
export {
    InMemoryPendingAuthorizationStore,
    InMemoryRefreshTokenStore,
    OIDCAdapter,
    OIDCError,
} from '@ndigo/auth-client';
export type {
    AuthorizationRequest,
    DiscoveryDocument,
    OIDCAdapterInit,
    OIDCErrorCode,
    OIDCResult,
    PendingAuthorization,
    PendingAuthorizationStore,
    RefreshTokenBinding,
    RefreshTokenStore,
    TokenResponse,
} from '@ndigo/auth-client';
export type { OIDCRefreshTokenVault } from '@ndigo/auth-core';
export * from './aware';
export * from './context-tokens';
export * from './auth-auto-configuration';
