/**
 * HTTP interceptor that injects bearer tokens from the auth session.
 */
import { HTTP, RequestAwareHTTPInterceptor } from '@ndigo/http';
import { AuthSession } from '@ndigo/auth-core';

/**
 * HTTP interceptor that injects an `Authorization: Bearer <token>` header
 * into outgoing requests when a valid session is available.
 *
 * Integrates with `@ndigo/http`'s request pipeline. Attach it to any `HTTP`
 * client to automatically authenticate API calls.
 *
 * @example
 * ```ts
 * import { AuthHeaderInterceptor } from '@ndigo/auth-client';
 * import { DefaultAuthSession, DefaultPrincipal } from '@ndigo/auth-core';
 * import { HTTP } from '@ndigo/http';
 *
 * const session = new DefaultAuthSession();
 * session.setPrincipal(new DefaultPrincipal('usr_42', 'Ada Lovelace'), 'tok_abc123');
 *
 * const interceptor = new AuthHeaderInterceptor(session);
 * const request = await interceptor.preRequest(new Request('https://api.example.com/me'), new HTTP());
 *
 * console.log(request instanceof Request ? request.headers.get('Authorization') : null); // 'Bearer tok_abc123'
 * ```
 */
export class AuthHeaderInterceptor implements RequestAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthHeaderInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthHeaderInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthHeaderInterceptor';
    }

    readonly #session: AuthSession;

    /**
     * Creates the interceptor over an auth session.
     *
     * @param session - The session providing the current auth token.
     */
    constructor(session: AuthSession) {
        this.#session = session;
    }

    /**
     * Injects the `Authorization` header before the request is sent.
     *
     * @param request - The outgoing request.
     * @param _http - The HTTP client executing the request.
     * @returns A cloned request with the header set, or void when no token is available.
     */
    async preRequest(request: Request, _http: HTTP): Promise<Request | void> {
        if (!this.#session.isAuthenticated || !this.#session.token) {
            return;
        }

        const headers = new Headers(request.headers);
        headers.set('Authorization', `Bearer ${this.#session.token}`);

        return new Request(request, { headers });
    }
}
