/**
 * Persistence seams for the OIDC authorization-code and refresh-token flows,
 * shared by the browser adapter and the server-side session bridge.
 */

/**
 * One pending authorization-code request: the values
 * `OIDCAdapter.createAuthorizationRequest` generates and
 * `OIDCAdapter.exchangeCodeForTokens` needs to redeem the code.
 *
 * `nonce` and `codeVerifier` are secrets — treat them like credentials when
 * persisting; whoever holds them can bind a forged authorization response to
 * this request.
 *
 * @example
 * ```ts
 * const value = {} as PendingAuthorization;
 * ```
 */
export interface PendingAuthorization {
    /** The CSRF `state` value, used as the store key. */
    state: string;
    /** The OIDC `nonce` the resulting ID token must carry. */
    nonce: string;
    /** The PKCE S256 code verifier sent with the token exchange. */
    codeVerifier: string;
    /** Epoch ms after which the request is no longer redeemable. */
    expiresAt: number;
}

/**
 * Persistence seam for pending authorization requests.
 *
 * The adapter defaults to an in-memory store **scoped to one adapter
 * instance**. That default cannot survive a redirect handled by another
 * instance — a fresh process, restart, or another server node — so those
 * deployments MUST inject a store backed by shared storage
 * (`LibSQLPendingAuthorizationStore` in `@ndigo/orm-drizzle`,
 * `RedisPendingAuthorizationStore` in `@ndigo/redis/oidc`, or a browser
 * `sessionStorage` implementation). With the default store, only the instance
 * that created the request can complete it.
 *
 * Redemption is single-use: the adapter deletes the entry after a successful
 * or expired lookup. Expiry is enforced by the adapter on every exchange;
 * implementations MAY additionally purge expired entries.
 *
 * @example
 * ```ts
 * const value = {} as PendingAuthorizationStore;
 * ```
 */
export interface PendingAuthorizationStore {
    /**
     * Backend identifier for observability/diagnostics
     * (e.g. `'in-memory'`, `'session-storage'`, `'redis'`, `'libsql'`).
     */
    readonly kind: string;
    /**
     * Returns the pending request for `state`, or `null` when unknown.
     *
     * @param state - The authorization-state value.
     * @returns The pending authorization request, or `null`.
     */
    get(state: string): Promise<PendingAuthorization | null>;
    /**
     * Stores `pending` under `state`, replacing any existing entry.
     *
     * @param state - The authorization-state value.
     * @param pending - The pending request to store.
     * @returns A promise that resolves once stored.
     */
    set(state: string, pending: PendingAuthorization): Promise<void>;
    /**
     * Removes the entry for `state`; unknown keys are a no-op.
     *
     * @param state - The authorization-state value.
     * @returns A promise that resolves once removed.
     */
    delete(state: string): Promise<void>;
}

/**
 * The subject binding recorded for a refresh token: which principal the
 * token was issued for. Set when the code exchange (or a rotation) captures
 * the token; consulted on every refresh so the new ID token cannot switch
 * subjects mid-session.
 *
 * @example
 * ```ts
 * const value = {} as RefreshTokenBinding;
 * ```
 */
export interface RefreshTokenBinding {
    /** The verified `sub` of the ID token the refresh token was issued with. */
    subject: string;
    /**
     * The `nonce` of the authorization request that produced the original ID
     * token. OIDC Core §12.2: a nonce returned from the refresh grant must
     * match the original request's nonce, so the flow records it here and
     * enforces the match on every refreshed ID token. Optional so
     * previously persisted bindings keep loading; a refresh without a stored
     * nonce skips the check (the legacy contract).
     */
    nonce?: string;
}

/**
 * Persistence seam for refresh-token bindings.
 *
 * The adapter defaults to an in-memory store **scoped to one adapter
 * instance** — both the binding and the single-use rotation bookkeeping live
 * there. Deployments where a refresh may arrive on another instance (a second
 * tab, a restart, or another server) MUST inject a store backed by shared
 * storage (`LibSQLRefreshTokenStore` in `@ndigo/orm-drizzle`,
 * `RedisRefreshTokenStore` in `@ndigo/redis/oidc`, or a browser
 * `sessionStorage` implementation); with the default, a refresh token
 * captured elsewhere is rejected (`invalid_token`).
 *
 * Only tokens this adapter captured from its own exchanges (or rotations)
 * are redeemable — an access or ID token is never a refresh credential
 * (the SE-7 mirror: as refresh tokens never authenticate, access tokens
 * never refresh).
 *
 * @example
 * ```ts
 * const value = {} as RefreshTokenStore;
 * ```
 */
export interface RefreshTokenStore {
    /**
     * Backend identifier for observability/diagnostics
     * (e.g. `'in-memory'`, `'redis'`, `'libsql'`).
     */
    readonly kind: string;
    /**
     * Returns the binding for `token`, or `null` when unknown or consumed.
     *
     * @param token - The refresh token (or its hashed key).
     * @returns The recorded binding, or `null`.
     */
    get(token: string): Promise<RefreshTokenBinding | null>;
    /**
     * Stores the binding for `token`, replacing any existing entry.
     *
     * @param token - The refresh token (or its hashed key).
     * @param binding - The subject binding to record.
     * @returns A promise that resolves once stored.
     */
    set(token: string, binding: RefreshTokenBinding): Promise<void>;
    /**
     * Removes the binding for `token` (rotation consumes the presented token).
     *
     * @param token - The refresh token (or its hashed key).
     * @returns A promise that resolves once removed.
     */
    delete(token: string): Promise<void>;
}

/**
 * Server-side vault keeping the provider's raw refresh token **off the
 * browser**: keyed by the opaque application session id issued at sign-in.
 *
 * `OIDCSessionBridge` stores a refresh token here when the provider issued one
 * and reads it back to refresh the federated tokens. The default is an
 * in-memory store; a multi-instance deployment injects a shared-store
 * implementation (`LibSQLOIDCRefreshTokenVault` in `@ndigo/orm-drizzle`,
 * `RedisOIDCRefreshTokenVault` in `@ndigo/redis/oidc`). Values are bearer
 * credentials — never log or return them to the client.
 *
 * @example
 * ```ts
 * const value = {} as OIDCRefreshTokenVault;
 * ```
 */
export interface OIDCRefreshTokenVault {
    /** Backend identifier for observability/diagnostics (e.g. `'in-memory'`, `'libsql'`, `'redis'`). */
    readonly kind: string;
    /**
     * Returns the provider refresh token held for `sessionToken`, or `null`.
     *
     * @param sessionToken - The opaque application session id.
     * @returns The provider refresh token, or `null`.
     */
    get(sessionToken: string): Promise<string | null>;
    /**
     * Stores (or replaces) the provider refresh token for `sessionToken`.
     *
     * @param sessionToken - The opaque application session id.
     * @param refreshToken - The provider refresh token.
     * @returns A promise that resolves once stored.
     */
    set(sessionToken: string, refreshToken: string): Promise<void>;
    /**
     * Removes the provider refresh token for `sessionToken` (logout/rotation).
     *
     * @param sessionToken - The opaque application session id.
     * @returns A promise that resolves once removed.
     */
    delete(sessionToken: string): Promise<void>;
}
