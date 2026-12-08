/**
 * HTTP interceptor that sends fetch credentials.
 */
import { HTTP, RequestAwareHTTPInterceptor } from '@ndigo/http';

/**
 * Configuration for the {@link FetchCredentialsHTTPInterceptor}.
 *
 * This is a CLIENT-side fetch helper: it adjusts `credentials`/`mode` on the
 * outgoing request so the browser performs the cross-origin handshake. It is
 * NOT a server-side CORS boundary — the server must attach the allow headers
 * (see `@ndigo/platform-node` `CORSRouteHandlerInterceptor`).
 *
 * @example
 * ```ts
 * const value = {} as FetchCredentialsHTTPInterceptorConfig;
 * ```
 */
export interface FetchCredentialsHTTPInterceptorConfig {
    /**
     * Fetch credentials mode for cross-origin requests: `'include'` sends
     * cookies/authentication on cross-origin requests (requires the server's
     * `Access-Control-Allow-Credentials`), `'omit'` suppresses them.
     * @defaultValue `'omit'` — the interceptor default. Note that the native
     * `fetch` default is `'same-origin'`.
     */
    credentials?: RequestCredentials;
}

/**
 * HTTP interceptor that sets the fetch `credentials` mode for cross-origin
 * (CORS) requests. This is a browser-side helper ONLY — Fetch already
 * enforces CORS; the interceptor just controls whether credentials travel
 * with the request.
 *
 * @example
 * ```ts
 * import { FetchCredentialsHTTPInterceptor } from '@ndigo/platform-web';
 * import { HTTP } from '@ndigo/http';
 *
 * const interceptor = new FetchCredentialsHTTPInterceptor({ credentials: 'include' });
 * const request = new Request('https://api.example.com/data');
 * const outgoing = await interceptor.preRequest(request, HTTP.create());
 *
 * if (outgoing instanceof Request) console.log(outgoing.credentials); // 'include'
 * ```
 */
export class FetchCredentialsHTTPInterceptor implements RequestAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "FetchCredentialsHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object FetchCredentialsHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'FetchCredentialsHTTPInterceptor';
    }

    readonly #credentials: RequestCredentials;

    constructor(config: FetchCredentialsHTTPInterceptorConfig = {}) {
        this.#credentials = config.credentials ?? 'omit';
    }

    /**
     * Applies the configured credentials mode to the outgoing request.
     *
     * Clones the request so method, headers, body, signal, mode, redirect,
     * cache, integrity and keepalive are preserved, overriding only `credentials`.
     *
     * @param request - The outgoing request.
     * @param _http - The HTTP client executing the request (unused).
     * @returns A clone of the request carrying the credentials mode.
     */
    async preRequest(request: Request, _http: HTTP): Promise<Request | void> {
        return new Request(request, { credentials: this.#credentials });
    }
}
