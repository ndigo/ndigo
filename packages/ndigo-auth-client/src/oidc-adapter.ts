/**
 * OIDC authorization-code adapter with PKCE, refresh, and validation.
 */
import { type AuthAdapter, type AuthResult, type Principal } from '@ndigo/auth-core';
import { FrameworkError } from '@ndigo/core';
import { OIDCError, type AuthorizationRequest, type OIDCAdapterInit, type OIDCResult } from './oidc-types.js';
import { assertTrustedUrl, principalFromPayload } from './_oidc-helpers.js';
import { OIDCVerifier } from './_oidc-verifier.js';
import { OIDCTokenFlow } from './_oidc-token-flow.js';

// Re-export moved contracts/stores so existing imports (`from '../src/oidc-adapter'`)
// and the package barrel keep resolving.
export * from './oidc-types.js';
export * from './oidc-stores.js';

/**
 * An {@link AuthAdapter} implementation for OpenID Connect (OIDC).
 *
 * This adapter implements the OIDC authorization code flow with PKCE,
 * plus the refresh-token grant:
 * - Resolving endpoints from validated discovery metadata (optional)
 * - Redirecting to the identity provider with `state`, PKCE, and `nonce`
 * - Exchanging the authorization code for tokens (capturing any
 *   `refresh_token` and binding it to the verified subject)
 * - Exchanging a captured refresh token for a new token set
 *   (`grant_type=refresh_token`) with the same verification discipline
 * - Verifying ID-token signature, issuer, audience, expiration, and nonce
 *   before constructing a principal
 *
 * @remarks Verification is mandatory: construct with `jwksUrl`, `discovery`,
 * or `tokenValidator`. There is no claim-only mode.
 *
 * Pending authorization requests live in a {@link PendingAuthorizationStore}
 * and refresh-token bindings in a {@link RefreshTokenStore}. The defaults
 * are in-memory and scoped to this adapter instance, so a flow that spans a
 * redirect or a refresh that arrives on another instance MUST reuse that
 * instance or inject a shared store — see
 * {@link OIDCAdapterInit.pendingStore} and
 * {@link OIDCAdapterInit.refreshStore}.
 *
 * @example
 * ```ts
 * import { OIDCAdapter } from '@ndigo/auth-client';
 *
 * const adapter = new OIDCAdapter({
 *     issuer: 'https://auth.example.com',
 *     clientId: 'ndigo-demo',
 *     redirectUri: 'https://app.example.com/callback',
 *     jwksUrl: 'https://auth.example.com/jwks',
 * });
 *
 * const request = await adapter.createAuthorizationRequest();
 *
 * console.log(request.url.startsWith('https://auth.example.com/authorize?')); // true
 * console.log(request.url.includes('code_challenge_method=S256')); // true
 * ```
 */
