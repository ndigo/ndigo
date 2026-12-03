/**
 * Own-property-safe object merging for request-derived values.
 */

/**
 * Key names that change an object's prototype chain when assigned: a
 * `__proto__` key takes the inherited setter (or — on `Object.create(null)`
 * maps — creates a real own key that later reads resolve through), while
 * `constructor` reaches the owning function whose `prototype` is writable on
 * function-based targets. Request bodies reach these as property names, so
 * every merge helper shares one denylist.
 */
const UNSAFE_MERGE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Copies the source's own enumerable properties onto `target`, skipping keys
 * that could mutate the target's prototype chain.
 *
 * `Object.assign` would apply a parsed `{"__proto__": {...}}` through the
 * inherited setter and swap the target's prototype — the multipart request-part
 * resolver hits exactly that with attacker-controlled JSON. Own-key iteration
 * (rather than `in`) also refuses a real own `__proto__` key on
 * null-prototype maps.
 *
 * @param target - The object to merge into.
 * @param source - The object to copy from (request-derived data).
 * @returns The target.
 *
 * @example
 * ```ts
 * import { mergeOwnProperties } from '@ndigo/core';
 *
 * const target = { name: '' };
 * mergeOwnProperties(target, JSON.parse('{"__proto__": {"isAdmin": true}}'));
 *
 * console.log(Object.getPrototypeOf(target)); // Object.prototype
 * console.log(target); // { name: '' }
 * ```
 */
export function mergeOwnProperties<T extends object>(target: T, source: object): T {
    for (const key of Object.keys(source)) {
        if (UNSAFE_MERGE_KEYS.has(key)) {
            continue;
        }
        (target as Record<string, unknown>)[key] = (source as Record<string, unknown>)[key];
    }
    return target;
}
