/**
 * Route-handler adapter contracts.
 */

import { like } from '@ndigo/util/types';
import { ModelAndView } from './model-and-view';
import { Controller } from './controller';
import { Route } from '@ndigo/router';
import { Null, isNotPrimitive } from '@ndigo/core';
import { Initializable, $aware } from '@ndigo/factory';
import { RouteHandlerMethod } from './route-handler-method';
import { AsApplicationContextAware, ApplicationContext } from '@ndigo/context';
import { ARGUMENT_RESOLVERS, ARGUMENT_RESOLVER } from './context-tokens';
import { getRouteMapping, hasRouteMapping, type RouteMappingConfiguration } from './route-mapping';
import { resolveRoutePath } from './_route-path';
import {
    createDefaultArgumentResolvers,
    HandlerMethodArgumentResolver,
    likeArgumentResolver,
} from './argument-resolver';
import { IllegalStateError } from '@ndigo/core';

/**
 * Adapts a handler instance into route execution.
 *
 * Implementations decide whether they support a handler type and how to invoke it for the current route.
 *
 * @example
 * ```ts
 * const adapter: RouteHandlerAdapter = new MetadataHandlerAdapter();
 * ```
 */
export interface RouteHandlerAdapter {
    /**
     * Handle a route with the given handler.
     *
     * The handler should already have been accepted by {@link RouteHandlerAdapter.supports}.
     *
     * @param route - The current route.
     * @param handler - The handler instance selected for the route.
     * @returns The model and view produced by handler execution.
     */
    handle(route: Route, handler: object | undefined): Promise<ModelAndView>;

    /**
     * Tests whether this adapter supports the given handler.
     *
     * @param handler - The handler instance to test.
     * @returns `true` when the handler is supported.
     */
    supports(handler: object | undefined): boolean;
}

const { getPrototypeOf } = Reflect,
    { assign, keys } = Object,
    isNotArray = (value: unknown) => !Array.isArray(value);

/**
 * Returns whether a value behaves like a {@link Controller}.
 *
 * @param value - The value to be tested.
 * @returns `true` when the value exposes a `handleRoute` method.
 */
export const likeController = like({ handleRoute: Function }) as (value: unknown) => value is Controller;

/**
 * Base adapter for handlers backed by a method-level {@link RouteHandlerMethod}.
 *
 * @example
 * ```ts
 * import { AbstractHandlerMethodAdapter, ModelAndView, RouteHandlerMethod } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * class ListAdapter extends AbstractHandlerMethodAdapter {
 *     async handle(route: Route, handler: RouteHandlerMethod): Promise<ModelAndView> {
 *         return handler.invoke<ModelAndView>(route);
 *     }
 *     protected _supports(handler: RouteHandlerMethod): boolean {
 *         return handler.method === 'list';
 *     }
 * }
 *
 * const adapter = new ListAdapter();
 * console.log(adapter.supports(new RouteHandlerMethod({ list: () => [] }, 'list'))); // true
 * console.log(adapter.supports({})); // false
 * ```
 */
export abstract class AbstractHandlerMethodAdapter
    extends AsApplicationContextAware(Null)
    implements RouteHandlerAdapter
{
    /**
     * Application context used to discover handlers and argument resolvers.
     */
    applicationContext!: ApplicationContext | null;

    get [Symbol.toStringTag](): string {
        return 'HandlerMethodAdapter';
    }

    /**
     * Whether this adapter can handle the given handler.
     *
     * @param handler - The resolved handler.
     * @returns `true` when the adapter supports it.
     */
    supports(handler: object | undefined): boolean {
        return handler instanceof RouteHandlerMethod && this._supports(handler);
    }

    /**
     * Handle a route with a method-backed handler.
     *
     * @param route - The current route.
     * @param handler - The resolved route handler method.
     * @returns The model and view produced by invoking the handler.
     */
    abstract handle(route: Route, handler: RouteHandlerMethod): Promise<ModelAndView>;
    /**
     * Adapter-specific support check.
     *
     * @param handler - The handler method to check.
     * @returns `true` when the adapter handles it.
     */
    protected abstract _supports(handler: RouteHandlerMethod): boolean;
}

/**
 * This implementation expects the handler to be a `HandlerMethod`.
 *
 * @example
 * ```ts
 * import { ControllerHandlerAdapter, PathViewController } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const controller = new PathViewController();
 * controller.prefix = 'views/';
 * const adapter = new ControllerHandlerAdapter();
 *
 * console.log(adapter.supports(controller)); // true
 * const result = await adapter.handle(new PathRoute('/users/42'), controller);
 * console.log(result.viewName); // 'views/users/42'
 * ```
 */
export class ControllerHandlerAdapter implements RouteHandlerAdapter {
    get [Symbol.toStringTag](): string {
        return 'ControllerHandlerAdapter';
    }

    /**
     * Invoke a controller's {@link Controller.handleRoute} method for the current route.
     *
     * @param route - The current route.
     * @param handler - The controller instance.
     * @returns The model and view returned by the controller.
     */
    async handle(route: Route, handler: object | undefined): Promise<ModelAndView> {
        return (handler as Controller).handleRoute(route);
    }

    /**
     * Controllers are supported when they expose a `handleRoute` method.
     *
     * @param handler - The handler instance to test.
     * @returns `true` when the handler is controller-like.
     */
    supports(handler: object | undefined): boolean {
        return likeController(handler);
    }
}

/**
 * Implementation of {@link AbstractHandlerMethodAdapter} that supports `HandlerMethods` decorated with `route:mapping` metadata. This is usually applied using `@RouteMapping`.

 *
 * @example
 * ```ts
 * import { MetadataHandlerAdapter, RouteHandlerMethod } from '@ndigo/dispatcher';
 *
 * const adapter = new MetadataHandlerAdapter();
 *
 * console.log(adapter.supports(new RouteHandlerMethod({ list: () => [] }, 'list'))); // true
 * console.log(adapter.supports({ list: () => [] })); // false
 * ```
 */