export class OIDCAdapter implements AuthAdapter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "OIDCAdapter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object OIDCAdapter]"
     */
    get [Symbol.toStringTag](): string {
        return 'OIDCAdapter';
    }

    /** Adapter identifier (`'oidc'`). */
    readonly id = 'oidc';
    readonly #config: OIDCAdapterInit;
    readonly #verifier: OIDCVerifier;
    readonly #tokens: OIDCTokenFlow;

    /**
     * Creates an OIDC adapter.
     *
     * @param init - Issuer, client, redirect, verification source, and
     *   store seams.
     * @throws When no signature-verification source is configured.
     */
    constructor(init: OIDCAdapterInit) {
        if (!init.jwksUrl && !init.discovery && !init.tokenValidator) {
            throw new OIDCError(
                'configuration',
                'OIDCAdapter requires a trusted verification source: provide jwksUrl, discovery: true, or tokenValidator. ' +
                    'Accepting tokens without signature verification is not supported.'
            );
        }
        this.#config = init;
        this.#verifier = new OIDCVerifier(init);
        this.#tokens = new OIDCTokenFlow(init, this.#verifier);
    }

    /**
     * Resolves the CSP `connect-src` origins needed for this adapter's browser
     * fetches: the issuer origin (discovery), a configured `jwksUrl` origin,
     * and the origin of every endpoint advertised by the discovery document
     * (`authorization_endpoint`, `token_endpoint`, `jwks_uri`,
     * `end_session_endpoint`) — including endpoints on other origins. The
     * result is deduplicated and sorted.
     *
     * Pass the result to `SecurityHeadersRouteHandlerInterceptor`'s
     * `connectSrc` option once at boot; the default CSP `connect-src 'self'`
     * blocks cross-origin OIDC discovery, JWKS, and token fetches.
     *
     * @returns The unique provider origins to add to CSP `connect-src`.
     * @throws `OIDCError` when a URL is invalid/untrusted or discovery fails.
     */
    async getCspConnectSources(): Promise<readonly string[]> {
        const origins = new Set<string>();
        const addOrigin = (value: string, label: string): void => {
            let url: URL;
            try {
                url = new URL(value);
            } catch (error) {
                throw new OIDCError('configuration', `${label} must be an absolute URL: ${value}`, { cause: error });
            }
            assertTrustedUrl(url, label);
            origins.add(url.origin);
        };
        addOrigin(this.#config.issuer, 'issuer');
        if (this.#config.jwksUrl !== undefined) {
            addOrigin(this.#config.jwksUrl, 'configured jwksUrl');
        }
        if (this.#config.discovery) {
            const doc = await this.#verifier.ensureDiscovery();
            addOrigin(doc.authorizationEndpoint, 'discovery authorization_endpoint');
            addOrigin(doc.tokenEndpoint, 'discovery token_endpoint');
            if (doc.jwksUri !== null) {
                addOrigin(doc.jwksUri, 'discovery jwks_uri');
            }
            if (doc.endSessionEndpoint !== null) {
                addOrigin(doc.endSessionEndpoint, 'discovery end_session_endpoint');
            }
        }
        return [...origins].sort();
    }

    /**
     * Creates an authorization request URL with `state`, PKCE, and `nonce`.
     *
     * @returns The authorization URL and the generated values.
     */
    createAuthorizationRequest(): Promise<AuthorizationRequest> {
        return this.#tokens.createAuthorizationRequest();
    }

    /**
     * Exchanges an authorization code (matching a pending `state`) for
     * verified tokens.
     *
     * @param code - The authorization code.
     * @param state - The state returned alongside the code.
     * @returns The verified principal, tokens, and expiry.
     */
    exchangeCodeForTokens(code: string, state: string): Promise<OIDCResult> {
        return this.#tokens.exchangeCodeForTokens(code, state);
    }

    /**
     * Validates an OIDC ID token and extracts the principal.
     *
     * Verification is mandatory: signature (JWKS or configured validator),
     * issuer, audience, and expiration must all pass. Returns `null` on any
     * failure.
     *
     * @param token - The ID token to validate.
     * @returns The verified principal, or `null` on validation failure.
     */
    async validate(token: string): Promise<Principal | null> {
        try {
            const payload = await this.#verifier.verifyIdToken(token, null);
            return principalFromPayload(payload);
        } catch (error) {
            if (!(error instanceof OIDCError)) {
                throw new OIDCError('invalid_token', 'ID token validation failed unexpectedly', { cause: error });
            }
            if (error.code === 'configuration') throw error;
            return null;
        }
    }

    /**
     * Rejects direct credential authentication; OIDC uses the authorization
     * code flow instead.
     *
     * @param _credentials - Ignored; direct credentials are unsupported.
     * @returns Never — this method always throws.
     * @throws Always, directing callers to the authorization-code flow.
     */
    async authenticate(_credentials: unknown): Promise<AuthResult> {
        // OIDC uses the authorization code flow, not direct credential authentication.
        throw new FrameworkError(
            'OIDCAdapter does not support direct credential authentication — use createAuthorizationRequest() and exchangeCodeForTokens()'
        );
    }

    /**
     * Builds the provider's end-session URL from discovery metadata.
     * Returns `null` when discovery is disabled or no end-session endpoint
     * is advertised.
     *
     * @param idTokenHint - Optional ID token hint for the provider.
     * @param postLogoutRedirectUri - Optional URL to return to after logout.
     * @returns The end-session URL, or `null` when unavailable.
     */
    async getEndSessionUrl(idTokenHint?: string, postLogoutRedirectUri?: string): Promise<string | null> {
        let doc;
        try {
            doc = await this.#verifier.ensureDiscovery();
        } catch (error) {
            if (error instanceof OIDCError && error.code === 'configuration') {
                return null;
            }
            throw error;
        }
        if (!doc.endSessionEndpoint) return null;
        const url = new URL(doc.endSessionEndpoint);
        if (idTokenHint !== undefined) url.searchParams.set('id_token_hint', idTokenHint);
        if (postLogoutRedirectUri !== undefined)
            url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
        return url.toString();
    }

    /**
     * Exchanges a captured refresh token for a new token set.
     *
     * @param token - The refresh token captured from the exchange.
     * @returns The refreshed principal, tokens, and expiry.
     */
    refresh(token: string): Promise<OIDCResult> {
        return this.#tokens.refresh(token);
    }

    /**
     * No-op logout: OIDC logout requires a redirect to the provider's
     * end-session endpoint (see {@link OIDCAdapter.getEndSessionUrl}).
     *
     * @param _token - Ignored; the provider owns the browser session.
     * @returns A promise that resolves immediately.
     */
    async logout(_token: string): Promise<void> {
        // OIDC logout requires redirecting the user to the provider's
        // end_session_endpoint — see getEndSessionUrl().
    }
}

/**
 * Resolves the CSP `connect-src` origins for an OIDC adapter configuration,
 * including endpoints discovered from the provider's discovery document (which
 * may be hosted on origins other than the issuer). Equivalent to constructing
 * an {@link OIDCAdapter} and calling {@link OIDCAdapter.getCspConnectSources}.
 *
 * @param init - The OIDC adapter configuration.
 * @returns The unique provider origins to add to CSP `connect-src`.
 * @throws `OIDCError` when verification configuration, URLs, or discovery fail.
 *
 * @example
 * ```ts
 * import { resolveOidcConnectSources } from '@ndigo/auth-client';
 *
 * const sources = await resolveOidcConnectSources({
 *     issuer: 'https://accounts.example.com',
 *     clientId: 'your-client-id',
 *     redirectUri: 'https://app.example.com/callback',
 *     discovery: true,
 * });
 * console.log(sources); // ['https://accounts.example.com', …]
 * ```
 */
export async function resolveOidcConnectSources(init: OIDCAdapterInit): Promise<readonly string[]> {
    return new OIDCAdapter(init).getCspConnectSources();
}
