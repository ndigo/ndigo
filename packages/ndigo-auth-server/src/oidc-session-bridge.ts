/**
 * Server-side OIDC authorization-code + opaque-session bridge.
 *
 * Wraps the fail-closed {@link OIDCAdapter} for a confidential server client:
 * `createAuthorizationRequest()` starts the code + PKCE flow,
 * `completeSignIn(code, state)` exchanges the code, verifies the ID token,
 * issues an **opaque application session** in the injected `SessionStore`, and
 * keeps the provider's refresh token server-side in an
 * {@link OIDCRefreshTokenVault}. The browser only ever holds the opaque
 * session cookie — the HttpOnly cookie is set by the route using the platform's
 * `setSessionCookie`.
 */
import { OIDCAdapter, OIDCError, type AuthorizationRequest, type OIDCAdapterInit } from '@ndigo/auth-client';
import type {
    AuthAdapter,
    AuthResult,
    OIDCRefreshTokenVault,
    Principal,
    SessionStore,
    UserStore,
} from '@ndigo/auth-core';
import { FrameworkError } from '@ndigo/core';

const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_VAULT_ENTRIES = 256;

/**
 * Options for {@link InMemoryOIDCRefreshTokenVault}.
 *
 * @example
 * ```ts
 * const value = {} as InMemoryOIDCRefreshTokenVaultInit;
 * ```
 */
export interface InMemoryOIDCRefreshTokenVaultInit {
    /**
     * Maximum live entries held before the oldest is evicted (default 256).
     * Keep the bound aligned with the session store's live-session cap.
     */
    maxEntries?: number;
}

/**
 * Default in-memory {@link OIDCRefreshTokenVault}: a bounded map scoped to one
 * bridge instance. Single-process deployments and tests use it; a
 * multi-instance deployment injects a durable vault (`LibSQLOIDCRefreshTokenVault`
 * or `RedisOIDCRefreshTokenVault`).
 *
 * @example
 * ```ts
 * import { InMemoryOIDCRefreshTokenVault } from '@ndigo/auth-server';
 *
 * const vault = new InMemoryOIDCRefreshTokenVault({ maxEntries: 2 });
 * await vault.set('session-1', 'provider-refresh-token');
 *
 * console.log(await vault.get('session-1')); // 'provider-refresh-token'
 * await vault.delete('session-1');
 * console.log(await vault.get('session-1')); // null
 * ```
 */
export class InMemoryOIDCRefreshTokenVault implements OIDCRefreshTokenVault {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "InMemoryOIDCRefreshTokenVault".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InMemoryOIDCRefreshTokenVault]"
     */
    get [Symbol.toStringTag](): string {
        return 'InMemoryOIDCRefreshTokenVault';
    }

    /** Backend identifier (`'in-memory'`). */
    readonly kind = 'in-memory';

    readonly #entries = new Map<string, string>();
    readonly #maxEntries: number;

    /**
     * @param init - Optional bounded-capacity options.
     */
    constructor(init: InMemoryOIDCRefreshTokenVaultInit = {}) {
        const maxEntries = init.maxEntries ?? DEFAULT_MAX_VAULT_ENTRIES;
        if (!Number.isInteger(maxEntries) || maxEntries < 1) {
            throw new RangeError(
                `InMemoryOIDCRefreshTokenVault maxEntries must be a positive integer, got ${String(maxEntries)}`
            );
        }
        this.#maxEntries = maxEntries;
    }

    /**
     * Returns the provider refresh token held for `sessionToken`, or `null`.
     *
     * @param sessionToken - The opaque application session id.
     * @returns The provider refresh token, or `null`.
     */
    async get(sessionToken: string): Promise<string | null> {
        return this.#entries.get(sessionToken) ?? null;
    }

    /**
     * Stores the provider refresh token for `sessionToken`, evicting the
     * oldest entry at the configured cap.
     *
     * @param sessionToken - The opaque application session id.
     * @param refreshToken - The provider refresh token.
     */
    async set(sessionToken: string, refreshToken: string): Promise<void> {
        this.#entries.delete(sessionToken);
        while (this.#entries.size >= this.#maxEntries) {
            const oldest = this.#entries.keys().next().value;
            if (oldest === undefined) break;
            this.#entries.delete(oldest);
        }
        this.#entries.set(sessionToken, refreshToken);
    }

    /**
     * Removes the provider refresh token for `sessionToken`.
     *
     * @param sessionToken - The opaque application session id.
     */
    async delete(sessionToken: string): Promise<void> {
        this.#entries.delete(sessionToken);
    }
}

