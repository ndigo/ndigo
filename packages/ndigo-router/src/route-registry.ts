/**
 * Scans `routeMapping` decorator metadata from registered entries and builds.
 */
import { type Registry } from '@ndigo/factory';
import { URLGlobPathMatcher, getSymbolMetadata, IllegalStateError } from '@ndigo/core';
import { RouteDefinition } from './route-definition';

/** Shared path matcher for merging class and method paths. */
const pathMatcher = new URLGlobPathMatcher();

/**
 * Key derivation for route patterns.
 *
 * @param path - The route pattern (e.g. "/users", "/\{id\}", "/").
 * @param name - Optional explicit name from the routeMapping decorator's name option.
 * @returns The derived key (e.g. "users", "byId", "index").
 *
 * @example
 * ```ts
 * deriveKey();
 * ```
 */
export function deriveKey(path: string, name?: string): string {
    if (name) return name;
    if (path === '/' || path === '') return 'index';

    const segment = path.replace(/^\//, '').split('/').pop() ?? '';

    if (segment.startsWith('{') && segment.endsWith('}')) {
        const param = segment.slice(1, -1);
        return `by${param.charAt(0).toUpperCase()}${param.slice(1)}`;
    }

    return segment;
}

/** Internal type for route mapping metadata stored by the `routeMapping` decorator. */
interface RouteMappingMeta {
    value: string;
    name?: string;
    private?: boolean;
    queryParams?: string;
    matrixParams?: string;
}

/**
 * Read `routeMapping` metadata from a class constructor's `Symbol.metadata`.
 * This mirrors the logic in `@ndigo/dispatcher`'s `getRouteMapping` without
 * requiring a dependency on that package.
 */
function getRouteMapping(target: unknown, propertyKey?: string | symbol): RouteMappingMeta | undefined {
    const metadata = getSymbolMetadata(target);
    if (propertyKey) {
        return metadata[`route:mapping:${String(propertyKey)}`] as RouteMappingMeta | undefined;
    }
    return metadata['route:mapping'] as RouteMappingMeta | undefined;
}

/**
 * Read metadata keys from a class constructor's `Symbol.metadata`.
 * Returns all keys that start with the route mapping prefix.
 */
function getRouteMappingMethodKeys(target: unknown): string[] {
    const metadata = getSymbolMetadata(target);
    const prefix = 'route:mapping:';
    return Object.keys(metadata)
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
}

/**
 * Registry of type-safe route definitions.
 *
 * Created by scanning `routeMapping` decorator metadata from registered
 * source classes. Provides a nested tree of {@link RouteDefinition} instances
 * for URL generation, navigation, and route matching.
 *
 * @example
 * ```ts
 * import { RouteRegistry } from '@ndigo/router';
 * import { DefaultFactory } from '@ndigo/factory';
 *
 * class UsersController {
 *     static [Symbol.metadata] = {
 *         'route:mapping': { value: '/users' },
 *         'route:mapping:getById': { value: '/{id}' },
 *     };
 *     getById() {}
 * }
 *
 * const registry = new RouteRegistry();
 * registry.scanSources([UsersController], new DefaultFactory());
 * console.log([...registry.keys()]); // ['users.byId']
 * console.log(registry.get('users.byId')?.pattern); // '/users/{id}'
 * ```
 */
export class RouteRegistry {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RouteRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RouteRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'RouteRegistry';
    }

    readonly #defs: Map<string, RouteDefinition>;

    constructor() {
        this.#defs = new Map();
    }

    /**
     * Scan source classes for `routeMapping` metadata and populate the registry.
     *
     * @param sources - The source/configuration classes to scan.
     * @param context - The application context for resolving the Router.
     */
    scanSources(sources: Iterable<Function>, context: Registry): void {
        // A controller can arrive twice (builder source and @entry); scanning
        // it twice would trip the duplicate-key guard, so de-duplicate first.
        for (const source of new Set(sources)) {
            this.#scanClass(source, context);
        }
    }

    /**
     * Register a single route definition.
     *
     * @throws `IllegalStateError` when `dottedKey` is already registered: two
     *   mappings deriving the same key would otherwise silently shadow each
     *   other (the later one wins with no diagnostic).
     */
    #addDef(mergedPath: string, dottedKey: string, context: Registry): void {
        const existing = this.#defs.get(dottedKey);
        if (existing !== undefined) {
            // The same pattern under the same key is an identical definition:
            // a re-scan or a GET+POST pair on one path must stay a no-op. Only
            // a different pattern claiming the key is a real collision.
            if (existing.pattern === mergedPath) {
                return;
            }
            throw new IllegalStateError(
                `Duplicate route key '${dottedKey}' for pattern '${mergedPath}' (already '${existing.pattern}')`
            );
        }
        const def = new RouteDefinition(mergedPath, context);
        this.#defs.set(dottedKey, def);
    }

    /**
     * Scan a single class for `routeMapping` metadata.
     */
    #scanClass(source: Function, context: Registry): void {
        const classMeta = getRouteMapping(source);
        const classPath = classMeta?.value ?? '/';
        const classKey = deriveKey(classPath, classMeta?.name);

        // If this class has a route mapping but no method-level routes,
        // register it as a leaf (class-level only, e.g. @routeMapping('/login'))
        const methodKeys = getRouteMappingMethodKeys(source);
        if (methodKeys.length === 0 && classMeta) {
            this.#addDef(classPath, classKey, context);
            return;
        }

        // Scan method-level route mappings
        for (const methodKey of methodKeys) {
            const methodMeta = getRouteMapping(source, methodKey);
            if (!methodMeta) continue;

            const methodPath = methodMeta.value;
            const mergedPath = pathMatcher.merge(classPath, methodPath);
            const key = deriveKey(methodPath, methodMeta.name);
            const dottedKey = classKey === 'index' ? key : `${classKey}.${key}`;

            this.#addDef(mergedPath, dottedKey, context);
        }
    }

    /**
     * Access a route definition by dotted path.
     *
     * @param path - The dotted definition path.
     * @returns The definition, or `undefined` when unknown.
     */
    get<T extends string>(path: string): RouteDefinition<T> | undefined {
        return this.#defs.get(path) as RouteDefinition<T> | undefined;
    }

    /**
     * Returns all registered route definition keys.
     */
    keys(): IterableIterator<string> {
        return this.#defs.keys();
    }

    /**
     * Returns the flat definition map entries.
     */
    entries(): IterableIterator<[string, RouteDefinition]> {
        return this.#defs.entries();
    }
}
