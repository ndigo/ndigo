/**
 * Argument resolver that reads cookies.
 */
import { AbstractCookieValueArgumentResolver } from '@ndigo/dispatcher';
import { Route } from '@ndigo/router';
import { Cookies } from './cookies';

/**
 * Browser cookie argument resolver using `document.cookie` parsing.
 *
 * Binds `cookieValue()` (no name → the whole parsed jar) and named cookie
 * values through the shared `AbstractCookieValueArgumentResolver` base.
 *
 * @example
 * ```ts
 * import { BrowserCookieValueMethodArgumentResolver } from '@ndigo/platform-web';
 * import { MethodParameter, MethodParameterType } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * document.cookie = 'session=abc123';
 * const resolver = new BrowserCookieValueMethodArgumentResolver();
 * const parameter = new MethodParameter(MethodParameterType.COOKIE, 'session');
 *
 * console.log(resolver.resolveArgument(parameter, new PathRoute('/'), null)); // 'abc123'
 * ```
 */
export class BrowserCookieValueMethodArgumentResolver extends AbstractCookieValueArgumentResolver {
    get [Symbol.toStringTag](): string {
        return 'BrowserCookieValueMethodArgumentResolver';
    }

    /**
     * Parses the whole `document.cookie` jar; absent storage yields no jar.
     *
     * @param _route - The current route (unused).
     * @returns The cookie jar, or `undefined` when unavailable.
     */
    protected getCookieJar(_route: Route): Record<string, unknown> | undefined {
        const jar: unknown = Cookies.get('');
        return typeof jar === 'object' && jar !== null ? (jar as Record<string, unknown>) : undefined;
    }
}
