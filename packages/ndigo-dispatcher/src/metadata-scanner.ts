/**
 * Decorator metadata scanning.
 */

import { MultiValueMap } from '@ndigo/collections';
import { getSymbolMetadata, metadataMembers, metadataOf } from '@ndigo/core';

const { getPrototypeOf } = Reflect;

const { defineProperty } = Reflect;

/**
 * ! Changing the "private" properties to truly private, i.e. prepending #, breaks the unit tests - JBR
 */

/**
 * Create a new MetadataScanner for a given target.
 *
 * **TC39 Decorator Migration Note:**
 * This class has been updated to work with TC39 Stage 3 decorators. It scans Symbol.metadata
 * on class constructors instead of using the legacy Reflect.getMetadata API.
 *
 * Metadata keys are expected to follow patterns like:
 * - `route:mapping` (class-level)
 * - `route:mapping:methodName` (method-level)
 * - `method:parameter:methodName` (method parameter info)
 *
 * @param target - - Class constructor, prototype, or instance
 *
 * @example
 * ```ts
 * import { MetadataScanner, requestMapping } from '@ndigo/dispatcher';
 *
 * class OrdersController {
 *     @requestMapping({ value: '/orders', method: 'GET' })
 *     list() {
 *         return [];
 *     }
 * }
 *
 * const scanner = new MetadataScanner(OrdersController.prototype as unknown as Record<string, unknown>);
 * console.log(scanner.get('route:mapping')); // [ 'list' ]
 * ```
 */
export class MetadataScanner {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MetadataScanner".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MetadataScanner]"
     */
    get [Symbol.toStringTag](): string {
        return 'MetadataScanner';
    }

    /**
     * Cached metadata lookups for the current target.
     */
    _cache: MultiValueMap<string, string>;

    /**
     * Target object whose metadata is being scanned.
     */
    _target!: Record<string, unknown>;

    /**
     * Create a scanner for a target object.
     *
     * @param target - The object, prototype, or constructor to scan.
     */
    constructor(target: Record<string, unknown> = {}) {
        this._cache = new MultiValueMap();

        defineProperty(this, '_target', {
            value: target,
            configurable: false,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Populate the cache from the target's metadata and return the matching entries.
     *
     * @param metadataKey - The metadata key to search for.
     * @returns The matching property names, or `undefined` when no metadata exists.
     */
    #primeCache(metadataKey: string): string[] | undefined {
        const target = this._target;
        const cache = this._cache;
        const symbolMetadata = getSymbolMetadata(target);

        if (!symbolMetadata) {
            return undefined;
        }

        // Collect the record's keys across the class hierarchy: a decorated
        // subclass's own record hides its base's keys from `Object.keys`,
        // which previously made inherited declarations undiscoverable.
        const recordKeys = new Set<string>();
        let carrier: unknown = typeof target === 'function' ? target : target?.constructor;
        while (carrier !== null && carrier !== undefined) {
            for (const key of Object.keys(metadataOf(carrier))) {
                recordKeys.add(key);
            }
            carrier = getPrototypeOf(carrier);
        }

        // Prime every base key at once. The grammar is `<key>[:<member>]`, so
        // a record key's base is everything up to its last segment;
        // `metadataMembers` resolves each base's members across the hierarchy,
        // replacing the pairwise prefix scan. A bare base key contributes the
        // class-level '' entry; member keys contribute their names.
        for (const fullKey of recordKeys) {
            const lastColonIndex = fullKey.lastIndexOf(':');
            const baseKey = lastColonIndex === -1 ? fullKey : fullKey.slice(0, lastColonIndex);

            if (cache.has(baseKey)) {
                continue;
            }
            if (recordKeys.has(baseKey)) {
                cache.add(baseKey, '');
            }
            for (const member of metadataMembers(target, baseKey)) {
                cache.add(baseKey, member);
            }
        }

        return cache.get(metadataKey);
    }

    /**
     * Get the property names of the target object that have the requested metadata.
     * @param metadataKey - - The metadata key pattern (e.g., 'route:mapping')
     * @returns The property names that have metadata, or undefined if none found.
     */
    /**
     * Get the property names that match a metadata key.
     *
     * @param metadataKey - The metadata key to query.
     * @returns The matching property names, or `undefined` when none are found.
     */
    get(metadataKey: string): string[] | undefined {
        const cache = this._cache;

        if (cache.size) {
            if (cache.has(metadataKey)) {
                return cache.get(metadataKey);
            }
            cache.clear();
        }
        return this.#primeCache(metadataKey);
    }

    /**
     * Clear the metadata cache for the target object.
     */
    /**
     * Clear all cached metadata lookups for this scanner.
     */
    clear(): void {
        this._cache.clear();
    }
}
