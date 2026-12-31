/**
 * Routes navigation across feature partitions.
 */
import { PathRoute } from './path-route';
import { Route } from './route';
import { AbstractRouter } from './router';
import { matchesPartitionPath, normalizePartitionPrefix, stripPartitionPrefix } from './route-partition';

/**
 * A callback function type that is invoked when a feature route is matched.
 * @param route - The `Route` object representing the matched feature route.
 *
 * @example
 * ```ts
 * type _Alias = FeatureRouteCallback;
 * ```
 */
export type FeatureRouteCallback = (route: Route) => void;

/**
 * Represents a mounted feature route, associating a callback with a URL prefix.
 *
 * @example
 * ```ts
 * const mount: FeatureRouteMount = { prefix: '/users', callback: (route) => {} };
 * ```
 */
export interface FeatureRouteMount {
    /** The feature's route callback. */
    callback: FeatureRouteCallback;
    /** The URL prefix that activates the feature. */
    prefix: string;
}

/**
 * A concrete router implementation that extends `AbstractRouter` to manage
 * and navigate through partitioned routes.
 * It supports mounting feature-specific routes at defined prefixes.
 *
 * @example
 * ```ts
 * import { PartitionRouter } from '@ndigo/router';
 *
 * const router = new PartitionRouter();
 * router.mount('/users', (route) => console.log(`users route: ${route}`));
 *
 * console.log(router.navigate('/users/42')); // true
 * console.log(router.route); // '/users/42'
 * ```
 */
export class PartitionRouter extends AbstractRouter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "PartitionRouter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object PartitionRouter]"
     */
    get [Symbol.toStringTag](): string {
        return 'PartitionRouter';
    }

    /** The always-no-op callback (partitions own their callbacks). */
    readonly callback = () => undefined;
    #mounts: FeatureRouteMount[];
    #route: string;

    /**
     * Gets the current full route path managed by the `PartitionRouter`.
     * @returns The current route path as a string.
     */
    get route(): string {
        return this.#route;
    }

    /**
     * Creates an instance of `PartitionRouter`.
     */
    constructor() {
        super();
        this.#mounts = [];
        this.#route = '';
    }

    /**
     * Mounts a feature route at a specified URL prefix.
     * When a route matching the prefix is navigated, the provided callback will be invoked with the stripped route.
     *
     * Prefixes are unique per router: navigation dispatches to the first
     * matching mount and `unmount` removes by prefix, so a second mount at an
     * existing prefix would be unreachable and could unmount its sibling.
     *
     * @param prefix - The URL prefix at which to mount the feature route.
     * @param callback - The `FeatureRouteCallback` to execute when the prefix matches.
     * @returns The current `PartitionRouter` instance for chaining.
     * @throws When a mount already exists at the normalized prefix.
     */
    mount(prefix: string, callback: FeatureRouteCallback): this {
        const normalized = normalizePartitionPrefix(prefix);
        if (this.#mounts.some((mount) => mount.prefix === normalized)) {
            throw new TypeError(`A feature is already mounted at prefix '${normalized}'`);
        }
        this.#mounts.push({
            callback,
            prefix: normalized,
        });
        return this;
    }

    /**
     * Removes a mounted feature route at the specified URL prefix.
     *
     * @param prefix - The URL prefix to unmount.
     * @returns `true` if a mount was removed, `false` if none matched.
     */
    unmount(prefix: string): boolean {
        const normalized = normalizePartitionPrefix(prefix);
        const before = this.#mounts.length;
        this.#mounts = this.#mounts.filter((mount) => mount.prefix !== normalized);
        return this.#mounts.length !== before;
    }

    /**
     * Refreshes the current route by re-navigating to the last known route.
     * This can be used to re-evaluate all mounted routes and their callbacks.
     */
    refresh(): void {
        if (this.#route) {
            this.navigate(this.#route);
        }
    }

    /**
     * Navigates the router to the specified path.
     * It attempts to match the path against all mounted feature routes and invokes the corresponding callback.
     *
     * Pass a `Route` instead of a path string to carry the request context
     * (method, query, attributes such as the Node request/response) into the
     * child: only the path is rewritten, everything else is cloned.
     *
     * @param target - The path to navigate to, or the route to forward.
     * @returns `true` if a mounted route handled the navigation, `false` otherwise.
     */
    navigate(target: string): boolean;
    /**
     * Navigates to the route, forwarding its request context to the matched
     * child route with the partition prefix stripped from the path.
     *
     * @param target - The route to forward.
     * @returns `true` if a mounted route handled the navigation, `false` otherwise.
     */
    navigate(target: Route): boolean;
    /**
     * Implements both navigation overloads.
     *
     * @param target - The path to navigate to, or the route to forward.
     * @returns `true` if a mounted route handled the navigation, `false` otherwise.
     */
    navigate(target: string | Route): boolean {
        const incoming = typeof target === 'string' ? undefined : target;
        const path = incoming === undefined ? (target as string) : incoming.path;
        const normalizedPath = path.startsWith('/') ? path : `/${path}`;
        this.#route = normalizedPath;

        // Longest prefix wins: a root `/` mount matches everything and would
        // otherwise shadow every feature mounted after it. Equal prefixes keep
        // registration order (the strict `>` comparison).
        let best: FeatureRouteMount | undefined;
        for (const mount of this.#mounts) {
            if (!matchesPartitionPath(normalizedPath, mount.prefix)) {
                continue;
            }
            if (best === undefined || mount.prefix.length > best.prefix.length) {
                best = mount;
            }
        }

        if (best === undefined) {
            return false;
        }

        const stripped = stripPartitionPrefix(normalizedPath, best.prefix);
        best.callback(incoming === undefined ? new PathRoute(stripped) : clonePathRoute(incoming, stripped));
        return true;
    }
}

/**
 * Clones a route onto a new path, keeping its transport context: method,
 * query string, params, and attributes (the Node request/response live there).
 *
 * @param route - The incoming route.
 * @param path - The rewritten path (the partition prefix stripped).
 * @returns A route with the new path and the original context.
 *
 * @example
 * ```ts
 * const child = clonePathRoute(route, '/incidents/42');
 * child.method; // same as route.method
 * ```
 */
export function clonePathRoute(route: Route, path: string): PathRoute {
    // Preserve the original query encoding: PathRoute re-parses it.
    const queryIndex = route.raw.indexOf('?');
    const query = queryIndex === -1 ? '' : route.raw.slice(queryIndex);
    const clone = new PathRoute(path.includes('?') ? path : `${path}${query}`);
    clone.method = route.method;
    clone.params = route.params;
    Object.assign(clone.attributes, route.attributes);
    return clone;
}