export class MetadataHandlerAdapter extends AbstractHandlerMethodAdapter implements Initializable {
    /**
     * Argument resolvers used to convert route values into handler method arguments.
     */
    argumentResolvers!: HandlerMethodArgumentResolver[];

    /**
     * Cached handler descriptors discovered from application context metadata.
     */
    handlers!: RouteMappingConfiguration[];

    get [Symbol.toStringTag](): string {
        return 'MetadataHandlerAdapter';
    }

    /**
     * Built-in argument resolvers used when no custom resolver collection is present.
     *
     * @returns The default resolver chain.
     */
    get defaultArgumentResolvers(): HandlerMethodArgumentResolver[] {
        return createDefaultArgumentResolvers();
    }

    get [$aware](): boolean {
        return true;
    }

    /**
     * Execute a metadata-mapped handler method.
     *
     * @param route - The current route.
     * @param handler - The resolved route handler method.
     * @returns The model and view produced by the handler.
     */
    async handle(route: Route, handler: RouteHandlerMethod | undefined): Promise<ModelAndView> {
        if (!handler) {
            throw new IllegalStateError('Handler is undefined');
        }
        handler.argumentResolvers = this.argumentResolvers;

        return handler.invoke<ModelAndView>(route);
    }

    /**
     * Discover handler methods and argument resolvers from the application context.
     *
     * @param args - Reserved for framework initialization hooks.
     */
    init(...args: unknown[]): void {
        const { applicationContext } = this;
        if (applicationContext === null) {
            throw new IllegalStateError('Application context is required to discover handler methods.');
        }
        const contextKeys = keys(applicationContext),
            contextKeysLength = contextKeys.length,
            handlers: RouteMappingConfiguration[] = [];

        if (contextKeysLength) {
            for (let contextKeyIndex = 0; contextKeyIndex < contextKeysLength; contextKeyIndex++) {
                const contextKey = contextKeys[contextKeyIndex],
                    contextValue = applicationContext.getValue<object>(contextKey);

                if (isNotPrimitive(contextValue)) {
                    const valuePrototype = getPrototypeOf(contextValue);

                    // Handle case where valuePrototype could be null
                    if (valuePrototype !== null) {
                        const valueConstructor = valuePrototype.constructor;

                        if (hasRouteMapping(valueConstructor)) {
                            const constructorMapping = getRouteMapping(valueConstructor);

                            // Check that constructorMapping is defined before using it
                            if (constructorMapping !== undefined) {
                                const valueKeys = keys(valuePrototype),
                                    valueKeysLength = valueKeys.length;

                                if (valueKeysLength) {
                                    for (let valueKeyIndex = 0; valueKeyIndex < valueKeysLength; valueKeyIndex++) {
                                        const valueKey = valueKeys[valueKeyIndex];
                                        if (hasRouteMapping(valuePrototype, valueKey)) {
                                            const methodMapping = getRouteMapping(valuePrototype, valueKey);

                                            // Check that methodMapping is defined before using it
                                            if (methodMapping !== undefined) {
                                                const classPath = resolveRoutePath(
                                                    constructorMapping.value,
                                                    `Route mapping for controller '${valueConstructor.name || 'unknown'}'`
                                                );
                                                const methodPath = resolveRoutePath(
                                                    methodMapping.value,
                                                    `Route mapping for method '${valueConstructor.name || 'unknown'}.${String(valueKey)}'`
                                                );
                                                const mapping = assign({}, constructorMapping, methodMapping, {
                                                    value: methodPath,
                                                    path: `${classPath}${methodPath}`,
                                                });
                                                handlers.push(mapping);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (isNotArray(this.argumentResolvers)) {
            this.argumentResolvers = [...this._discoverArgumentResolvers(), ...this.defaultArgumentResolvers];
        }

        this.handlers = handlers;
    }

    /**
     * Metadata adapters only support {@link RouteHandlerMethod} instances.
     *
     * @param handler - The handler instance to test.
     * @returns `true` when the handler is a route handler method.
     */
    _supports(handler: RouteHandlerMethod): boolean {
        return handler instanceof RouteHandlerMethod;
    }

    /**
     * Discovers the argument resolvers registered in the application context.
     *
     * Protected so a custom adapter can extend or replace discovery; the
     * default implementation seeds the context's `ARGUMENT_RESOLVERS`
     * collection and appends the built-in fallbacks.
     *
     * @returns The discovered resolver chain.
     */
    protected _discoverArgumentResolvers(): HandlerMethodArgumentResolver[] {
        const { applicationContext } = this;
        const resolvers: HandlerMethodArgumentResolver[] = [];

        if (!applicationContext) {
            return resolvers;
        }

        if (applicationContext.hasValue(ARGUMENT_RESOLVERS)) {
            const resolverCollection = applicationContext.getValue(ARGUMENT_RESOLVERS);

            if (Array.isArray(resolverCollection)) {
                const length = resolverCollection.length;
                for (let index = 0; index < length; index++) {
                    const resolver = resolverCollection[index];
                    if (likeArgumentResolver(resolver) && !resolvers.includes(resolver)) {
                        resolvers.push(resolver);
                    }
                }
            }
        }

        if (applicationContext.hasValue(ARGUMENT_RESOLVER)) {
            const resolver = applicationContext.getValue(ARGUMENT_RESOLVER);
            if (likeArgumentResolver(resolver) && !resolvers.includes(resolver)) {
                resolvers.push(resolver);
            }
        }

        return resolvers;
    }
}
