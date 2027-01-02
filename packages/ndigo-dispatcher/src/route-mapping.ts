/**
 * Route mapping contracts.
 */

import '@tsmetadata/polyfill';
import { FrameworkError, dualAnnotation, makeMethodDiscoverable } from '@ndigo/core';
import type { HTTPMethod } from '@ndigo/http';
import { isFunction, isString } from '@ndigo/util/types';

/**
 * A route path literal or a configuration-derived path resolver.
 *
 * A resolver is evaluated when the mapping is registered — at application
 * boot for handler mappings, `RouteRegistry`, `ndigo inspect`, and OpenAPI —
 * never per request. It must be synchronous, deterministic, and side-effect
 * free. The resolved path is what introspection reports, so a route mounted
 * from configuration appears at its effective path instead of a catch-all.
 *
 * @example
 * ```ts
 * import type { RoutePath } from '@ndigo/dispatcher';
 *
 * const callbackPath: RoutePath = () => new URL(process.env.OIDC_REDIRECT_URI ?? '').pathname;
 * ```
 */
export type RoutePath = string | (() => string);

/**
 * Basic value shared by route mapping metadata objects.
 */
type RouteMappingValue = {
    /** Route path or configuration-derived path resolver (see {@link RoutePath}). */
    value: RoutePath;
};

/**
 * Configuration shape for route mappings.
 *
 * `method` is optional — when absent the mapping matches any HTTP method.
 * It is normally set via `requestMapping` / `@getMapping` (see
 * `request-mapping.ts` / `http-method-mapping.ts`), not `routeMapping`
 * directly, but the shared metadata record carries it.
 *
 * @example
 * ```ts
 * const config: RouteMappingConfiguration = { value: '/orders', private: false };
 * ```
 */
export type RouteMappingConfiguration = RouteMappingValue & {
    /**
     * Explicit mapping name. Overrides the derived path-based name in
     * `RouteMappingInfo` / the mapping registry (`getHandlerMethodsForMappingName`)
     * and supplies the method key segment in `RouteRegistry`'s dotted route keys.
     * Give same-path conditioned variants distinct names — without one,
     * `RouteRegistry` derives the same key and the last registration wins.
     * A method-level name wins over a class-level name on the dispatcher side.
     */
    name?: string;
    /** HTTP method this mapping handles; absent = any method. */
    method?: HTTPMethod;
    /**
     * Comma-separated query-parameter expressions that must all match for this
     * mapping to be selected.  Supported syntax per expression:
     * - `name` — parameter must be present
     * - `name=value` — parameter must equal the given value
     * - `!name` — parameter must be absent
     * - `name!=value` — parameter must not equal the given value
     *
     * @example `queryParams: 'filter=active'`
     * @example `queryParams: 'filter=active, sort'`
     */
    queryParams?: string;
    /**
     * Comma-separated matrix-parameter expressions that must all match for this
     * mapping to be selected. Matrix parameters are per-path-segment key=value
     * pairs (e.g. `/products/42;color=red`), but a condition has no segment
     * selector: each expression matches when **any** route segment carries it
     * (expressions may match on different segments). Supported syntax is
     * identical to `queryParams` above; names and values are case-sensitive.
     */
    matrixParams?: string;
    /**
     * Whether the mapping is private. Written by the decorators (`publicMapping`
     * sets `false`, `privateMapping` sets `true`); absent on a caller-supplied
     * configuration, which `routeMapping` treats as `false`.
     */
    private?: boolean;
    path?: string; // Computed path combining class and method routes
};

const defaultMapping: RouteMappingConfiguration = {
    value: '/**',
    private: false,
};

const withDefaults = (conf: RouteMappingValue): RouteMappingConfiguration => ({ ...defaultMapping, ...conf });
const configurationOf = (value: RoutePath): RouteMappingValue => ({ value });
const toRouteMappingConfiguration = (value: RoutePath | RouteMappingConfiguration): RouteMappingConfiguration =>
    isString(value) || isFunction(value) ? withDefaults(configurationOf(value)) : (value as RouteMappingConfiguration);

/**
 * The `route:mapping` handle: the class form writes the bare key, the method
 * form `route:mapping:<method>`. Both store the full configuration.
 */
const routeMappingSpec = dualAnnotation<RouteMappingConfiguration>('route:mapping', { advised: false });

/**
 * Get route mapping metadata from a class or method.
 *
 * @param target - The class constructor or prototype to inspect.
 * @param propertyKey - The method name, when reading method-level metadata.
 * @returns The stored route mapping, or `undefined`.
 */
export const getRouteMapping = (
    target: unknown,
    propertyKey?: string | symbol
): RouteMappingConfiguration | undefined => {
    return routeMappingSpec.of(target, propertyKey);
};

/**
 * Check whether route mapping metadata exists.
 *
 * @param target - The class constructor or prototype to inspect.
 * @param propertyKey - The method name, when checking method-level metadata.
 * @returns `true` when route mapping metadata is present.
 */
export const hasRouteMapping = (target: unknown, propertyKey?: string | symbol): boolean => {
    return routeMappingSpec.has(target, propertyKey);
};

/**
 * Apply route mapping metadata to a class or method.
 *
 * Works as both a class and method decorator.
 *
 * @param route - The route path, configuration-derived path resolver, or
 *   mapping configuration to apply.
 * @returns A decorator function for the target.
 *
 * @example
 * ```ts
 * // Query params — selects only when ?filter=active is present
 * routeMapping({ value: '/:id', queryParams: 'filter=active' })
 * ```
 *
 * @example
 * ```ts
 * // Matrix params — selects only when ;color=red is in any path segment
 * routeMapping({ value: '/:id', matrixParams: 'color=red' })
 * ```
 *
 * @example
 * ```ts
 * // Configuration-derived path — resolved when the mapping registers
 * routeMapping(() => '/tenants/' + currentTenant())
 * ```
 */
export function routeMapping(route: RoutePath | RouteMappingConfiguration = defaultMapping) {
    const conf = toRouteMappingConfiguration(route);

    if (typeof conf.value === 'string') {
        if (conf.value === '') {
            throw new FrameworkError('@routeMapping("") is not allowed. Use @routeMapping("/") for the root route.');
        }
    } else if (!isFunction(conf.value)) {
        throw new FrameworkError('@routeMapping value must be a route path string or resolver function.');
    }

    return function (target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
        routeMappingSpec(conf)(target, context);

        if (context.kind === 'method') {
            // Make the method enumerable where it is declared so `Object.keys`
            // and for...in discovery find base-class-declared methods too.
            context.addInitializer(function (this: unknown) {
                makeMethodDiscoverable(this as object, context.name);
            });
        }
    };
}

/**
 * Create a public route mapping decorator.
 *
 * @param route - The route path to map.
 * @returns A route mapping decorator marked as public.
 */
export const publicMapping = (route: RoutePath) => routeMapping({ value: route, private: false });

/**
 * Create a private route mapping decorator.
 *
 * @param route - The route path to map.
 * @returns A route mapping decorator marked as private.
 */
export const privateMapping = (route: RoutePath) => routeMapping({ value: route, private: true });
