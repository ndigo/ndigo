/**
 *
 * Route enumeration for the inspect manifest — reads a `RouteRegistry`, an
 * iterable of keyed `[key, RouteDefinition]` entries, plain `RouteDefinition`s,
 * or explicit descriptors into sorted {@link InspectRoute} rows.
 */

import { chainComparisons, compareBy, FrameworkError, stringComparator } from '@ndigo/core';
import { like } from '@ndigo/util/types';

import { deriveKey } from '@ndigo/router';
import type { RouteDefinition, RouteRegistry } from '@ndigo/router';
import type { InspectRoute, RouteSource } from './types';

/**
 * Whether a value behaves like a `RouteRegistry` (the class exposes `entries()`
 * and `get()`, unlike a plain array which has only `entries()`).
 *
 * @param value - The candidate route source.
 * @returns `true` when the value is duck-type compatible with `RouteRegistry`.
 */
function likeRouteRegistry(value: RouteSource): value is RouteRegistry {
    return like({ entries: Function, get: Function })(value);
}

/**
 * Whether an iterable item is a keyed registry entry (`[key, RouteDefinition]`,
 * the shape `RouteRegistry.entries()` yields) rather than a bare definition or
 * explicit descriptor.
 *
 * @param item - One iterable item.
 * @returns `true` for a keyed entry.
 */
function isKeyedEntry(item: unknown): item is [string, RouteDefinition] {
    return (
        Array.isArray(item) &&
        typeof item[0] === 'string' &&
        typeof (item[1] as RouteDefinition | undefined)?.pattern === 'string'
    );
}

/**
 * Builds an {@link InspectRoute} row from a route definition, attaching
 * mapping condition metadata only when the route actually carries conditions
 * (the default path-only shape is unchanged for unconditioned routes).
 */
function rowOf(name: string, definition: RouteDefinition): InspectRoute {
    const row: InspectRoute = { name, path: definition.pattern };
    const metadata = definition.mapping;
    if (metadata === undefined) return row;
    const queryParams = metadata.queryParams === undefined ? [] : [...metadata.queryParams];
    const matrixParams = metadata.matrixParams === undefined ? [] : [...metadata.matrixParams];
    if (queryParams.length > 0 || matrixParams.length > 0) {
        if (metadata.method !== undefined) row.method = metadata.method;
        if (queryParams.length > 0) row.queryParams = queryParams;
        if (matrixParams.length > 0) row.matrixParams = matrixParams;
    }
    if (metadata.cachePolicy !== undefined) row.cachePolicy = metadata.cachePolicy;
    return row;
}

/**
 * Normalize one plain iterable item into an {@link InspectRoute}. Explicit
 * descriptors pass through; a bare `RouteDefinition` uses `deriveKey(pattern)`
 * as its name (the documented fallback when no registry key is supplied).
 *
 * @param item - A `RouteDefinition` or explicit descriptor.
 * @returns The normalized row.
 */
function toInspectRoute(item: RouteDefinition | InspectRoute): InspectRoute {
    const explicit = item as Partial<InspectRoute>;
    if (typeof explicit.name === 'string' && typeof explicit.path === 'string') {
        const row: InspectRoute = { name: explicit.name, path: explicit.path };
        if (typeof explicit.method === 'string') row.method = explicit.method;
        if (Array.isArray(explicit.queryParams)) row.queryParams = [...explicit.queryParams];
        if (Array.isArray(explicit.matrixParams)) row.matrixParams = [...explicit.matrixParams];
        if (explicit.cachePolicy !== undefined) row.cachePolicy = explicit.cachePolicy;
        return row;
    }
    const definition = item as RouteDefinition;
    return rowOf(deriveKey(definition.pattern), definition);
}

/**
 * Enumerate the routes a source declares.
 *
 * The emitted `name` is input-shape independent for the same controller: a
 * `RouteRegistry` and an iterable of its `entries()` both contribute the dotted
 * registry key, and explicit descriptors contribute their `name`. Only a bare
 * iterable of `RouteDefinition`s (no key supplied) falls back to
 * `deriveKey(pattern)`. The result is de-duplicated and sorted by name, then
 * path, so the manifest is deterministic regardless of registration order.
 *
 * @param source - The route source, or `undefined` for no routes.
 * @returns The sorted route rows.
 *
 * @example
 * ```ts
 * const rows = collectRoutes(registry);
 * console.log(rows.map((r) => r.path));
 * ```
 */
export function collectRoutes(source?: RouteSource | null): InspectRoute[] {
    if (source === undefined) return [];
    if (source === null) {
        // Same contract as collectMappings: an explicit null is a caller
        // error, not an empty source (an opaque TypeError would hide that).
        throw new FrameworkError(
            '@ndigo/inspect collectRoutes: expected a route source — a route registry or an iterable of route ' +
                'definitions/entries/descriptors — but received null. Pass undefined to inspect no routes.'
        );
    }

    const rows = new Map<string, InspectRoute>();
    if (likeRouteRegistry(source)) {
        for (const [name, definition] of source.entries()) {
            rows.set(`${name}\u0000${definition.pattern}`, rowOf(name, definition));
        }
    } else {
        for (const item of source) {
            const route = isKeyedEntry(item) ? rowOf(item[0], item[1]) : toInspectRoute(item);
            rows.set(`${route.name}\u0000${route.path}`, route);
        }
    }

    return [...rows.values()].sort(
        chainComparisons(
            compareBy((row) => row.name, stringComparator.compare),
            compareBy((row) => row.path, stringComparator.compare)
        )
    );
}
