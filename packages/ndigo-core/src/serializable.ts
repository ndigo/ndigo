/**
 * JSON serialization contracts and the `serialize` helper.
 */
import { isNotPrimitive } from './primitive.js';
import { hasFunction } from './_guards.js';

/**
 * A value that can be represented in JSON.
 *
 * @example
 * ```ts
 * const v: JSONValue = { name: 'ndigo', count: 1 };
 * ```
 */
export type JSONValue = boolean | null | number | string | JSONObject | JSONArray;

/**
 * A JSON object value.
 *
 * @example
 * ```ts
 * const obj: JSONObject = { name: 'ndigo', count: 1 };
 * ```
 */
export interface JSONObject extends Record<string, JSONValue> {}

/**
 * A JSON array value.
 *
 * @example
 * ```ts
 * const arr: JSONArray = [1, 2, 3];
 * ```
 */
export interface JSONArray extends Array<JSONValue> {}

/**
 * A value that can safely be converted to a string or JSON payload.
 *
 * @example
 * ```ts
 * class User implements Serializable {
 *     toString() { return 'User'; }
 *     toJSON() { return { name: 'ndigo' }; }
 * }
 * ```
 */
export interface Serializable {
    /** Returns a string representation of the value. */
    toString(): string;
    /** Returns a JSON-safe representation of the value. */
    toJSON?(): JSONValue;
}

/**
 * A value that can be serialized to JSON directly or through a `Serializable` contract.
 *
 * @example
 * ```ts
 * const v: serializable = new Date();
 * ```
 */
export type serializable = JSONValue | Serializable;

const { isArray } = Array,
    { parse, stringify } = JSON,
    hasToJSON = hasFunction('toJSON'),
    hasToString = hasFunction('toString'),
    isNotArray = (value: unknown) => !isArray(value),
    // Prototype-strict like `equates`: class instances and Array subclasses
    // lose their prototype in a JSON round trip, so they do not come back
    // unchanged. Null-prototype records are the deliberate exception — Node's
    // HTTP/2 compat headers and this framework's query codecs build them,
    // they carry no behavior to lose, and rejecting them would turn ordinary
    // data into non-JSON.
    _jsonEqual = (roundTripped: unknown, value: unknown): boolean => {
        if (roundTripped === value) return true;
        if (roundTripped === null || value === null) return false;
        if (typeof roundTripped !== 'object' || typeof value !== 'object') return false;
        if (isArray(roundTripped) !== isArray(value)) return false;
        if (isArray(value)) {
            if (Object.getPrototypeOf(value) !== Array.prototype) return false;
        } else {
            const prototype = Object.getPrototypeOf(value);
            if (prototype !== Object.prototype && prototype !== null) return false;
        }
        const left = roundTripped as Record<string, unknown>,
            right = value as Record<string, unknown>,
            leftKeys = Object.keys(left),
            rightKeys = Object.keys(right);
        if (leftKeys.length !== rightKeys.length) return false;
        return leftKeys.every((key) => Object.hasOwn(right, key) && _jsonEqual(left[key], right[key]));
    },
    // `JSON.stringify` throws on cyclic structures and BigInt; a value that
    // cannot survive a JSON round trip is simply not a JSON value, so the
    // throw is folded into `false` rather than escaping the predicate.
    _jsonRoundTrips = (value: unknown): boolean => {
        try {
            return _jsonEqual(parse(stringify(value)), value);
        } catch {
            return false;
        }
    };

/**
 * Tests whether a value is a JSON array.
 *
 * @param value - Value to test.
 * @returns `true` when the value is an array that survives a JSON round trip unchanged, prototype included.
 */
export const isJSONArray = (value: unknown): value is JSONArray => isArray(value) && _jsonRoundTrips(value);

/**
 * Tests whether a value is a JSON object.
 *
 * Class instances are not JSON objects: their prototype does not survive a
 * JSON round trip, so the value does not come back unchanged. Null-prototype
 * records are accepted — they are prototype-pollution-safe maps (Node's
 * HTTP/2 compat headers use them) whose data round-trips intact.
 *
 * @param value - Value to test.
 * @returns `true` when the value is a non-primitive, non-array object that survives a JSON round trip unchanged, prototype included.
 */
export const isJSONObject = (value: unknown): value is JSONObject =>
    isNotPrimitive(value) && isNotArray(value) && _jsonRoundTrips(value);

/**
 * Tests whether a value is directly representable in JSON.
 *
 * @param value - Value to test.
 * @returns `true` for JSON primitives, arrays, objects, and `null`; class instances are not JSON values because their prototype does not survive the round trip.
 */
export const isJSONValue = (value: unknown): value is JSONValue => {
    switch (typeof value) {
        case 'boolean':
        case 'number':
        case 'string':
            return true;
        case 'object':
            return value === null || _jsonRoundTrips(value);
        default:
            return false;
    }
};

/**
 * Tests whether a value can be serialized using the `Serializable` contract.
 *
 * @param value - Value to test.
 * @returns `true` when the value is already JSON-compatible or exposes `toJSON()`/`toString()`.
 */
export const likeSerializable = (value: unknown) => isJSONValue(value) || hasToJSON(value) || hasToString(value);

/**
 * Converts an arbitrary value into a JSON-safe representation.
 *
 * @param value - Value to serialize.
 * @returns A JSON-compatible value derived from the best available serialization strategy.
 *
 * @example
 * ```ts
 * serialize({ when: new Date('2026-01-01T00:00:00Z') }); // { when: '2026-01-01T00:00:00.000Z' }
 * ```
 */
export const serialize = (value: unknown): JSONValue => {
    // `hasToJSON`/`hasToString` already established the shape; cast past the boolean predicate.
    if (hasToJSON(value)) return (value as { toJSON(): JSONValue }).toJSON();
    if (isJSONValue(value)) return value;
    // Arrays are recursed element-wise *before* the `toString` check — arrays
    // expose `toString`, so checking it first made this branch dead and
    // flattened any non-JSON array into its `"a,b"` string form.
    if (isArray(value)) return value.map((v) => serialize(v));
    if (hasToString(value)) return (value as { toString(): string }).toString();
    return { ...(value as object) } as JSONValue;
};

/**
 * * Developer Notes
 * ? As ndigo-parser continues to develop, should this move to that package?
 */
