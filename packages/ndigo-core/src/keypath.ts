/**
 * Read and write helpers for parsed keypaths.
 */
import { KeypathToken } from './keypath-converter.js';

/**
 * Key names that reach the prototype chain and must never be written through
 * a data-driven keypath: `__proto__` swaps the target's prototype,
 * `constructor` reaches the owning function (whose `prototype` is mutable on
 * function-based targets), and `prototype` mutates a constructor. DataBinder
 * feeds these from request bodies, so every consumer shares one denylist.
 */
const UNSAFE_KEYPATH_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Reads the value at `tokens` in `obj`, returning `undefined` when the path
 * is absent or leaves the object graph.
 *
 * @param tokens - The parsed keypath tokens.
 * @param obj - The root object to read from.
 * @returns The value at the path, or `undefined`.
 *
 * @example
 * ```ts
 * getPath(['user', 'name'], { user: { name: 'ndigo' } }); // 'ndigo'
 * ```
 */
export function getPath(tokens: KeypathToken[], obj: unknown): unknown {
    let value: unknown = obj;
    for (const token of tokens) {
        if (value === null || typeof value !== 'object') {
            return undefined;
        }
        value = (value as Record<PropertyKey, unknown>)[token];
    }
    return value;
}

/**
 * Returns whether every token in `tokens` is safe to write: no segment may
 * name `__proto__`, `prototype`, or `constructor` (string form), and numeric
 * tokens must be non-negative integers.
 *
 * @param tokens - The parsed keypath tokens.
 * @returns Whether the path is safe for `setPath`.
 *
 * @example
 * ```ts
 * isSafeKeypath(['user', 'name']); // true
 * isSafeKeypath(['__proto__', 'x']); // false
 * ```
 */
export function isSafeKeypath(tokens: KeypathToken[]): boolean {
    return tokens.every((token) =>
        typeof token === 'number' ? Number.isInteger(token) && token >= 0 : !UNSAFE_KEYPATH_KEYS.has(token)
    );
}

/**
 * Sets `value` at `tokens` in `obj`, preserving class-instance prototypes
 * (mutating in place) and using immutable spread for plain and null-prototype
 * objects. Returns the (possibly new) root object, or `obj` unchanged when the
 * path is unsafe (see `isSafeKeypath`).
 *
 * An empty token list replaces the root: `setPath([], value, obj)` returns
 * `value`.
 *
 * @param tokens - The parsed keypath tokens.
 * @param value - The value to set.
 * @param obj - The root object to update.
 * @returns The updated root object.
 *
 * @example
 * ```ts
 * setPath(['user', 'name'], 'ndigo', { user: { name: 'old' } });
 * ```
 */
export function setPath(tokens: KeypathToken[], value: unknown, obj: unknown): unknown {
    if (tokens.length === 0) return value;
    // A keypath is request input (DataBinder binds body keys); a segment named
    // `__proto__`/`prototype`/`constructor` would mutate the target's
    // prototype chain or the owning constructor, so the write is refused and
    // the root returned unchanged.
    if (!isSafeKeypath(tokens)) return obj;
    const head = tokens[0];
    const tail = tokens.slice(1);
    const current = (obj as Record<PropertyKey, unknown> | undefined)?.[head];
    const updatedChild = setPath(
        tail,
        value,
        tail.length > 0 && typeof tail[0] === 'number' ? (Array.isArray(current) ? current : []) : (current ?? {})
    );
    if (typeof head === 'number') {
        const arr = Array.isArray(obj) ? [...(obj as unknown[])] : [];
        arr[head] = updatedChild;
        return arr;
    }
    // Class instances (whole-source binding into a DTO target) keep their
    // prototype and identity: spread would flatten the instance into a plain
    // object and break `instanceof`. Plain and null-prototype objects keep the
    // immutable spread semantics.
    const proto = Object.getPrototypeOf(obj);
    if (proto === Object.prototype || proto === null) {
        return { ...(obj as object), [head]: updatedChild };
    }
    (obj as Record<PropertyKey, unknown>)[head] = updatedChild;
    return obj;
}
