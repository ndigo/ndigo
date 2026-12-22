/**
 * Router abstractions and implementations for client-side navigation.
 *
 * Provides `PathRoute`, `AbstractRouter`, and route registration helpers for
 * client-side (and isomorphic) navigation.
 *
 * @example
 * ```ts
 * import { PathRoute, RouteDefinition } from '@ndigo/router';
 * import { DefaultFactory } from '@ndigo/factory';
 *
 * const definition = new RouteDefinition('/users/{id}', new DefaultFactory());
 * const route = new PathRoute('/users/42');
 *
 * console.log(definition.url({ id: '42' })); // '/users/42'
 * console.log(route.matches('/users/{id}')); // true
 * console.log(route.params?.id);             // '42'
 * ```
 */
export * from './route';
export * from './route-attributes';
export * from './route-url';
export * from './context-tokens';
export * from './router';
export { default as RouterExecutionChain } from './router-execution-chain';
export * from './feature-routing-registry';
export * from './route-partition';
export * from './partition-router';
export * from './path-route';
export * from './router-interceptor';
export * from './route-definition';
export * from './route-registry';
