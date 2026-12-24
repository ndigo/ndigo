/**
 * Client-side authentication: OIDC adapter and auth header interceptor.
 *
 * @example
 * ```ts
 * import { InMemoryPendingAuthorizationStore, OIDCAdapter } from '@ndigo/auth-client';
 *
 * const pendingStore = new InMemoryPendingAuthorizationStore();
 * const adapter = new OIDCAdapter({
 *     issuer: 'https://auth.example.com',
 *     clientId: 'ndigo-demo',
 *     redirectUri: 'https://app.example.com/callback',
 *     jwksUrl: 'https://auth.example.com/jwks',
 *     pendingStore,
 * });
 *
 * const request = await adapter.createAuthorizationRequest();
 * const pending = await pendingStore.get(request.state);
 *
 * console.log(pending?.nonce === request.nonce); // true
 * ```
 */
export * from '@ndigo/auth-core';
export * from './client';
export * from './client-guard';
export * from './auth-guard-interceptor';
export * from './auth-header-interceptor';
export * from './oidc-adapter';
export * from './oidc-types';
export * from './oidc-stores';
