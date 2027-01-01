/**
 * Guard-scoping helpers for the management surface: resolving which endpoint
 * paths a guard intercepts and attaching a scoped guard to an app-owned
 * handler mapping.
 */
import type { RouteHandlerInterceptor } from '@ndigo/dispatcher';
import { MANAGEMENT_ENDPOINT_IDS, endpointPath, type ManagementEndpointId } from './management-properties';

/**
 * Options for {@link resolveManagementGuardPaths} and
 * {@link attachManagementGuard}.
 *
 * @example
 * ```ts
 * const scoping: ManagementGuardScoping = { exclude: ['health'] };
 * ```
 */
export interface ManagementGuardScoping {
    /**
     * Endpoint paths to guard (prefix-matched: `/loggers` covers
     * `/loggers/jobs`). Defaults to every management endpoint root from
     * {@link MANAGEMENT_ENDPOINT_IDS}. Entries may be endpoint ids or root
     * paths.
     */
    readonly paths?: readonly string[];
    /**
     * Endpoints to leave outside the guard. Entries are endpoint ids
     * (`'health'`) or root paths (`'/health'`, `'/health/liveness'`);
     * default `[]`. An unknown non-path endpoint id throws a `TypeError`
     * (fail loud rather than silently guarding an endpoint meant to be open).
     */
    readonly exclude?: readonly string[];
}

/**
 * Whether `path` is `prefix` or below it (`/health` matches `/health` and
 * `/health/liveness`).
 *
 * @param path - The request path.
 * @param prefix - The root path prefix.
 * @returns `true` when the path is inside the prefix.
 */
function isWithinPath(path: string, prefix: string): boolean {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const normalizedPrefix = prefix.startsWith('/') ? prefix : `/${prefix}`;
    return normalizedPath === normalizedPrefix || normalizedPath.startsWith(`${normalizedPrefix}/`);
}

/**
 * Normalizes one endpoint path entry (root path or endpoint id) to a path.
 *
 * @param entry - The endpoint id or root path.
 * @param label - Option name for error messages.
 * @returns The root path.
 */
function toEndpointPath(entry: string, label: string): string {
    if (typeof entry !== 'string' || entry.length === 0) {
        throw new TypeError(`${label}: endpoint entries must be non-empty endpoint ids or paths`);
    }
    if (entry.startsWith('/')) {
        return entry;
    }
    const path = endpointPath(entry);
    if (path === undefined) {
        throw new TypeError(
            `${label}: unknown management endpoint id "${entry}" — expected one of ${MANAGEMENT_ENDPOINT_IDS.join(', ')}, or a path starting with '/'`
        );
    }
    return path;
}

/**
 * The root paths of the management endpoints a guard should intercept,
 * after applying exclusions. App-owned mappings can pass the result to
 * {@link scopeGuardToPaths} or {@link attachManagementGuard}.
 *
 * @param options - Explicit paths and/or endpoint exclusions.
 * @returns Root path prefixes in a stable order (deduplicated).
 * @throws `TypeError` for an unknown non-path endpoint id in `paths`/`exclude`.
 *
 * @example
 * ```ts
 * const paths = resolveManagementGuardPaths({ exclude: ['health'] });
 * // ['/metrics', '/info', '/loggers', '/env', '/configprops']
 * ```
 */
export function resolveManagementGuardPaths(options: ManagementGuardScoping = {}): string[] {
    const base =
        options.paths === undefined
            ? MANAGEMENT_ENDPOINT_IDS.map((id) => endpointPath(id)).filter((path): path is string => path !== undefined)
            : options.paths.map((entry) => toEndpointPath(entry, 'resolveManagementGuardPaths(paths)'));
    const excluded = (options.exclude ?? []).map((entry) =>
        toEndpointPath(entry, 'resolveManagementGuardPaths(exclude)')
    );
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const path of base) {
        if (excluded.some((prefix) => isWithinPath(path, prefix))) {
            continue;
        }
        if (!seen.has(path)) {
            seen.add(path);
            paths.push(path);
        }
    }
    return paths;
}

