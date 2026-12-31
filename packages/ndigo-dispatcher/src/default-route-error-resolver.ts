/**
 * Default route error resolver — maps framework errors to views by class name.
 */
import { ModelAndView } from './model-and-view';
import { Route } from '@ndigo/router';
import { getLogger } from '@ndigo/log';
import { AbstractRouteErrorResolver } from './abstract-route-error-resolver';
import { collectErrorClassNames } from './_route-error-helpers';

const { defineProperty } = Reflect;

const logger = getLogger('ndigo-dispatcher:route-error-resolver');

/**
 * The default implementation of the RouteErrorResolver interface, resolving standard Ndigo exceptions.
 *
 * This error resolver is enabled by default in the `WebDispatcher`.
 *
 * Error classes are mapped to view names via `errorMappings`.  Out of the box it
 * maps `FrameworkError` to `'error/framework'` and `ApplicationError`
 * to `'error/application'`.  Additional mappings can be added through
 * {@link setErrorMapping}.
 *
 * Mapping keys match a class name *exactly*, but the lookup walks the thrown
 * error's prototype chain most-derived first, so a base-class mapping (e.g.
 * `'FrameworkError'`) also covers its subclasses while a subclass-specific
 * key takes precedence.  Unmapped errors fall back to
 * {@link defaultErrorView}.
 *
 * @example
 * ```ts
 * import { DefaultRouteErrorResolver, NoHandlerFoundError } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const route = new PathRoute('/missing');
 * const resolver = new DefaultRouteErrorResolver();
 *
 * const result = await resolver.resolveError(route, null, new NoHandlerFoundError(route));
 * console.log(result?.viewName); // 'error/framework'
 * ```
 */
export class DefaultRouteErrorResolver extends AbstractRouteErrorResolver {
    /**
     * View name used when no specific error mapping matches.
     */
    defaultErrorView!: string;

    /**
     * Error-name-to-view-name mappings.
     */
    errorMappings!: Map<string, string>;

    get [Symbol.toStringTag](): string {
        return 'DefaultRouteErrorResolver';
    }

    /**
     * Create a resolver with sensible defaults for framework and application errors.
     *
     * @param defaultErrorView - The fallback view name (defaults to `'error/default'`).
     */
    constructor(defaultErrorView: string = 'error/default') {
        super();

        defineProperty(this, 'defaultErrorView', {
            value: defaultErrorView,
            configurable: true,
            enumerable: false,
            writable: true,
        });

        defineProperty(this, 'errorMappings', {
            value: new Map<string, string>(),
            configurable: true,
            enumerable: false,
            writable: false,
        });

        // Pre-configure standard framework error mappings.
        this.errorMappings.set('FrameworkError', 'error/framework');
        this.errorMappings.set('ApplicationError', 'error/application');
    }

    /**
     * Register an additional error-class-name-to-view-name mapping.
     *
     * The key is matched exactly against each class name on the error's
     * prototype chain, most-derived first (see the class docs).
     *
     * @param errorName - The error class name (e.g. `'IllegalStateError'`).
     * @param viewName - The view name to render for this error.
     */
    setErrorMapping(errorName: string, viewName: string): void {
        this.errorMappings.set(errorName, viewName);
    }

    /**
     * Resolve built-in framework errors to configured error views.
     *
     * Looks up the error's constructor name in {@link errorMappings}.
     * Falls back to {@link defaultErrorView} when no mapping is found.
     *
     * @param route - The current route.
     * @param handler - The handler that was executing when the error occurred.
     * @param error - The thrown error.
     * @returns A model and view for the error, or `null` on failure.
     */
    protected _resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null {
        try {
            // Exact key match, but against EVERY class name on the error's
            // prototype chain (most-derived first): the preconfigured
            // `FrameworkError`/`ApplicationError` mappings therefore apply to
            // their subclasses, and a subclass-specific key still wins.
            let errorView: string | undefined;
            const errorNames = collectErrorClassNames(error),
                length = errorNames.length;
            for (let index = 0; index < length; index++) {
                errorView = this.errorMappings.get(errorNames[index]);
                if (errorView !== undefined) break;
            }

            return new ModelAndView(errorView ?? this.defaultErrorView);
        } catch (e) {
            // @ndigo/telemetry instruments @ndigo/dispatcher, so importing
            // telemetry here would create a circular dependency; @ndigo/log is
            // the lightweight logging core both packages can share
            // (Initiative 1).
            logger.warn('[DefaultRouteErrorResolver] Failure while resolving error:', {
                error: error?.constructor?.name ?? 'Unknown',
                message: error?.message,
                resolutionError: (e as Error)?.message,
            });
        }

        return null;
    }
}