/**
 * Options for {@link OIDCSessionBridge}.
 *
 * @example
 * ```ts
 * const value = {} as OIDCSessionBridgeInit;
 * ```
 */
export interface OIDCSessionBridgeInit {
    /** The provider/client configuration and the pending/refresh persistence seams. */
    oidc: OIDCAdapterInit;
    /** Store for the opaque application sessions issued after a verified sign-in. */
    sessionStore: SessionStore;
    /**
     * Optional live account lookup: when supplied, the federated subject must
     * map to an existing, enabled account (fail closed); its `tokenVersion` is
     * snapshotted into the session.
     */
    userStore?: UserStore;
    /**
     * Optional principal mapping applied to the verified OIDC principal before
     * the session is issued (e.g. map provider roles to application roles).
     * Returning `null` rejects the sign-in.
     */
    resolvePrincipal?: (principal: Principal) => Promise<Principal | null> | Principal | null;
    /** Application session lifetime in milliseconds (default 30 minutes). */
    sessionTTLMs?: number;
    /** Server-side provider-refresh-token vault (default bounded in-memory). */
    refreshTokenVault?: OIDCRefreshTokenVault;
    /** Injectable epoch-ms clock (defaults to `Date.now`), for deterministic expiry tests. */
    clock?: () => number;
}

/**
 * The result of {@link OIDCSessionBridge.completeSignIn}: an opaque application
 * session (`token`, `expiresAt`) for the verified principal, plus whether a
 * provider refresh token was captured server-side (never returned to the
 * browser).
 *
 * @example
 * ```ts
 * const value = {} as OIDCSignInResult;
 * ```
 */
export interface OIDCSignInResult extends AuthResult {
    /** The verified (and optionally mapped) application principal. */
    principal: Principal;
    /** The opaque application session id — put it in the HttpOnly session cookie. */
    token: string;
    /** Absolute application-session expiry (epoch ms). */
    expiresAt: number;
    /** Whether the provider issued a refresh token, now held server-side. */
    refreshTokenCaptured: boolean;
}

/**
 * Server-side OIDC client and opaque-session bridge.
 *
 * Implements the {@link AuthAdapter} seam under the `'oidc'` id, so a
 * `AuthRouteGuard(authServer, sessionToken, 'oidc', { wwwAuthenticate: null })`
 * validates the HttpOnly session cookie issued at callback without any user
 * store requirement. For a confidential client the provider secret stays on
 * the server; browser sessions receive only the opaque session token.
 *
 * @example
 * ```ts
 * import { InMemorySessionStore, OIDCSessionBridge } from '@ndigo/auth-server';
 *
 * const bridge = new OIDCSessionBridge({
 *     oidc: {
 *         issuer: 'https://auth.example.com',
 *         clientId: 'my-client',
 *         redirectUri: 'https://app.example.com/auth/oidc/callback',
 *         jwksUrl: 'https://auth.example.com/jwks',
 *     },
 *     sessionStore: new InMemorySessionStore(),
 * });
 *
 * console.log(bridge.id); // 'oidc'
 * ```
 */
