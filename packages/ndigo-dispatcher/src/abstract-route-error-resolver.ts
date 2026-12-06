/**
 * Route error-resolver contracts and base classes.
 */
import { Constructable } from '@ndigo/core';
import { ModelAndView } from './model-and-view';
import { Route } from '@ndigo/router';
import { RouteHandlerMethod, ErrorHandlerMethod } from './route-handler-method';

/**
 * Resolves exceptions into a route-specific response.
 *
 * @example
 * ```ts
 * const resolver: RouteErrorResolver = new DefaultRouteErrorResolver();
 * ```
 */
export interface RouteErrorResolver {
    /**
     * Resolve a route handler error into a model and view.
     *
     * @param route - The current route.
     * @param handler - The handler that was executing when the error occurred, or `null`.
     * @param error - The thrown error.
     * @returns A model and view to render, or `null` when the error should continue through the chain.
     */
    resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null;
}

/**
 * Base class for error resolvers that convert thrown errors into model-and-view responses.
 *
 * @example
 * ```ts
 * import { AbstractRouteErrorResolver, ModelAndView } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * class FallbackResolver extends AbstractRouteErrorResolver {
 *     protected _resolveError(_route: Route, _handler: object | null, error: Error): ModelAndView | null {
 *         return new ModelAndView('error/default', { message: error.message });
 *     }
 * }
 *
 * const result = new FallbackResolver().resolveError({} as Route, null, new Error('boom'));
 * console.log(result?.viewName); // 'error/default'
 * ```
 */
export abstract class AbstractRouteErrorResolver implements RouteErrorResolver {
    /**
     * Handlers explicitly targeted by this resolver, if any.
     */
    mappedHandlers: object[] | null;

    /**
     * Handler classes explicitly targeted by this resolver, if any.
     */
    mappedHandlerClasses: Constructable[];

    get [Symbol.toStringTag](): string {
        return 'HandlerErrorResolver';
    }

    constructor() {
        this.mappedHandlers = null;
        this.mappedHandlerClasses = [];
    }

    /**
     * Resolve an error only when this resolver applies to the current handler.
     *
     * @param route - The current route.
     * @param handler - The handler that was executing when the error occurred.
     * @param error - The thrown error.
     * @returns A resolved model and view, or `null` when this resolver does not apply.
     */
    resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null {
        if (this._shouldApplyTo(route, handler)) {
            const result: ModelAndView | null = this._resolveError(route, handler, error);
            return result;
        } else {
            return null;
        }
    }

    /**
     * Determine whether this resolver should be applied to the given handler.
     *
     * @param route - The current route.
     * @param handler - The candidate handler.
     * @returns `true` when the resolver should handle the error.
     */
    protected _shouldApplyTo(route: Route, handler: object | null): boolean {
        const { mappedHandlers, mappedHandlerClasses } = this;
        if (handler) {
            if (mappedHandlers && mappedHandlers.indexOf(handler) !== -1) {
                return true;
            }
            if (mappedHandlerClasses) {
                const length = mappedHandlerClasses.length;
                if (length) {
                    for (let index = 0; index < length; index++) {
                        const mappedHandlerClass = mappedHandlerClasses[index];
                        if (handler instanceof mappedHandlerClass) {
                            return true;
                        }
                    }
                }
            }
        }

        return !mappedHandlers && (!mappedHandlerClasses || mappedHandlerClasses.length === 0);
    }

    /**
     * Resolve the error once applicability has been established.
     *
     * @param route - The current route.
     * @param handler - The handler that was executing when the error occurred.
     * @param error - The thrown error.
     * @returns A resolved model and view, or `null` to continue resolution.
     */
    protected abstract _resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null;
}

/**
 * Base class for error resolvers that inspect handler-method `error:mapping` metadata.
 *
 * @example
 * ```ts
 * import { AbstractHandlerMethodErrorResolver, ModelAndView } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * class MethodErrorResolver extends AbstractHandlerMethodErrorResolver {
 *     protected _resolveHandlerMethodError(): ModelAndView | null {
 *         return new ModelAndView('error/method');
 *     }
 * }
 *
 * const result = new MethodErrorResolver().resolveError({} as Route, null, new Error('boom'));
 * console.log(result?.viewName); // 'error/method'
 * ```
 */
export abstract class AbstractHandlerMethodErrorResolver extends AbstractRouteErrorResolver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractHandlerMethodErrorResolver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractHandlerMethodErrorResolver]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractHandlerMethodErrorResolver';
    }

    /**
     * Narrow applicability to wrapped route handler methods.
     *
     * @param route - The current route.
     * @param handler - The candidate handler.
     * @returns `true` when the wrapped handler method should be considered.
     */
    protected _shouldApplyTo(route: Route, handler: object | null): boolean {
        if (!handler) {
            return super._shouldApplyTo(route, null);
        } else if (handler instanceof RouteHandlerMethod) {
            return super._shouldApplyTo(route, (handler as RouteHandlerMethod).handler);
        }

        return false;
    }

    /**
     * Delegate resolution to the wrapped handler method.
     *
     * @param route - The current route.
     * @param handler - The wrapped handler method's target.
     * @param error - The thrown error.
     * @returns A resolved model and view, or `null`.
     */
    protected _resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null {
        return this._resolveHandlerMethodError(route, handler as RouteHandlerMethod, error);
    }

    /**
     * Resolve an error for a specific handler method.
     *
     * @param route - The current route.
     * @param handlerMethod - The handler method that failed.
     * @param error - The thrown error.
     * @returns A model and view, or `null` when the error is not handled.
     */
    protected _resolveHandlerMethodError(
        route: Route,
        handlerMethod: RouteHandlerMethod,
        error: Error
    ): ModelAndView | null {
        const errorHandlerMethod = this._getErrorHandlerMethod(handlerMethod, error);

        if (!errorHandlerMethod) {
            return null;
        }

        try {
            return errorHandlerMethod.invoke(route, error, handlerMethod);
        } catch {
            return null;
        }
    }

    /**
     * Find the first error handler method that matches the thrown error.
     *
     * @param handlerMethod - The handler method that failed.
     * @param error - The thrown error.
     * @returns A matching error handler method, or `null`.
     */
    protected _getErrorHandlerMethod(handlerMethod: RouteHandlerMethod, error: Error): ErrorHandlerMethod | null {
        // This method is defined in the subclass
        return null;
    }
}
