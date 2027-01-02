/**
 * Client-side authentication manager.
 */
import { type Principal } from '@ndigo/auth-core';
import { type AuthenticationState, type AuthResult } from '@ndigo/auth-core';
import { type AuthAdapter } from '@ndigo/auth-core';
import { AuthRegistry } from '@ndigo/auth-core';
import { IllegalStateError } from '@ndigo/core';
import { getLogger } from '@ndigo/log';
import { toError } from '@ndigo/util';
import type { OIDCResult } from './oidc-types';

const logger = getLogger('ndigo-auth-client:client');

/**
 * The verified ID token carried by an OIDC result, when present — the token
 * `OIDCAdapter.validate` verifies (an OIDC access token may be opaque).
 */
function validationTokenOf(result: AuthResult): string | null {
    const idToken = (result as Partial<OIDCResult>).idToken;
    return typeof idToken === 'string' && idToken.length > 0 ? idToken : null;
}

/**
 * Receives a snapshot of the authentication state whenever it changes.
 */
export type AuthStateListener = (state: AuthenticationState) => void;

/**
 * Client-side authentication manager.
 *
 * Responsible for managing the authentication state, handling token storage,
 * and coordinating with authentication adapters for client-side flows
 * (e.g., redirects, callbacks, token storage).
 *
 * @example
 * ```ts
 * import { AuthClient } from '@ndigo/auth-client';
 * import { DefaultPrincipal } from '@ndigo/auth-core';
 *
 * const principal = new DefaultPrincipal('usr_42', 'Ada Lovelace', ['admin']);
 * const client = new AuthClient().register({
 *     id: 'demo',
 *     authenticate: async () => ({ principal, token: 'tok_abc123', expiresAt: null }),
 *     validate: async () => null,
 *     refresh: async () => ({ principal: null, token: null, expiresAt: null }),
 *     logout: async () => {},
 * });
 * await client.authenticate('demo', {});
 *
 * console.log(client.isAuthenticated); // true
 * console.log(client.principal?.hasRole('admin')); // true
 * ```
 */
