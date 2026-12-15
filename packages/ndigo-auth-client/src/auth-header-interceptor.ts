/**
 * HTTP interceptor that injects bearer tokens from the auth session.
 */
import { HTTP, RequestAwareHTTPInterceptor } from '@ndigo/http';
import { AuthSession } from '@ndigo/auth-core';

/**
 * Configuration for {@link AuthHeaderHTTPInterceptor}.
 *
 * @example
 * ```ts
 * const value = {} as AuthHeaderHTTPInterceptorOptions;
 * ```
 */
export interface AuthHeaderHTTPInterceptorOptions {
    /**
     * Request-URL origins the session token may be attached to.
     * Default `null` — the token is attached to every request on the client,
     * which is safe when the client is dedicated to the application's own
     * API but leaks the session to any third-party URL the client also
     * serves. List origins (`'https://api.example.com'`) to restrict
     * injection to them; requests to any other origin go out without the
     * header.
     */
    origins?: readonly string[] | null;
}

/**
 * HTTP interceptor that injects an `Authorization: Bearer <token>` header
 * into outgoing requests when a valid session is available.
 *
 * Integrates with `@ndigo/http`'s request pipeline. Attach it to any `HTTP`
 * client to automatically authenticate API calls.
 *
 * @example
 * ```ts
 * import { AuthHeaderHTTPInterceptor } from '@ndigo/auth-client';
 * import { DefaultAuthSession, DefaultPrincipal } from '@ndigo/auth-core';
 * import { HTTP } from '@ndigo/http';
 *
 * const session = new DefaultAuthSession();
 * session.setPrincipal(new DefaultPrincipal('usr_42', 'Ada Lovelace'), 'tok_abc123');
 *
 * const interceptor = new AuthHeaderHTTPInterceptor(session);
 * const request = await interceptor.preRequest(new Request('https://api.example.com/me'), new HTTP());
 *
 * console.log(request instanceof Request ? request.headers.get('Authorization') : null); // 'Bearer tok_abc123'
 * ```
 */
export class AuthHeaderHTTPInterceptor implements RequestAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthHeaderHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthHeaderHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthHeaderHTTPInterceptor';
    }

    readonly #session: AuthSession;
    readonly #origins: ReadonlySet<string> | null;

    /**
     * Creates the interceptor over an auth session.
     *
     * @param session - The session providing the current auth token.
     * @param options - Injection scoping (`origins`); see
     *   {@link AuthHeaderHTTPInterceptorOptions}.
     */
    constructor(session: AuthSession, options: AuthHeaderHTTPInterceptorOptions = {}) {
        this.#session = session;
        // `origins: null` is the documented default ("attach everywhere"), so
        // it must behave like omitting the option, not like an empty allowlist.
        this.#origins = options.origins === undefined || options.origins === null ? null : new Set(options.origins);
    }

    /**
     * Injects the `Authorization` header before the request is sent.
     *
     * @param request - The outgoing request.
     * @param _http - The HTTP client executing the request.
     * @returns A cloned request with the header set, or void when no token is
     *   available or the destination is outside the configured origins.
     */
    async preRequest(request: Request, _http: HTTP): Promise<Request | void> {
        if (!this.#session.isAuthenticated || !this.#session.token) {
            return;
        }

        // When origins are configured, a session token is a
        // same-trust-domain credential: attaching it to an arbitrary
        // third-party URL hands the token to that server.
        if (this.#origins !== null && !this.#origins.has(new URL(request.url).origin)) {
            return;
        }

        const headers = new Headers(request.headers);
        headers.set('Authorization', `Bearer ${this.#session.token}`);

        return new Request(request, { headers });
    }
}
