/**
 * URL reconstruction from a route.
 */
import type { Route } from './route';

/**
 * The query string of the route's original request target, without the `?`.
 *
 * Reads `route.raw` rather than `route.data`: `data` mixes matrix parameters
 * (from path segments) with query parameters, so re-serializing it would turn
 * matrix entries into query entries. Going back to the raw target also
 * preserves the original percent-encoding. Returns `''` when the route has no
 * query part.
 *
 * @param route - The route to read.
 * @returns The query string, e.g. `page=2&tag=a`.
 *
 * @example
 * ```ts
 * import { PathRoute, routeQueryString } from '@ndigo/router';
 *
 * routeQueryString(new PathRoute('/items;color=red?page=2')); // 'page=2'
 * routeQueryString(new PathRoute('/items;color=red'));         // ''
 * ```
 */
export const routeQueryString = (route: Route): string => {
    const index = route.raw.indexOf('?');
    return index === -1 ? '' : route.raw.slice(index + 1);
};

/**
 * The route's original request target: path with matrix parameters, plus the
 * query string when present.
 *
 * Use it to rebuild "same URL" links (parse, replace one query value, render):
 * the raw target preserves the original encoding and keeps matrix parameters
 * where they were. Falls back to `route.path` when `raw` is empty.
 *
 * @param route - The route to read.
 * @returns The request target, e.g. `/items;color=red?page=2`.
 *
 * @example
 * ```ts
 * import { PathRoute, routeURL } from '@ndigo/router';
 *
 * const url = routeURL(new PathRoute('/items;color=red?page=2'));
 * const next = new URLSearchParams(url.split('?')[1]);
 * next.set('page', '3');
 * `${url.split('?')[0]}?${next}`; // '/items;color=red?page=3'
 * ```
 */
export const routeURL = (route: Route): string => (route.raw.length > 0 ? route.raw : route.path);
