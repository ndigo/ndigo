/**
 * Argument resolver that reads cookies.
 */
import { AbstractCookieValueArgumentResolver } from '@ndigo/dispatcher';
import { Route } from '@ndigo/router';
import { getNodeRequest } from './node-request';

/**
 * Node.js cookie argument resolver.
 *
 * Binds `cookieValue()` (no name → the whole `request.cookies` jar) and
 * named cookie values through the shared
 * `AbstractCookieValueArgumentResolver` base.
 *
 * @example
 * ```ts
 * import { NODE_REQUEST_ATTRIBUTE, NodeCookieValueMethodArgumentResolver } from '@ndigo/platform-node';
 * import { MethodParameter, MethodParameterType } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const resolver = new NodeCookieValueMethodArgumentResolver();
 * const route = new PathRoute('/account');
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = {
 *     headers: {}, body: {}, session: {}, cookies: { theme: 'dark' },
 * };
 * const parameter = new MethodParameter(MethodParameterType.COOKIE, 'theme');
 *
 * console.log(resolver.resolveArgument(parameter, route, undefined)); // 'dark'
 * ```
 */
export class NodeCookieValueMethodArgumentResolver extends AbstractCookieValueArgumentResolver {
    get [Symbol.toStringTag](): string {
        return 'NodeCookieValueMethodArgumentResolver';
    }

    /**
     * Reads the parsed cookies off the Node request attached to the route.
     *
     * @param route - The current route.
     * @returns The cookie jar, or `undefined`.
     */
    protected getCookieJar(route: Route): Record<string, unknown> | undefined {
        return getNodeRequest(route)?.cookies;
    }
}
