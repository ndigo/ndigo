/**
 * the `requestMapping` decorator — server-side route mapping decorator.
 */
import type { HTTPMethod } from '@ndigo/http';
import { routeMapping, type RouteMappingConfiguration, type RoutePath } from './route-mapping';

/**
 * Configuration for the `requestMapping` decorator. Same shape as `RouteMappingConfiguration`
 * plus HTTP request semantics.
 *
 * @example
 * ```ts
 * const config: RequestMappingConfiguration = { value: '/users', method: 'GET' };
 * ```
 */
export interface RequestMappingConfiguration extends RouteMappingConfiguration {
    /** HTTP method this mapping handles; absent = any method. */
    method?: HTTPMethod;
}

/**
 * Apply route mapping metadata with HTTP request semantics to a class or method.
 *
 * Works as both a class and method decorator, exactly like the `routeMapping` decorator.
 *
 * @param route - The route path, configuration-derived path resolver, or
 *   mapping configuration.
 * @returns A decorator function for the target.
 *
 * @example
 * ```ts
 * // Any method — equivalent to routeMapping('/users')
 * requestMapping('/users')
 * ```
 *
 * @example
 * ```ts
 * // Configuration-derived path — resolved at mapping registration
 * requestMapping(() => config.callbackPath)
 * ```
 *
 * @example
 * ```ts
 * // GET only
 * requestMapping({ value: '/users', method: 'GET' })
 * ```
 *
 * @example
 * ```ts
 * // With the same query/matrix conditions as routeMapping
 * requestMapping({ value: '/users/{id}', method: 'DELETE', queryParams: 'filter=all' })
 * ```
 */
export function requestMapping(route: RoutePath | RequestMappingConfiguration) {
    return routeMapping(route);
}
