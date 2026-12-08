/**
 * Sends and honors `If-Modified-Since`.
 */
import { HTTPInit, InitializationAwareHTTPInterceptor, ResponseAwareHTTPInterceptor } from '../http';
import { ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED } from '../http-headers';

/**
 * Request settings for {@link IfModifiedHTTPInterceptor}.
 *
 * @example
 * ```ts
 * type _Alias = IfModifiedInit;
 * ```
 */
export type IfModifiedInit = HTTPInit & { ifModified?: boolean };

/**
 * Adds conditional request headers and caches validators from prior responses.
 *
 * @example
 * ```ts
 * import { IfModifiedHTTPInterceptor } from '@ndigo/http';
 *
 * const interceptor = new IfModifiedHTTPInterceptor();
 * const response = new Response(null, { headers: { ETag: '"v1"' } });
 * Object.defineProperty(response, 'url', { value: 'https://api.example.com/users' });
 * await interceptor.postResponse(response, { ifModified: true });
 *
 * const settings = { ifModified: true, headers: new Headers() };
 * interceptor.preInit(new URL('https://api.example.com/users'), settings);
 * console.log(settings.headers.get('If-None-Match')); // '"v1"'
 * ```
 */
export class IfModifiedHTTPInterceptor
    implements InitializationAwareHTTPInterceptor<IfModifiedInit>, ResponseAwareHTTPInterceptor<IfModifiedInit>
{
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "IfModifiedHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object IfModifiedHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'IfModifiedHTTPInterceptor';
    }

    #eTag: Map<string, string>;
    #lastModified: Map<string, string>;

    constructor() {
        this.#eTag = new Map<string, string>();
        this.#lastModified = new Map<string, string>();
    }

    /**
     * @param url - The requested URL.
     * @param settings - The HTTP request settings, including the `ifModified` setting.
     * @returns Whether or not the http request should continue execution.
     */
    preInit(url: URL, settings: IfModifiedInit): boolean {
        if (settings.ifModified) {
            const headers = new Headers(settings.headers ?? {}),
                fullURL = url.toString();
            if (this.#lastModified.has(fullURL)) {
                IF_MODIFIED_SINCE.set(headers, this.#lastModified.get(fullURL));
            }
            if (this.#eTag.has(fullURL)) {
                IF_NONE_MATCH.set(headers, this.#eTag.get(fullURL));
            }
            settings.headers = headers;
        }
        return true;
    }

    /**

     * @param response - The HTTP response.
     * @param settings - The HTTP request settings.
     * @returns Whether or not the request should continue.
     */
    async postResponse({ headers, url }: Response, settings: IfModifiedInit): Promise<void> {
        if (settings.ifModified) {
            const lastModified = LAST_MODIFIED.get(headers);
            if (lastModified !== null) {
                this.#lastModified.set(url, lastModified);
            }
            const eTag = ETAG.get(headers);
            if (eTag !== null) {
                this.#eTag.set(url, eTag);
            }
        }
    }
}
