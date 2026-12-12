/**
 * Applies configured request headers.
 */
import { HTTP, RequestAwareHTTPInterceptor } from '../http';
import * as HTTPHeaders from '../http-headers';

/**
 * Configuration options for the HeaderHTTPInterceptor.
 *
 * @example
 * ```ts
 * const value = {} as HeaderHTTPInterceptorConfig;
 * ```
 */
export interface HeaderHTTPInterceptorConfig {
    /**
     * The CSRF token to include in the X-CSRF-Token header.
     */
    csrfToken?: string;
    /**
     * The channel ID to include in the X-Channel-ID header.
     */
    channelId?: string;
    /**
     * Whether to generate a unique request ID for each request.
     * @defaultValue false
     */
    generateRequestId?: boolean;
}

/**
 * HTTP interceptor that adds standard headers to outgoing requests.
 *
 * This interceptor implements the RequestAwareHTTPInterceptor interface and
 * adds CSRF tokens, channel IDs, and request IDs to the request headers.
 *

 *
 * @example
 * ```ts
 * import { HeaderHTTPInterceptor, HTTP } from '@ndigo/http';
 *
 * const interceptor = new HeaderHTTPInterceptor({ csrfToken: 'tok-123', channelId: 'web' });
 * const request = await interceptor.preRequest(new Request('https://api.example.com/users'), new HTTP());
 *
 * console.log(request.headers.get('X-CSRF-Token')); // 'tok-123'
 * console.log(request.headers.get('X-Channel-ID')); // 'web'
 * ```
 */
export class HeaderHTTPInterceptor implements RequestAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "HeaderHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object HeaderHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'HeaderHTTPInterceptor';
    }

    #config: HeaderHTTPInterceptorConfig;

    /**
     * Creates a new header interceptor.
     *
     * @param config - Header interceptor configuration.
     */
    constructor(config: HeaderHTTPInterceptorConfig = {}) {
        this.#config = config;
    }

    /**
     * Adds configured headers to the request before it is sent.
     *
     * @param request - The request to modify.
     * @param http - The HTTP client executing the request.
     * @returns A new Request object with the updated headers.
     */
    async preRequest(request: Request, http: HTTP): Promise<Request> {
        const { csrfToken, channelId, generateRequestId } = this.#config;
        // Nothing to add: skip the Headers + Request clones entirely.
        if (!csrfToken && !channelId && !generateRequestId) {
            return request;
        }

        const headers = new Headers(request.headers);

        if (csrfToken) {
            HTTPHeaders.X_CSRF_TOKEN.set(headers, csrfToken);
        }

        if (channelId) {
            HTTPHeaders.X_CHANNEL_ID.set(headers, channelId);
        }

        if (generateRequestId) {
            HTTPHeaders.X_REQUEST_ID.set(headers, crypto.randomUUID());
        }

        return new Request(request, {
            headers,
        });
    }
}
