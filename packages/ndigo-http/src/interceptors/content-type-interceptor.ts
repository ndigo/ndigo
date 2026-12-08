/**
 * Applies a content type to request bodies.
 */
import { MediaType } from '@ndigo/core';
import { HTTPInit, InitializationAwareHTTPInterceptor } from '../http';
import { CONTENT_TYPE } from '../http-headers';

/**
 * Request settings for {@link ContentTypeHTTPInterceptor}.
 *
 * @example
 * ```ts
 * type _Alias = ContentTypeInit;
 * ```
 */
export type ContentTypeInit = HTTPInit & { contentType?: string | MediaType };

/**
 * Adds a `Content-Type` header when request settings provide one.
 *
 * @example
 * ```ts
 * import { ContentTypeHTTPInterceptor } from '@ndigo/http';
 *
 * const interceptor = new ContentTypeHTTPInterceptor();
 * const settings = { contentType: 'application/json', headers: new Headers() };
 *
 * interceptor.preInit(new URL('https://api.example.com/users'), settings);
 * console.log(settings.headers.get('Content-Type')); // 'application/json'
 * ```
 */
export class ContentTypeHTTPInterceptor implements InitializationAwareHTTPInterceptor<ContentTypeInit> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ContentTypeHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ContentTypeHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'ContentTypeHTTPInterceptor';
    }

    /**
     * If the `contentType` setting exists, it inserts the value as an HTTP request header.
     * @param url - The requested URL.
     * @param settings - The HTTP request settings, including the `contentType` setting.
     * @returns Whether or not the http request should continue execution.
     */
    preInit(url: URL, settings: ContentTypeInit): boolean {
        if ('contentType' in settings) {
            const { contentType } = settings,
                headers = new Headers(settings.headers ?? {});
            CONTENT_TYPE.set(headers, typeof contentType === 'string' ? contentType : (contentType?.toString() ?? ''));
            settings.headers = headers;
        }
        return true;
    }
}
