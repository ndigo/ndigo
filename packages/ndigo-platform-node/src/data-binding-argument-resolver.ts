/**
 * Argument resolver that reads Node data sources.
 */
import { AbstractDataBindingArgumentResolver, type DataBindingSource } from '@ndigo/dispatcher';
import { Route } from '@ndigo/router';
import { getNodeRequest } from './node-request';

/**
 * The explicit Node bindable-source allow-list: `data-body:value` is
 * the `@ModelAttribute` equivalent (urlencoded/JSON body → DTO); the form
 * gap needs only `body` — whole-`query`/`header` binding is deferred until a
 * use case shows up. Kind validation in `SOURCES_BY_KIND` is the outer
 * guard; this set keeps a stray `data-*` source (e.g. `data-query` on a
 * node dispatch) from silently binding nothing.
 */
const NODE_BINDABLE_SOURCES: readonly DataBindingSource[] = ['body', 'cookie'];

/**
 * Node.js whole-source data-binding argument resolver.
 *
 * Reads a whole wire source (the parsed `request.body` — form-urlencoded or
 * JSON — or `request.cookies`) and binds it into one nested object via
 * `DataBinder`, optionally through a target constructor
 * (`dataBinderValue('body', ProfileForm)` → a real `ProfileForm` instance),
 * then through the shared conversion + Zod `convert` hook pipeline of the
 * `AbstractDataBindingArgumentResolver` base.
 *
 * @example
 * ```ts
 * import { NODE_REQUEST_ATTRIBUTE, NodeDataBindingMethodArgumentResolver } from '@ndigo/platform-node';
 * import { MethodParameter, MethodParameterType } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const resolver = new NodeDataBindingMethodArgumentResolver();
 * const route = new PathRoute('/profile');
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = {
 *     headers: {}, cookies: {}, session: {}, body: { name: 'Ada', 'address.city': 'Oslo' },
 * };
 * const parameter = new MethodParameter(MethodParameterType.data('body'), 'body');
 *
 * console.log(resolver.resolveArgument(parameter, route, undefined)); // { name: 'Ada', address: { city: 'Oslo' } }
 * ```
 */
export class NodeDataBindingMethodArgumentResolver extends AbstractDataBindingArgumentResolver {
    /** The Node data sources this resolver binds. */
    protected readonly bindableSources = NODE_BINDABLE_SOURCES;

    get [Symbol.toStringTag](): string {
        return 'NodeDataBindingMethodArgumentResolver';
    }

    /**
     * Retrieves the Node wire source identified by the source name.
     *
     * @param source - The data-source name.
     * @param route - The current route.
     * @returns The source's data, or `undefined`.
     */
    protected getSourceData(source: string, route: Route): Record<string, unknown> | undefined {
        const request = getNodeRequest(route);
        if (!request) {
            return undefined;
        }
        switch (source) {
            case 'body':
                return request.body;
            case 'cookie':
                return request.cookies;
            default:
                return undefined;
        }
    }
}
