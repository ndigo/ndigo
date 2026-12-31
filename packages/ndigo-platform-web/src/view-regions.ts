/**
 * Multi-region layout fan-out through the router's interceptors.
 */
import { PathRoute } from '@ndigo/router';
import type { WebApplication } from './web-application';

/**
 * Loads region fragment routes for a multi-region layout.
 *
 * Each path is a normal controller route resolved through the dispatcher, so
 * its view still lands through the configured `viewTargeters` chain. Before
 * dispatching a fragment the router's registered interceptors run for that
 * fragment (`preHandle` guards, `postHandle`, `afterCompletion`), preserving
 * guards and diagnostics that a raw `dispatcher.dispatch` would bypass. The
 * fragment is not committed as the current route: the URL, hash, history, and
 * `router.route` stay on the layout route. The first rejected fragment stops
 * the fan-out.
 *
 * Call it from `afterNavigate` once the layout route's shell has rendered.
 *
 * @param app - The booted browser application whose router and dispatcher run the routes.
 * @param paths - Fragment route paths in render order.
 * @returns Resolves once every accepted fragment route has been dispatched.
 *
 * @example
 * ```ts
 * import { createWebApplication, dispatchViewRegions } from '@ndigo/platform-web';
 *
 * class AppConfiguration {}
 * const app = await createWebApplication([AppConfiguration], {
 *     autoNavigate: false,
 *     afterNavigate: (current, route) => {
 *         if (route.path === 'dashboard') {
 *             return dispatchViewRegions(current, ['/dashboard/sidebar', '/dashboard/main']);
 *         }
 *         return undefined;
 *     },
 * });
 * app.destroy();
 * ```
 */
export async function dispatchViewRegions(
    app: Pick<WebApplication, 'router' | 'dispatcher'>,
    paths: readonly string[]
): Promise<void> {
    for (const path of paths) {
        const route = new PathRoute(path);
        // oxlint-disable-next-line no-await-in-loop -- fragments run in declaration order and stop on the first rejection.
        if (!(await app.router.runRouteInterceptors(route))) {
            return;
        }
        // oxlint-disable-next-line no-await-in-loop -- rendering must finish before the next fragment starts.
        await app.dispatcher.dispatch(route);
    }
}
