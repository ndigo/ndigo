/**
 * OIDC type contracts: error codes, configuration, request/response shapes,
 * and persistence seams. Split out of `oidc-adapter.ts` for single-responsibility.
 */
import { FrameworkError } from '@ndigo/core';
import type { AuthResult, PendingAuthorizationStore, RefreshTokenStore } from '@ndigo/auth-core';

/**
 * Error codes for OIDC failures. The message is safe to expose; the cause
 * (when attached) carries internal detail.
 *
 * @example
 * ```ts
 * type _Alias = OIDCErrorCode;
 * ```
 */
export type OIDCErrorCode =
    | 'configuration'
    | 'discovery'
    | 'network'
    | 'malformed_response'
    | 'malformed_token'
    | 'invalid_token'
    | 'invalid_state'
    | 'invalid_nonce';

/**
 * An OIDC-specific failure. Every authorization/token failure mode throws
 * this so callers can distinguish provider errors from programming errors.
 *
 * @example
 * ```ts
 * import { OIDCError } from '@ndigo/auth-client';
 *
 * const error = new OIDCError('invalid_token', 'ID token audience does not match the configured audience');
 *
 * console.log(error.name); // 'OIDCError'
 * console.log(error.code); // 'invalid_token'
 * console.log(error.message); // 'ID token audience does not match the configured audience'
 * ```
 */
export class OIDCError extends FrameworkError {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "OIDCError".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object OIDCError]"
     */
    get [Symbol.toStringTag](): string {
        return 'OIDCError';
    }

    /** The failure code. */
    readonly code: OIDCErrorCode;
    /**
     * The HTTP status behind a `network` failure, when one exists — lets
     * callers distinguish a provider rejection (e.g. a `400` on the refresh
     * grant) from a transport failure.
     */
    readonly httpStatus: number | undefined;
    /** The OAuth `error` code from a provider error response, when present. */
    readonly oauthError: string | undefined;

    constructor(
        code: OIDCErrorCode,
        message: string,
        init?: { cause?: unknown; httpStatus?: number; oauthError?: string }
    ) {
        super(message, init !== undefined ? { cause: init.cause } : undefined);
        this.name = 'OIDCError';
        this.code = code;
        this.httpStatus = init?.httpStatus;
        this.oauthError = init?.oauthError;
    }
}

/**
 * Configuration for the OIDC adapter.
 *
 * The adapter is **fail-closed**: at least one trusted token-verification
 * source is required at construction — `jwksUrl`, `discovery`, or an explicit
 * `tokenValidator`. Constructing without one throws.
 *
 * @example
 * ```ts
 * const value = {} as OIDCAdapterInit;
 * ```
 */
export interface OIDCAdapterInit {
    /** The issuer identifier (e.g., 'https://auth.example.com'). */
    issuer: string;
    /** The client ID registered with the identity provider. */
    clientId: string;
    /** The client secret (for confidential clients). */
    clientSecret?: string;
    /** The redirect URI for the authorization callback. */
    redirectUri: string;
    /** The scopes to request (e.g., ['openid', 'profile', 'email']). */
    scopes?: string[];
    /**
     * Optional `prompt` value for the authorization request (e.g. `'consent'`,
     * `'login'`). Several providers require `prompt=consent` before they will
     * grant `offline_access` — and therefore issue refresh tokens.
     */
    prompt?: string;
    /** The audience claim to validate. Defaults to `clientId` when omitted. */
    audience?: string;
    /**
     * The provider's JWKS endpoint (`jwks_uri` from the OIDC discovery
     * document, or the provider's advertised JWKS URL). Tokens are verified
     * against these public keys. Required unless `discovery` or
     * `tokenValidator` is set.
     */
    jwksUrl?: string;
    /**
     * Resolve the authorization, token, JWKS, and end-session endpoints from
     * the provider's discovery document at `{issuer}/.well-known/openid-configuration`.
     * The document's `issuer` must equal the configured `issuer` exactly.
     */
    discovery?: boolean;
    /**
     * Explicit custom token validation callback. It is responsible for
     * signature verification; the adapter still enforces issuer, audience,
     * expiration, and (during the code flow) nonce independently.
     */
    tokenValidator?: (token: string, payload: Record<string, unknown>) => Promise<boolean>;
    /** Allowed JWS algorithms. Defaults to an asymmetric-only allowlist. */
    allowedAlgorithms?: string[];
    /** Timeout for discovery/JWKS/token-endpoint fetches (default 10s). */
    fetchTimeoutMs?: number;
    /** Maximum accepted size of discovery/JWKS responses (default 1 MiB). */
    maxResponseBytes?: number;
    /** Pending authorization-request lifetime in ms (default 10 minutes). */
    authorizationTTLMs?: number;
    /**
     * Persistence seam for pending authorization requests (`state`, `nonce`,
     * PKCE verifier) between the redirect and the callback. Defaults to an
     * in-memory store scoped to this adapter instance: a callback handled by
     * another instance — a fresh page load, a restart, or another server
     * instance — fails with `invalid_state` unless a store over shared
     * storage is supplied (for example `sessionStorage` in a browser or
     * Redis server-side).
     */
    pendingStore?: PendingAuthorizationStore;
    /**
     * Persistence seam for refresh-token bindings (which principal each
     * captured refresh token belongs to, single-use rotation included).
     * Defaults to an in-memory store scoped to this adapter instance: a
     * refresh arriving on another instance — a second tab, a restart, or
     * another server — fails with `invalid_token` unless a store over shared
     * storage is supplied.
     */
    refreshStore?: RefreshTokenStore;
}

