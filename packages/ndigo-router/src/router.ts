/**
 * The router contract and abstract base.
 */
import { toError } from '@ndigo/util';
import {
    RouterInterceptorRegistry,
    RouterInterceptor,
    RouterMiddleware,
    MappedRouterInterceptor,
} from './router-interceptor';
import { Route } from './route';
import { PathRoute } from './path-route';
import RouterExecutionChain from './router-execution-chain';
import { getLogger } from '@ndigo/log';

const logger = getLogger('ndigo-router:router');

/**
 * A callback function type that is invoked when a route changes.
 * @param route - The new `Route` object.
 * @returns The route handling may be async: a returned promise is awaited by
 *   the navigation, so `await router.navigate(path)` resolves after the handler
 *   rendered.
 *
 * @example
 * ```ts
 * type _Alias = RouterCallback;
 * ```
 */
export type RouterCallback = (route: Route) => void | Promise<void>;

/**
 * Invoked when a navigation's interceptor pipeline throws or an
 * `afterCompletion` hook rejects. Lets routers surface failures instead of
 * swallowing them.
 *
 * @param error - The error raised by the pipeline.
 * @param route - The route whose navigation failed.
 *
 * @example
 * ```ts
 * type _Alias = RouterErrorHandler;
 * ```
 */
export type RouterErrorHandler = (error: unknown, route: Route) => void;

/**
 * Options accepted by router implementations.
 *
 * @example
 * ```ts
 * const options: RouterInit = { onError: (err, route) => console.error(route, err) };
 * ```
 */
export interface RouterInit {
    /**
     * Navigation-error hook. Defaults to logging through the `@ndigo/log`
     * logger for `ndigo-router:router`.
     */
    onError?: RouterErrorHandler;
}

/**
 * Defines the core interface for a router, providing access to the current route and a mechanism to refresh it.
 *
 * @example
 * ```ts
 * const router: Router = new PartitionRouter();
 * router.refresh();
 * ```
 */
export interface Router {
    /** The current route path. */
    readonly route: string;
    /** Invoked when the route changes. */
    readonly callback: RouterCallback;
    /** Re-evaluates the current route. */
    refresh(): void;
    /**
     * Programmatically navigates the router to the given path.
     *
     * Implementations that support programmatic navigation (e.g., `PartitionRouter`, `HashRouter`)
     * should provide this method. When absent, callers should fall back to platform-specific
     * navigation (e.g., `history.pushState`).
     *
     * @param path - The target path to navigate to.
     * @returns `void`, `boolean` (whether a mount matched), or a `Promise<void>` depending on the implementation.
     */
    navigate?(path: string): void | boolean | Promise<void>;
}

/**
 * An abstract base class that provides common functionality for router implementations.
 * It includes mechanisms for managing route interceptors.
 *
 * @example
 * ```ts
 * import { AbstractRouter, type Route } from '@ndigo/router';
 *
 * class ShellRouter extends AbstractRouter {
 *     readonly callback = (route: Route) => console.log(`navigated to ${route}`);
 *
 *     get route(): string {
 *         return '/dashboard';
 *     }
 * }
 *
 * const router = new ShellRouter();
 * router.refresh(); // navigated to /dashboard
 * console.log(router.route); // '/dashboard'
 * ```
 */