/**
 * Wraps a route-handler guard so its `preHandle`/`postHandle`/`completeHandle`
 * hooks run only for `paths` (each path matches itself and anything below it,
 * e.g. `/loggers` covers `/loggers/jobs`). Other routes pass through untouched
 * — the recommended way to attach a guard to a shared mapping without leaking
 * it onto application routes.
 *
 * @param guard - The guard to scope.
 * @param paths - Root path prefixes to intercept (see {@link resolveManagementGuardPaths}).
 * @returns A scoped interceptor delegating to `guard` only on matching paths.
 *
 * @example
 * ```ts
 * const scoped = scopeGuardToPaths(guard, resolveManagementGuardPaths({ exclude: ['health'] }));
 * ```
 */
export function scopeGuardToPaths(guard: RouteHandlerInterceptor, paths: readonly string[]): RouteHandlerInterceptor {
    const prefixes = [...paths];
    const matches = (path: string): boolean => prefixes.some((prefix) => isWithinPath(path, prefix));
    return {
        async preHandle(route, handler) {
            if (!matches(route.path)) {
                return true;
            }
            return guard.preHandle(route, handler);
        },
        async postHandle(route, handler, modelAndView) {
            if (!matches(route.path)) {
                return;
            }
            await guard.postHandle?.(route, handler, modelAndView);
        },
        async completeHandle(route, handler, error) {
            if (!matches(route.path)) {
                return;
            }
            await guard.completeHandle?.(route, handler, error);
        },
        async transformResult(route, handler, result) {
            if (!matches(route.path)) {
                return undefined;
            }
            return guard.transformResult?.(route, handler, result);
        },
    };
}

/**
 * The minimal mapping shape {@link attachManagementGuard} needs: anything with
 * a mutable `interceptors` chain (e.g. `RadixMetadataHandlerMapping` or the
 * platform's shared handler mapping entry).
 *
 * @example
 * ```ts
 * const mapping: ManagementGuardMapping = { interceptors: [] };
 * ```
 */
export interface ManagementGuardMapping {
    /** The mapping's interceptor chain. */
    readonly interceptors: RouteHandlerInterceptor[];
}

/**
 * Attaches a management-scoped guard to an existing handler mapping's
 * interceptor chain — the app-owned-mapping counterpart to
 * `ManagementAutoConfiguration`'s `accessGuard`. The scoped guard is appended
 * to `mapping.interceptors` and only intercepts the resolved management paths.
 *
 * @param mapping - The mapping whose interceptor chain receives the guard.
 * @param guard - The guard to attach.
 * @param options - Path/exclusion scoping (defaults to every management endpoint).
 * @returns The same mapping, for chaining.
 *
 * @example
 * ```ts
 * attachManagementGuard(mapping, new BearerTokenGuard({ token }), { exclude: ['health'] });
 * ```
 */
export function attachManagementGuard<T extends ManagementGuardMapping>(
    mapping: T,
    guard: RouteHandlerInterceptor,
    options: ManagementGuardScoping = {}
): T {
    const paths = resolveManagementGuardPaths(options);
    if (paths.length > 0) {
        mapping.interceptors.push(scopeGuardToPaths(guard, paths));
    }
    return mapping;
}

/**
 * The endpoint ids a guard covers after scoping exclusions — convenience for
 * tests and diagnostics.
 *
 * @param exclude - Endpoint ids or paths to exclude.
 * @returns The guarded endpoint ids (order of {@link MANAGEMENT_ENDPOINT_IDS}).
 *
 * @example
 * ```ts
 * guardedEndpointIds(['health']); // ['metrics', 'info', 'loggers', 'env', 'configprops']
 * ```
 */
export function guardedEndpointIds(exclude: readonly string[] = []): ManagementEndpointId[] {
    const paths = new Set(resolveManagementGuardPaths({ exclude }));
    return MANAGEMENT_ENDPOINT_IDS.filter((id) => {
        const path = endpointPath(id);
        return path !== undefined && paths.has(path);
    });
}