/**
 * A pending authorization-code request created by `OIDCAdapter.createAuthorizationRequest`.
 *
 * `state` is the callback correlation value; re-read it from the
 * authorization response. The nonce and PKCE verifier live in the adapter's
 * configured {@link OIDCAdapterInit.pendingStore} — see that option for
 * surviving the redirect across adapter instances.
 *
 * @example
 * ```ts
 * const value = {} as AuthorizationRequest;
 * ```
 */
export interface AuthorizationRequest {
    /** The full authorization-endpoint URL to redirect the user to. */
    url: string;
    /** The CSRF `state` value carried through the provider round-trip. */
    state: string;
    /** The OIDC `nonce` bound into the resulting ID token. */
    nonce: string;
    /** The PKCE verifier; keep server-side or in session storage only. */
    codeVerifier: string;
    /** Epoch ms after which this request is no longer redeemable. */
    expiresAt: number;
}

/** Validated subset of an OIDC discovery document. */
export interface DiscoveryDocument {
    /** The issuer identifier. */
    issuer: string;
    /** The authorization endpoint URL. */
    authorizationEndpoint: string;
    /** The token endpoint URL. */
    tokenEndpoint: string;
    /** The JWKS URI, or null when not advertised. */
    jwksUri: string | null;
    /** The end-session endpoint URL, or null when not advertised. */
    endSessionEndpoint: string | null;
}

/** Validated token-endpoint response. */
export interface TokenResponse {
    /** The ID token. */
    idToken: string;
    /** The access token, or null when none was issued. */
    accessToken: string | null;
    /** The token lifetime in seconds, or null when not provided. */
    expiresIn: number | null;
    /** The refresh token, or null when none was issued. */
    refreshToken: string | null;
}

/**
 * The result of a token-endpoint exchange: the `AuthResult` contract plus
 * the verified ID token and the provider's refresh token. `refreshToken` is
 * `null` when the provider issued none for this result (a previously captured
 * token then stays current).
 *
 * `token` is the access token when the provider issued one (it may be opaque),
 * falling back to the ID token; use `idToken` when re-verifying the session
 * through `OIDCAdapter.validate` or `AuthClient.init` after a reload.
 *
 * @example
 * ```ts
 * const value = {} as OIDCResult;
 * ```
 */
export interface OIDCResult extends AuthResult {
    /** The verified OpenID Connect ID token (`id_token`) for this exchange. */
    idToken: string;
    /** The provider's refresh token (`refresh_token`), or null when none was issued. */
    refreshToken: string | null;
}

// Re-export AuthAdapter/Principal/AuthResult types for convenience of consumers
// that import everything from this module's surface via the barrel.
export type { AuthAdapter } from '@ndigo/auth-core';
export type { Principal } from '@ndigo/auth-core';
export type { AuthResult } from '@ndigo/auth-core';
export type {
    PendingAuthorization,
    PendingAuthorizationStore,
    RefreshTokenBinding,
    RefreshTokenStore,
} from '@ndigo/auth-core';