export abstract class AbstractRouter implements Router, RouterInterceptorRegistry {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractRouter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractRouter]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractRouter';
    }

    #interceptors: RouterInterceptor[];
    #onError: RouterErrorHandler;

    constructor(init: RouterInit = {}) {
        this.#interceptors = [];
        this.#onError =
            init.onError ??
            ((error, route) => {
                logger.error(`[Router] navigation to "${route}" failed`, toError(error));
            });
    }

    /** The current route path. */
    abstract get route(): string;
    /** Invoked when the route changes. */
    abstract readonly callback: RouterCallback;

    /**
     * Returns the list of registered `RouterInterceptor` instances.
     * @returns An array of `RouterInterceptor`.
     */
    protected get interceptors(): RouterInterceptor[] {
        return this.#interceptors;
    }

    /**
     * The navigation-error hook, passed to the commit pipeline so pipeline
     * failures are surfaced rather than silently swallowed. Configured via
     * {@link RouterInit.onError}.
     */
    protected get onError(): RouterErrorHandler {
        return this.#onError;
    }

    /**
     * Adds a `RouterInterceptor` to the router. Interceptors are processed in the order they are added.
     * Duplicate interceptors are ignored.
     * @param interceptor - The `RouterInterceptor` to add.
     */
    addInterceptor(interceptor: RouterInterceptor): void {
        if (this.#interceptors.indexOf(interceptor) === -1) {
            this.#interceptors.push(interceptor);
        }
    }

    /**
     * Registers a `RouterInterceptor` or `RouterMiddleware` with optional path matching.
     * If `interceptorOrPatterns` is a string or array of strings, it defines include patterns for the interceptor.
     * @param interceptorOrPatterns - Either a `RouterInterceptor`, `RouterMiddleware`, a single include pattern string, or an array of include pattern strings.
     * @param interceptor - The `RouterInterceptor` or `RouterMiddleware` to apply when `interceptorOrPatterns` defines patterns. Required if patterns are provided.
     * @param excludePatterns - An optional array of patterns to exclude from matching.
     * @throws If `interceptor` is not provided when `interceptorOrPatterns` defines patterns.
     */
    use(
        interceptorOrPatterns: RouterInterceptor | RouterMiddleware | string | string[],
        interceptor?: RouterInterceptor | RouterMiddleware,
        excludePatterns: string[] = []
    ): void {
        if (typeof interceptorOrPatterns === 'string' || Array.isArray(interceptorOrPatterns)) {
            const includePatterns = Array.isArray(interceptorOrPatterns)
                ? interceptorOrPatterns
                : [interceptorOrPatterns];

            if (!interceptor) {
                throw new TypeError('interceptor is required for mapped middleware');
            }

            this.addInterceptor(
                new MappedRouterInterceptor(this._toRouterInterceptor(interceptor), includePatterns, excludePatterns)
            );
            return;
        }

        this.addInterceptor(this._toRouterInterceptor(interceptorOrPatterns));
    }

    /**
     * Converts a `RouterMiddleware` function into a `RouterInterceptor` object.
     * If the input is already a `RouterInterceptor`, it is returned as is.
     * @param interceptor - The `RouterInterceptor` or `RouterMiddleware` to convert.
     * @returns A `RouterInterceptor` instance.
     */
    protected _toRouterInterceptor(interceptor: RouterInterceptor | RouterMiddleware): RouterInterceptor {
        if (typeof interceptor === 'function') {
            return {
                preHandle(route) {
                    const result = interceptor(route);
                    return result !== false;
                },
            };
        }

        return interceptor;
    }

    /**
     * Runs the registered router interceptors for a candidate route without
     * committing it or changing the current route, URL, or history.
     *
     * Used by multi-region composition: a layout route can dispatch fragment
     * routes after navigation and still run the same `preHandle` guards (and
     * `postHandle`/`afterCompletion` hooks) each fragment would get as a
     * navigation. Rejections return `false` so the caller can skip the render.
     *
     * @param route - The candidate route (a `PathRoute` keeps its raw form).
     * @returns `true` when every `preHandle` accepted the route.
     *
     * @example
     * ```ts
     * import { PathRoute } from '@ndigo/router';
     *
     * declare const router: { runRouteInterceptors(route: PathRoute): Promise<boolean> };
     * const allowed = await router.runRouteInterceptors(new PathRoute('/dashboard'));
     * console.log(allowed); // true when every preHandle accepted the route
     * ```
     */
    async runRouteInterceptors(route: Route): Promise<boolean> {
        const pathRoute = route instanceof PathRoute ? route : new PathRoute(route.raw || route.path),
            chain = new RouterExecutionChain(this._resolveInterceptors(pathRoute));

        try {
            if ((await chain.applyPreHandle(pathRoute)) === false) {
                return false;
            }
            await chain.applyPostHandle(pathRoute);
            return true;
        } catch (error) {
            this.onError(error, pathRoute);
            return false;
        } finally {
            try {
                await chain.applyAfterCompletion(pathRoute);
            } catch (error) {
                this.onError(error, pathRoute);
            }
        }
    }

    /**
     * Resolves matching interceptors for a route. Mapped interceptors are
     * matched with named-parameter support and have their parameters bound
     * before the interceptor phases run.
     *
     * @param route - The route being evaluated.
     * @returns The interceptors that apply to the route.
     */
    protected _resolveInterceptors(route: PathRoute): RouterInterceptor[] {
        return this.interceptors.filter((interceptor) => {
            if (interceptor instanceof MappedRouterInterceptor) {
                const matches = interceptor.matchesRoute(route);
                if (matches) {
                    interceptor.resolveRouteParams(route);
                }
                return matches;
            }

            return true;
        });
    }

    /**
     * Refreshes the current route by re-evaluating it and invoking the router's callback.
     * This is useful for re-applying routing logic or interceptors without a full page reload.
     */
    refresh(): void {
        const currentRoute = this.route;
        if (currentRoute) {
            const route = new PathRoute(currentRoute);
            try {
                // The callback may be async (dispatch); refresh is fire-and-forget,
                // so its rejection goes to the error hook rather than floating.
                void Promise.resolve(this.callback(route)).catch((error: unknown) => this.onError(error, route));
            } catch (error: unknown) {
                this.onError(error, route);
            }
        }
    }
}
