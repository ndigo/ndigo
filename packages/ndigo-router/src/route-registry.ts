/**
 * Scans `routeMapping` decorator metadata from registered entries and builds.
 */
import { type Registry } from '@ndigo/factory';
import { annotationHandle, type CachePolicy, FrameworkError, URLGlobPathMatcher, getSymbolMetadata } from '@ndigo/core';
import type { HTTPMethod } from '@ndigo/http';
import { RouteDefinition, type RouteDefinitionMetadata } from './route-definition';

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

/** Method documentation metadata read for the cache policy (mirrors `@apiDocs` without a package cycle). */
const apiDocsMetadata = annotationHandle<{ cachePolicy?: CachePolicy }>('api:docs');

/** Internal type for route mapping metadata stored by the `routeMapping` decorator. */
interface RouteMappingMeta {
    value: string | (() => string);
    name?: string;
    private?: boolean;
    method?: HTTPMethod;
    queryParams?: string;
    matrixParams?: string;
}

/**
 * Resolves a decorated route path at registry-scan time. Mirrors the
 * dispatcher's resolver evaluation: a configuration-derived path is resolved
 * when the registry scans sources, never per request.
 */
function resolveRouteMappingPath(value: unknown, label: string): string {
    const resolved: unknown = typeof value === 'function' ? (value as () => unknown)() : value;
    if (typeof resolved !== 'string') {
        throw new FrameworkError(`${label} must resolve to a route path string`);
    }
    if (resolved === '') {
        throw new FrameworkError('@routeMapping("") is not allowed. Use @routeMapping("/") for the root route.');
    }
    return resolved;
}

/** Parses a comma-separated condition string into trimmed non-empty expressions. */
function parseConditions(raw: string | undefined): string[] {
    if (raw === undefined) return [];
    return raw
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
}

/** Builds the route-definition metadata from class/method mapping configs. */
function metadataOf(
    classMeta: RouteMappingMeta | undefined,
    methodMeta: RouteMappingMeta | undefined,
    cachePolicy: CachePolicy | undefined
): RouteDefinitionMetadata | undefined {
    const method = methodMeta?.method ?? classMeta?.method;
    const queryParams = [...parseConditions(classMeta?.queryParams), ...parseConditions(methodMeta?.queryParams)];
    const matrixParams = [...parseConditions(classMeta?.matrixParams), ...parseConditions(methodMeta?.matrixParams)];
    if (method === undefined && queryParams.length === 0 && matrixParams.length === 0 && cachePolicy === undefined) {
        return undefined;
    }
    return {
        ...(method === undefined ? {} : { method }),
        ...(queryParams.length === 0 ? {} : { queryParams }),
        ...(matrixParams.length === 0 ? {} : { matrixParams }),
        ...(cachePolicy === undefined ? {} : { cachePolicy }),
    };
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
     */
    #addDef(mergedPath: string, dottedKey: string, context: Registry, metadata?: RouteDefinitionMetadata): void {
        // The registry holds one definition per derived key, and collisions are
        // legitimate: GET and POST share a path, and a '/' class route plus an
        // '/index' method route both derive 'index'. Last registration wins,
        // deterministically; `getAll`-style access is a future API decision.
        const def = new RouteDefinition(mergedPath, context, metadata);
        this.#defs.set(dottedKey, def);
    }

    /**
     * Scan a single class for `routeMapping` metadata.
     */
    #scanClass(source: Function, context: Registry): void {
        const classMeta = getRouteMapping(source);
        const classPath =
            classMeta?.value === undefined
                ? '/'
                : resolveRouteMappingPath(
                      classMeta.value,
                      `Route mapping for controller '${source.name || 'unknown'}'`
                  );
        const classKey = deriveKey(classPath, classMeta?.name);

        // If this class has a route mapping but no method-level routes,
        // register it as a leaf (class-level only, e.g. @routeMapping('/login'))
        const methodKeys = getRouteMappingMethodKeys(source);
        if (methodKeys.length === 0 && classMeta) {
            this.#addDef(classPath, classKey, context, metadataOf(classMeta, undefined, undefined));
            return;
        }

        // Scan method-level route mappings
        for (const methodKey of methodKeys) {
            const methodMeta = getRouteMapping(source, methodKey);
            if (!methodMeta) continue;

            const methodPath = resolveRouteMappingPath(
                methodMeta.value,
                `Route mapping for method '${source.name || 'unknown'}.${methodKey}'`
            );
            const mergedPath = pathMatcher.merge(classPath, methodPath);
            const key = deriveKey(methodPath, methodMeta.name);
            const dottedKey = classKey === 'index' ? key : `${classKey}.${key}`;

            this.#addDef(
                mergedPath,
                dottedKey,
                context,
                metadataOf(classMeta, methodMeta, apiDocsMetadata.of(source, methodKey)?.cachePolicy)
            );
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
