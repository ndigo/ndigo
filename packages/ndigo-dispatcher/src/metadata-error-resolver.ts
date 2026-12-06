/**
 * Metadata route error resolver — resolves errors via `error:mapping` handler metadata.
 */
import { ModelAndView } from './model-and-view';
import { Route } from '@ndigo/router';
import { ApplicationContextAware, ApplicationContext } from '@ndigo/context';
import { RouteHandlerMethod, ErrorHandlerMethod } from './route-handler-method';
import { likeErrorHandler } from './error-mapping';
import { $aware } from '@ndigo/factory';
import { AbstractHandlerMethodErrorResolver } from './abstract-route-error-resolver';
import { getErrorHandlerMethodForError } from './_route-error-helpers';

const { defineProperty } = Reflect,
    { keys } = Object;

/**
 * An AbstractRouteErrorResolver that resolves exceptions through 'error:mapping' metadata.
 *
 * @example
 * ```ts
 * import { MetadataErrorResolver, ModelAndView, NoHandlerFoundError } from '@ndigo/dispatcher';
 * import { RouteHandlerMethod, errorMapping } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * class ErrorHandlers {
 *     @errorMapping(NoHandlerFoundError)
 *     notFound() {
 *         return new ModelAndView('error/not-found');
 *     }
 * }
 *
 * const route = { path: '/orders' } as unknown as Route;
 * const handlerMethod = new RouteHandlerMethod(new ErrorHandlers(), 'notFound');
 * const result = new MetadataErrorResolver().resolveError(route, handlerMethod, new NoHandlerFoundError(route));
 * console.log(result?.viewName); // 'error/not-found'
 * ```
 */
export class MetadataErrorResolver extends AbstractHandlerMethodErrorResolver implements ApplicationContextAware {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MetadataErrorResolver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MetadataErrorResolver]"
     */
    get [Symbol.toStringTag](): string {
        return 'MetadataErrorResolver';
    }

    /**
     * Application context used to discover error handlers.
     */
    applicationContext!: ApplicationContext | null;

    get [$aware](): boolean {
        return true;
    }

    /**
     * Store the application context for later error-handler lookup.
     *
     * @param applicationContext - The application context to use.
     */
    setApplicationContext(applicationContext: ApplicationContext): void {
        defineProperty(this, 'applicationContext', {
            value: applicationContext,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Find the first error handler method that matches the thrown error.
     *
     * @param handlerMethod - The handler method that failed.
     * @param error - The thrown error.
     * @returns A matching error handler method, or `null`.
     */
    protected _getErrorHandlerMethod(handlerMethod: RouteHandlerMethod, error: Error): ErrorHandlerMethod | null {
        let errorHandlerMethod: ErrorHandlerMethod | null = null;

        if (handlerMethod) {
            errorHandlerMethod = getErrorHandlerMethodForError(handlerMethod.handler, error);
        }

        if (!errorHandlerMethod) {
            const { applicationContext } = this;
            if (applicationContext) {
                const contextKeys = keys(applicationContext),
                    length = contextKeys.length;
                if (length) {
                    for (let index = 0; index < length; index++) {
                        const key = contextKeys[index],
                            value = applicationContext.getValue(key);
                        if (likeErrorHandler(value)) {
                            // likeErrorHandler true implies an object value;
                            // widen only here, at the boundary.
                            errorHandlerMethod = getErrorHandlerMethodForError(value as object, error);
                            if (errorHandlerMethod) {
                                return errorHandlerMethod;
                            }
                        }
                    }
                }
            }
        }

        return errorHandlerMethod;
    }

    /**
     * Resolve an error by invoking a matching error handler method.
     *
     * @param route - The current route.
     * @param handlerMethod - The failed handler method.
     * @param error - The thrown error.
     * @returns The error handler's model and view, or `null`.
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
}