export class AuthClient {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthClient".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthClient]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthClient';
    }

    /** Adapters registered on this client, shadowing the global registry. */
    readonly #adapters = new Map<string, AuthAdapter>();

    /** Listeners notified on every state change (registration order). */
    readonly #listeners = new Set<AuthStateListener>();

    /**
     * Subscribes to authentication-state changes (`authenticate`, `validate`,
     * `init`, `refresh`, `applyResult`, `logout`). The listener receives a
     * snapshot; a throwing listener is logged and does not break the auth
     * operation.
     *
     * @param listener - The state listener.
     * @returns An unsubscribe function.
     *
     * @example
     * ```ts
     * const stop = auth.onChange((state) => console.log(state.isAuthenticated));
     * await auth.authenticate('oidc', credentials);
     * stop();
     * ```
     */
    onChange(listener: AuthStateListener): () => void {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }

    /**
     * Registers an adapter scoped to this client instance.
     *
     * Instance-scoped registrations shadow the process-wide
     * {@link AuthRegistry} for the same id without mutating it.
     *
     * @param adapter - The adapter to register.
     * @returns This client.
     */
    register(adapter: AuthAdapter): this {
        this.#adapters.set(adapter.id, adapter);
        return this;
    }

    /** Resolves an adapter, preferring the instance-scoped registration. */
    #getAdapter(id: string): AuthAdapter | undefined {
        return this.#adapters.get(id) ?? AuthRegistry.getAdapter(id);
    }

    #state: AuthenticationState = {
        isAuthenticated: false,
        principal: null,
        token: null,
        expiresAt: null,
    };

    /** The most recent refresh token a refresh-capable adapter returned. */
    #refreshToken: string | null = null;

    /** The verified OIDC ID token used for validation, when the adapter supplied one. */
    #validationToken: string | null = null;

    /** In-flight refresh promise, so concurrent refresh() calls share one exchange. */
    #refreshPromise: Promise<AuthResult> | null = null;

    /** A snapshot of the current authentication state. */
    get state(): AuthenticationState {
        return { ...this.#state };
    }

    /** The authenticated principal, or `null`. */
    get principal(): Principal | null {
        return this.#state.principal;
    }

    /** Whether a principal is currently authenticated. */
    get isAuthenticated(): boolean {
        return this.#state.isAuthenticated;
    }

    /**
     * Authenticates the user using the specified adapter.
     *
     * @param adapterId - The ID of the adapter to use.
     * @param credentials - The credentials to authenticate with.
     * @returns The {@link AuthResult} containing the principal and token.
     */
    async authenticate(adapterId: string, credentials: unknown): Promise<AuthResult> {
        const adapter = this.#getAdapter(adapterId);
        if (!adapter) {
            throw new IllegalStateError(`Authentication adapter '${adapterId}' not found`);
        }

        const result = await adapter.authenticate(credentials);
        this.#updateState(result);
        return result;
    }

    /**
     * Validates the current token and updates the authentication state.
     *
     * When the applied adapter result carried a verified ID token (OIDC), that
     * ID token is validated instead of the possibly-opaque session/access
     * token.
     *
     * @param adapterId - The ID of the adapter to use for validation.
     * @returns The validated {@link Principal}, or null if validation fails.
     */
    async validate(adapterId: string): Promise<Principal | null> {
        const token = this.#validationToken ?? this.#state.token;
        if (!token) {
            return null;
        }

        const adapter = this.#getAdapter(adapterId);
        if (!adapter) {
            throw new IllegalStateError(`Authentication adapter '${adapterId}' not found`);
        }

        const principal = await adapter.validate(token);
        if (principal) {
            this.#state.principal = principal;
            this.#state.isAuthenticated = true;
            this.#notify();
        } else {
            this.#logout();
        }
        return principal;
    }

    /**
     * Refreshes the current session.
     *
     * Presents the most recent refresh token captured from a refresh-capable
     * adapter (`AuthResult.refreshToken`), falling back to the session token
     * when none was issued. A rotated refresh token from the result replaces
     * the stored one; results without one leave it current.
     *
     * @param adapterId - The ID of the adapter to use for refresh.
     * @returns The updated {@link AuthResult}.
     */
    async refresh(adapterId: string): Promise<AuthResult> {
        if (this.#refreshPromise !== null) {
            return this.#refreshPromise;
        }

        const token = this.#refreshToken ?? this.#state.token;
        if (!token) {
            throw new IllegalStateError('No token to refresh');
        }

        const adapter = this.#getAdapter(adapterId);
        if (!adapter) {
            throw new IllegalStateError(`Authentication adapter '${adapterId}' not found`);
        }

        this.#refreshPromise = (async () => {
            try {
                const result = await adapter.refresh(token);
                this.#updateState(result);
                return result;
            } finally {
                this.#refreshPromise = null;
            }
        })();

        return this.#refreshPromise;
    }

    /**
     * Logs out the user and clears the authentication state.
     *
     * @param adapterId - The ID of the adapter to use for logout.
     */
    async logout(adapterId: string): Promise<void> {
        if (this.#state.token) {
            const adapter = this.#getAdapter(adapterId);
            if (adapter) {
                await adapter.logout(this.#state.token);
            }
        }
        this.#logout();
    }

    /**
     * Adopts an already-verified adapter result (for example an
     * `OIDCAdapter.exchangeCodeForTokens` result). Sets the principal, token,
     * and expiry immediately, captures any `refreshToken` for the next
     * {@link refresh}, and notifies listeners. The result is not re-validated —
     * only pass results produced by a trusted adapter.
     *
     * @param result - The verified authentication result to adopt.
     *
     * @example
     * ```ts
     * const result = await adapter.exchangeCodeForTokens(code, state);
     * auth.applyResult(result);
     * ```
     */
    applyResult<T extends AuthResult>(result: T): void {
        this.#updateState(result);
    }

    /**
     * Initializes the authentication state from a stored token.
     *
     * For `OIDCAdapter`, pass the verified ID token (`OIDCResult.idToken`) —
     * `validate` verifies ID tokens, not opaque access tokens. A reload can
     * therefore call `init('oidc', result.idToken)` to re-verify the session;
     * after `exchangeCodeForTokens`, prefer {@link applyResult} to adopt the
     * result without a second validation.
     *
     * @param adapterId - The ID of the adapter to use for initial validation.
     * @param token - The token to initialize with.
     */
    async init(adapterId: string, token: string): Promise<void> {
        this.#validationToken = null;
        this.#state.token = token;
        await this.validate(adapterId);
    }

    #updateState(result: AuthResult): void {
        this.#state.isAuthenticated = result.principal !== null;
        this.#state.principal = result.principal;
        this.#state.token = result.token;
        this.#state.expiresAt = result.expiresAt;
        // OIDC results carry the verified ID token separately from the
        // (possibly opaque) access token; use it for validation.
        this.#validationToken = validationTokenOf(result);
        // Capture rotated refresh tokens; a null/absent one leaves the
        // previously captured token current (the provider still accepts it).
        if (typeof result.refreshToken === 'string' && result.refreshToken.length > 0) {
            this.#refreshToken = result.refreshToken;
        }
        this.#notify();
    }

    #logout(): void {
        this.#refreshToken = null;
        this.#validationToken = null;
        this.#state = {
            isAuthenticated: false,
            principal: null,
            token: null,
            expiresAt: null,
        };
        this.#notify();
    }

    /** Delivers a state snapshot to every listener; one failing listener never breaks the rest. */
    #notify(): void {
        const snapshot = this.state;
        // Snapshot: a listener that unsubscribes during notification must not
        // skip the listeners after it.
        for (const listener of Array.from(this.#listeners)) {
            try {
                listener(snapshot);
            } catch (error: unknown) {
                logger.error('auth state listener failed', toError(error));
            }
        }
    }
}