export class OIDCSessionBridge implements AuthAdapter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "OIDCSessionBridge".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object OIDCSessionBridge]"
     */
    get [Symbol.toStringTag](): string {
        return 'OIDCSessionBridge';
    }

    /** Adapter identifier (`'oidc'`). */
    readonly id = 'oidc';

    readonly #adapter: OIDCAdapter;
    readonly #sessionStore: SessionStore;
    readonly #userStore: UserStore | undefined;
    readonly #resolvePrincipal: ((principal: Principal) => Promise<Principal | null> | Principal | null) | undefined;
    readonly #refreshTokenVault: OIDCRefreshTokenVault;
    readonly #sessionTTLMs: number;
    readonly #clock: () => number;

    /**
     * Creates the bridge over the provider config and application stores.
     *
     * @param init - OIDC configuration, session store, account mapping, and vault.
     * @throws When an option is missing or invalid.
     */
    constructor(init: OIDCSessionBridgeInit) {
        if (init === null || typeof init !== 'object' || init.oidc === undefined || init.sessionStore === undefined) {
            throw new TypeError('OIDCSessionBridge: oidc configuration and sessionStore are required');
        }
        const sessionTTLMs = init.sessionTTLMs ?? DEFAULT_SESSION_TTL_MS;
        if (!Number.isSafeInteger(sessionTTLMs) || sessionTTLMs < 1) {
            throw new RangeError(
                `OIDCSessionBridge sessionTTLMs must be a positive integer, got ${String(sessionTTLMs)}`
            );
        }
        if (init.clock !== undefined && typeof init.clock !== 'function') {
            throw new TypeError('OIDCSessionBridge clock must be a function');
        }
        if (init.resolvePrincipal !== undefined && typeof init.resolvePrincipal !== 'function') {
            throw new TypeError('OIDCSessionBridge resolvePrincipal must be a function');
        }
        this.#adapter = new OIDCAdapter(init.oidc);
        this.#sessionStore = init.sessionStore;
        this.#userStore = init.userStore;
        this.#resolvePrincipal = init.resolvePrincipal;
        this.#refreshTokenVault = init.refreshTokenVault ?? new InMemoryOIDCRefreshTokenVault();
        this.#sessionTTLMs = sessionTTLMs;
        this.#clock = init.clock ?? Date.now;
    }

    /**
     * Creates the provider authorization URL with `state`, PKCE S256, and
     * `nonce`, storing the pending request in the configured pending store.
     *
     * @returns The authorization URL and generated request values.
     */
    createAuthorizationRequest(): Promise<AuthorizationRequest> {
        return this.#adapter.createAuthorizationRequest();
    }

    /**
     * Completes a sign-in: redeems the authorization code, verifies the ID
     * token, resolves the application principal, issues the opaque session,
     * and keeps the provider refresh token server-side.
     *
     * @param code - The authorization code returned by the provider.
     * @param state - The state minted by `createAuthorizationRequest`.
     * @returns The principal, opaque session token, expiry, and refresh capture flag.
     * @throws `OIDCError` on an invalid/replayed state, failed exchange, or
     *   account resolution failure.
     */
    async completeSignIn(code: string, state: string): Promise<OIDCSignInResult> {
        if (typeof code !== 'string' || code.length === 0 || typeof state !== 'string' || state.length === 0) {
            throw new OIDCError('invalid_state', 'OIDC sign-in requires both the authorization code and state');
        }
        const result = await this.#adapter.exchangeCodeForTokens(code, state);
        if (result.principal === null) {
            throw new OIDCError('invalid_token', 'The OIDC exchange returned no verified principal');
        }
        const resolved = await this.#resolve(result.principal);
        const issuedAt = this.#clock();
        const token = await this.#sessionStore.create(
            { principal: resolved.principal, tokenVersion: resolved.tokenVersion, issuedAt },
            this.#sessionTTLMs
        );
        if (result.refreshToken !== null) {
            try {
                await this.#refreshTokenVault.set(token, result.refreshToken);
            } catch (error) {
                await this.#sessionStore.delete(token);
                throw error;
            }
        }
        return {
            principal: resolved.principal,
            token,
            expiresAt: issuedAt + this.#sessionTTLMs,
            refreshTokenCaptured: result.refreshToken !== null,
        };
    }

    /**
     * Validates an opaque application session cookie for `AuthRouteGuard`: a
     * live session record whose principal still maps to an enabled account
     * when a `userStore` is configured.
     *
     * @param token - The opaque application session id.
     * @returns The session principal, or `null` when invalid/expired/revoked.
     */
    async validate(token: string): Promise<Principal | null> {
        const record = await this.#sessionStore.get(token);
        if (record === null) {
            return null;
        }
        if (this.#userStore !== undefined) {
            const account = await this.#userStore.findById(record.principal.id);
            if (account === null || account.disabled === true) {
                return null;
            }
        }
        return record.principal;
    }

    /**
     * Direct credential authentication is unsupported — OIDC uses the
     * authorization-code flow.
     *
     * @param _credentials - Ignored.
     * @returns Never — always throws.
     * @throws Always, directing callers to `createAuthorizationRequest` and `completeSignIn`.
     */
    async authenticate(_credentials: unknown): Promise<AuthResult> {
        throw new FrameworkError(
            'OIDCSessionBridge does not support direct credential authentication — use createAuthorizationRequest() and completeSignIn()'
        );
    }

    /**
     * Refreshes the federated tokens through the server-held provider refresh
     * token and rotates the opaque application session (the old session id
     * stops working; the route must set the returned token as the new cookie).
     *
     * @param token - The current opaque application session id.
     * @returns The refreshed principal and rotated application session.
     * @throws `OIDCError` when the session/provider token is unavailable or the provider rejects the refresh.
     */
    async refresh(token: string): Promise<AuthResult> {
        const record = await this.#sessionStore.get(token);
        if (record === null) {
            await this.#refreshTokenVault.delete(token);
            throw new OIDCError('invalid_token', 'No live application session to refresh');
        }
        if (this.#userStore !== undefined) {
            const account = await this.#userStore.findById(record.principal.id);
            if (account === null || account.disabled === true) {
                throw new OIDCError('invalid_token', 'The session account is disabled or missing');
            }
        }
        const refreshToken = await this.#refreshTokenVault.get(token);
        if (refreshToken === null) {
            throw new OIDCError('invalid_token', 'No server-held provider refresh token for this session');
        }
        const result = await this.#adapter.refresh(refreshToken);
        if (result.principal === null) {
            throw new OIDCError('invalid_token', 'The OIDC refresh returned no verified principal');
        }
        const resolved = await this.#resolve(result.principal);
        const nextProviderToken = result.refreshToken ?? refreshToken;
        let rotated: { id: string; expiresAt: number };
        try {
            rotated = await this.#sessionStore.rotate(token, {
                principal: resolved.principal,
                tokenVersion: resolved.tokenVersion,
                issuedAt: this.#clock(),
            });
        } catch (error) {
            // The provider may have rotated its token before the session
            // rotation failed; keep the live token associated with the session.
            if (result.refreshToken !== null) {
                await this.#refreshTokenVault.set(token, nextProviderToken);
            }
            throw error;
        }
        await this.#refreshTokenVault.set(rotated.id, nextProviderToken);
        await this.#refreshTokenVault.delete(token);
        return { principal: resolved.principal, token: rotated.id, expiresAt: rotated.expiresAt };
    }

    /**
     * Logs out: removes the server-held provider refresh token and deletes the
     * application session. Unknown tokens are a no-op.
     *
     * @param token - The opaque application session id.
     */
    async logout(token: string): Promise<void> {
        try {
            await this.#refreshTokenVault.delete(token);
        } finally {
            await this.#sessionStore.delete(token);
        }
    }

    /**
     * Provider end-session URL resolved from discovery, or `null` when
     * unavailable. Forward to redirect the browser after logout.
     *
     * @param idTokenHint - Optional ID token hint for the provider.
     * @param postLogoutRedirectUri - Optional URL to return to after logout.
     * @returns The provider end-session URL, or `null`.
     */
    getEndSessionUrl(idTokenHint?: string, postLogoutRedirectUri?: string): Promise<string | null> {
        return this.#adapter.getEndSessionUrl(idTokenHint, postLogoutRedirectUri);
    }

    /** Resolves the application principal and token version for a verified OIDC principal. */
    async #resolve(principal: Principal): Promise<{ principal: Principal; tokenVersion: number }> {
        let resolved = principal;
        if (this.#resolvePrincipal !== undefined) {
            const mapped = await this.#resolvePrincipal(principal);
            if (mapped === null) {
                throw new OIDCError(
                    'invalid_token',
                    'The federated principal is not mapped to an application principal'
                );
            }
            resolved = mapped;
        }
        let tokenVersion = 0;
        if (this.#userStore !== undefined) {
            const account = await this.#userStore.findById(resolved.id);
            if (account === null || account.disabled === true) {
                throw new OIDCError('invalid_token', 'No enabled application account for the federated principal');
            }
            tokenVersion = account.tokenVersion ?? 0;
        }
        return { principal: resolved, tokenVersion };
    }
}
