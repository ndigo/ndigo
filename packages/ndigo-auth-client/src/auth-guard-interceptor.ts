/**
 * Router interceptor adapter for `ClientAuthGuard`: checks a route's handler
 * before the navigation commits and redirects after it settles.
 */
import type { Route, RouterInterceptor } from '@ndigo/router';
import type { ClientAuthGuard } from './client-guard';

/**
 * What the interceptor needs from the router: the deferred redirect.
 */
export interface AuthGuardRouter {
    /**
     * Navigates to a route path.
     *
     * @param path - The target route path.
     * @returns A promise settling once the navigation ran, when the router supports it.
     */
    navigate(path: string): Promise<void> | void;
}

/**
 * Options for {@link createAuthGuardInterceptor}.
 *
 * @example
 * ```ts
 * const init: AuthGuardInterceptorInit = {
 *     guard,
 *     router: app.router,
 *     resolveHandler: (route) => mapping.getHandler(route)?.handler,
 * };
 * ```
 */
export interface AuthGuardInterceptorInit {
    /** The guard doing the auth metadata check. */
    readonly guard: ClientAuthGuard;
    /**
     * The router the guard redirects through. The redirect is deferred to
     * `afterCompletion` and never awaited inside the navigation, so awaiting
     * `navigate()` inside an interceptor cannot deadlock the router's
     * single-flight navigation queue.
     */
    readonly router: AuthGuardRouter;
    /**
     * Resolves the route's handler for the guard — typically
     * `(route) => handlerMapping.getHandler(route)?.handler` (a
     * `RouteHandlerMethod`). Returning `undefined` treats the route as
     * unguarded.
     */
    readonly resolveHandler: (route: Route) => object | undefined;
}

/**
 * The path requested by a route, suitable for a `returnTo` query value: the
 * original request target when it is rooted (`route.raw`), otherwise
 * `/<route.path>`.
 *
 * @param route - The route being navigated.
 * @returns The requested path, always starting with `/`.
 *
 * @example
 * ```ts
 * const route = new PathRoute('/app/incidents?page=2');
 * console.log(requestedPathOf(route)); // '/app/incidents?page=2'
 * ```
 */
export function requestedPathOf(route: Route): string {
    if (typeof route.raw === 'string' && route.raw.startsWith('/')) {
        return route.raw;
    }
    return `/${(route.path ?? '').replace(/^\/+/u, '')}`;
}

/**
 * Wraps a {@link ClientAuthGuard} as a {@link RouterInterceptor} for
 * `HashRouter`/`BrowserRouter`.
 *
 * - `preHandle` resolves the route's handler, asks the guard, and aborts the
 *   navigation (`false`) when the guard returns a redirect.
 * - `afterCompletion` performs the redirect through `router.navigate(...)`,
 *   without awaiting it: the router serializes navigations, so awaiting a new
 *   navigation inside the current one would wait on itself.
 *
 * Use `window.location.assign` only for non-hash (history) routing. A hash
 * router needs the router's own `navigate`, which this interceptor uses.
 *
 * @param init - The guard, router, and handler resolver.
 * @returns The router interceptor.
 *
 * @example
 * ```ts
 * const app = await createWebApplication([AppConfiguration], {
 *     beforeNavigate: ({ context, router }) => {
 *         const mapping = context.getValue(HANDLER_MAPPING);
 *         router.addInterceptor(
 *             createAuthGuardInterceptor({
 *                 guard: new ClientAuthGuard(auth, '/login', '/forbidden', { returnTo: true }),
 *                 router,
 *                 resolveHandler: (route) => mapping.getHandler(route)?.handler,
 *             })
 *         );
 *     },
 * });
 * ```
 */
export function createAuthGuardInterceptor(init: AuthGuardInterceptorInit): RouterInterceptor {
    const redirects = new WeakMap<Route, string>();

    return {
        async preHandle(route: Route): Promise<boolean> {
            const redirect = await init.guard.preNavigate(init.resolveHandler(route), requestedPathOf(route));
            if (redirect === null) {
                return true;
            }
            redirects.set(route, redirect);
            return false;
        },

        async afterCompletion(route: Route): Promise<void> {
            const redirect = redirects.get(route);
            if (redirect === undefined) {
                return;
            }
            redirects.delete(route);
            // Deferred on purpose: the router's navigation queue is single-flight,
            // so awaiting this navigate here would deadlock the current navigation.
            void Promise.resolve(init.router.navigate(redirect)).catch(() => undefined);
        },
    };
}
