/**
 * Simple substring-mapping route error resolver.
 */
import { ModelAndView } from './model-and-view';
import { Route } from '@ndigo/router';
import { AbstractRouteErrorResolver } from './abstract-route-error-resolver';
import { errorClassMatchDepth } from './_route-error-helpers';

const { defineProperty } = Reflect;

/**
 * RouteErrorResolver implementation that allows for mapping exception class names to view names, either for a set of given handlers or for all handlers in the `Dispatcher`.
 * @see `Dispatcher`
 *
 * @example
 * ```ts
 * import { NoHandlerFoundError, SimpleMappingErrorResolver } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const route = new PathRoute('/missing');
 * const resolver = new SimpleMappingErrorResolver('error/default');
 * resolver.errorMappings.set('NoHandlerFoundError', 'error/404');
 *
 * const result = await resolver.resolveError(route, null, new NoHandlerFoundError(route));
 * console.log(result?.viewName); // 'error/404'
 * ```
 */
export class SimpleMappingErrorResolver extends AbstractRouteErrorResolver {
    /**
     * View name used when no specific error mapping matches.
     */
    defaultErrorView!: string | null;

    /**
     * Error-name-to-view-name mappings.
     */
    errorMappings!: Map<string, string> | null;

    get [Symbol.toStringTag](): string {
        return 'SimpleMappingErrorResolver';
    }

    /**
     * Create a resolver backed by simple error-name mappings.
     *
     * @param defaultErrorView - The fallback view name to use when no mapping matches.
     */
    constructor(defaultErrorView?: string) {
        super();

        defineProperty(this, 'defaultErrorView', {
            value: defaultErrorView || null,
            configurable: true,
            enumerable: false,
            writable: true,
        });
        /**
         * Set the mappings between error class names and error view names. The error class name can be a substring, with no wildcard support.
         *
         * Consider carefully how specific the pattern is. For example, "Error" will match nearly anything, and will probably hide other rules.
         */
        defineProperty(this, 'errorMappings', {
            value: new Map<string, string>(),
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Actually resolve the given error that got thrown during on handler execution, returning a `ModelAndView` that represents a specific error page if appropriate.
     *
     * May be overridden in subclasses, in order to apply specific error checks.
     * @param route - The current route.
     * @param handler - The executed handler or `null` if none chosen at the time of the error.
     * @param error - The error that was thrown during execution.
     * @returns The corresponding `ModelAndView` to forward to or `null` for default processing in the resolution chain.
     */
    /**
     * Resolve an error by matching configured substring mappings against the
     * error's class-name hierarchy (deepest match wins), falling back to
     * {@link defaultErrorView}.
     *
     * @param route - The current route.
     * @param handler - The handler that was executing when the error occurred.
     * @param error - The error that was thrown during execution.
     * @returns The mapped model and view, or `null` when no mapping applies.
     */
    protected _resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null {
        const { errorMappings } = this;
        let errorView: string | null = null;

        if (errorMappings && errorMappings.size) {
            // Documented substring semantics: a mapping key matches when it is
            // a substring of any class name on the error's prototype chain,
            // and the DEEPEST match wins (most specific). Insertion order
            // breaks equal-depth ties (first declared wins).
            let bestDepth = Number.POSITIVE_INFINITY;
            for (const [mapping, view] of errorMappings) {
                const depth = errorClassMatchDepth(mapping, error);
                if (depth >= 0 && depth < bestDepth) {
                    bestDepth = depth;
                    errorView = view;
                }
            }
        }

        errorView ??= this.defaultErrorView;

        if (errorView) {
            const mv = new ModelAndView(errorView);
            //mv.error = error;
            return mv;
        }

        return null;
    }
}
