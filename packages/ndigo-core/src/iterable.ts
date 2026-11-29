/**
 * Entry iterators and `Iterable`-related type helpers.
 */
import { isNil } from '@ndigo/util/types';
import { hasFunction } from './_guards.js';

/**
 * Extracts the key type from a Map-like value.
 * @typeParam Value - The Map-like value type.
 *
 * @example
 * ```ts
 * const key: MapKey<Map<string, number>> = 'userId';
 * ```
 */
export type MapKey<Value> = Value extends Map<infer KeyType, unknown> ? KeyType : unknown;

/**
 * Extracts the value type from a Map-like value.
 * @typeParam Value - The Map-like value type.
 *
 * @example
 * ```ts
 * const value: MapValue<Map<string, number>> = 42;
 * ```
 */
export type MapValue<Value> = Value extends Map<unknown, infer ValueType> ? ValueType : unknown;

/**
 * Represents an array of entries for an array-like value, where each entry is `[index, value]`.
 * @typeParam Value - The array-like value type.
 *
 * @example
 * ```ts
 * const entries: ArrayEntries<{ id: string }> = [[0, 'a']];
 * ```
 */
export type ArrayEntries<Value extends readonly unknown[]> = Array<ArrayEntry<Value>>;

/**
 * Represents an array of entries for a Map-like value, where each entry is `[key, value]`.
 * @typeParam Value - The Map-like value type.
 *
 * @example
 * ```ts
 * const entries: MapEntries<{ id: string }> = [['id', 'a']];
 * ```
 */
export type MapEntries<Value> = Array<MapEntry<Value>>;

/**
 * Represents an array of entries for an object-like value, where each entry is `[key, value]`.
 * @typeParam Value - The object-like value type.
 *
 * @example
 * ```ts
 * const entries: ObjectEntries<{ id: string }> = [['id', 'a']];
 * ```
 */
export type ObjectEntries<Value> = Array<ObjectEntry<Value>>;

/**
 * Represents an array of entries for a Set-like value, where each entry is `[value, value]`.
 * @typeParam Value - The Set-like value type.
 *
 * @example
 * ```ts
 * const entries: SetEntries<Set<string>> = [['a', 'a']];
 * ```
 */
export type SetEntries<Value extends Set<unknown>> = Array<SetEntry<Value>>;

/**
 * Represents a single entry for an array-like value, where the entry is `[index, value]`.
 * @typeParam Value - The array-like value type.
 *
 * @example
 * ```ts
 * const entry: ArrayEntry<{ id: string }> = [0, 'a'];
 * ```
 */
export type ArrayEntry<Value extends readonly unknown[]> = [number, Value[number]];

/**
 * Represents a single entry for a Map-like value, where the entry is `[key, value]`.
 * @typeParam Value - The Map-like value type.
 *
 * @example
 * ```ts
 * const entry: MapEntry<{ id: string }> = ['id', 'a'];
 * ```
 */
export type MapEntry<Value> = [MapKey<Value>, MapValue<Value>];

/**
 * Represents a single entry for an object-like value, where the entry is `[key, value]`.
 * @typeParam Value - The object-like value type.
 *
 * @example
 * ```ts
 * const entry: ObjectEntry<{ id: string }> = ['id', 'a'];
 * ```
 */
export type ObjectEntry<Value> = [keyof Value, Value[keyof Value]];

/**
 * Represents a single entry for a Set-like value, where the entry is `[value, value]`.
 * @typeParam Value - The Set-like value type.
 *
 * @example
 * ```ts
 * const entry: SetEntry<Set<string>> = ['a', 'a'];
 * ```
 */
export type SetEntry<Value> = Value extends Set<infer ValueType> ? [ValueType, ValueType] : never;

/**
 * Represents a generic entry type, which can be an `ArrayEntry`, `MapEntry`, `ObjectEntry`, or `SetEntry`.
 * @typeParam Value - The original value type from which the entry is derived.
 *
 * @example
 * ```ts
 * const e: Entry<{ name: string }> = ['name', 'ndigo'];
 * ```
 */
export type Entry<Value> =
    Value extends Map<unknown, unknown>
        ? MapEntry<Value>
        : Value extends Set<unknown>
          ? SetEntry<Value>
          : Value extends unknown[]
            ? ArrayEntry<Value>
            : Value extends object
              ? ObjectEntry<Value>
              : never;

/**
 * Represents a generic collection of entries, which can be `MapEntries`, `SetEntries`, `ArrayEntries`, or `ObjectEntries`.
 * @typeParam Value - The original value type from which the entries are derived.
 *
 * @example
 * ```ts
 * const e: Entries<{ name: string }> = [['name', 'ndigo']];
 * ```
 */
export type Entries<Value> =
    Value extends Map<unknown, unknown>
        ? MapEntries<Value>
        : Value extends Set<unknown>
          ? SetEntries<Value>
          : Value extends unknown[]
            ? ArrayEntries<Value>
            : Value extends object
              ? ObjectEntries<Value>
              : never;

const { isArray } = Array,
    { entries } = Object,
    hasEntries = hasFunction('entries'),
    _invokeEntries = (obj: object): IterableIterator<unknown> =>
        (obj as { entries(): IterableIterator<[PropertyKey, unknown]> }).entries(),
    _entriesToIterator = (obj: object) => indexedIterator(entries(obj));

/**
 * Type guard to check if a value is an entry (a two-element array).
 * @param value - The value to be tested.
 * @returns `true` if the value is an entry, `false` otherwise.
 */
export const isEntry = (value: unknown): value is [unknown, unknown] => isArray(value) && value.length === 2;

/**
 * Type guard to check if a value is an array of entries.
 * @param value - The value to be tested.
 * @returns `true` if the value is an array of entries, `false` otherwise.
 */
export const isEntries = (value: unknown): value is [unknown, unknown][] =>
    isArray(value) && (value.length ? isEntry(value[0]) : true);

/**
 * Type guard to check if a value is iterable (has a `Symbol.iterator` method).
 * @param value - The value to be tested.
 * @returns `true` if the value is iterable, `false` otherwise.
 */
export const likeIterable = (value: unknown): value is Iterable<unknown> =>
    !isNil(value) && (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== undefined;

/**
 * An iterator for array-like objects, providing sequential access to elements by index.
 * @typeParam T - The type of elements in the indexed collection.
 *
 * @example
 * ```ts
 * import { IndexedIterator } from '@ndigo/core';
 *
 * const iterator = new IndexedIterator([10, 20, 30]);
 *
 * console.log([...iterator]); // [10, 20, 30]
 * ```
 */
export class IndexedIterator<T = unknown> implements IterableIterator<T> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "IndexedIterator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object IndexedIterator]"
     */
    get [Symbol.toStringTag](): string {
        return 'IndexedIterator';
    }

    #indexed: ArrayLike<T | undefined>;
    #index: number;

    /**
     * Returns the iterator itself, making this class compliant with the iterable protocol.
     * @returns The current `IndexedIterator` instance.
     */
    [Symbol.iterator](): IterableIterator<T> {
        return this;
    }

    /**
     * Creates an instance of IndexedIterator.
     * @param indexed - The array-like collection to iterate over.
     */
    constructor(indexed: ArrayLike<T | undefined>) {
        this.#indexed = indexed;
        this.#index = 0;
    }

    /**
     * Returns the next element in the iteration sequence.
     * @returns An `IteratorResult` object containing the next value and a `done` flag.
     */
    next(): IteratorResult<T> {
        while (this.#index < this.#indexed.length) {
            const value = this.#indexed[this.#index++];
            if (value !== undefined) {
                return { done: false, value };
            }
        }
        return { done: true } as IteratorResult<T>;
    }
}

/**
 * Creates a new `IndexedIterator` for an array-like collection.
 * @typeParam T - The type of elements in the indexed collection.
 * @param indexed - The array-like collection to iterate over.
 * @returns An `IterableIterator` for the provided collection.
 */
export const indexedIterator = <T = unknown>(indexed: ArrayLike<T | undefined>): IterableIterator<T> =>
    new IndexedIterator<T>(indexed);

/**
 * An iterator for the key-value pairs (entries) of an object or collection.
 * It can adapt to objects with an `entries()` method, or fall back to `Object.entries()`.
 * @typeParam T - The type of values in the entries.
 *
 * @example
 * ```ts
 * import { EntriesIterator } from '@ndigo/core';
 *
 * const iterator = new EntriesIterator({ a: 1, b: 2 });
 *
 * console.log([...iterator]); // [['a', 1], ['b', 2]]
 * ```
 */
export class EntriesIterator<T = unknown> implements IterableIterator<Entry<T>> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "EntriesIterator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object EntriesIterator]"
     */
    get [Symbol.toStringTag](): string {
        return 'EntriesIterator';
    }

    #iterator: Iterator<Entry<T>>;

    /**
     * Creates an instance of EntriesIterator.
     * @param target - The object or collection to iterate over its entries.
     */
    constructor(target: object) {
        this.#iterator = (hasEntries(target) ? _invokeEntries(target) : _entriesToIterator(target)) as Iterator<
            Entry<T>
        >;
    }

    /**
     * Returns the iterator itself, making this class compliant with the iterable protocol.
     * @returns The current `EntriesIterator` instance.
     */
    [Symbol.iterator](): IterableIterator<Entry<T>> {
        return this;
    }

    /**
     * Returns the next entry in the iteration sequence.
     * @returns An `IteratorResult` object containing the next entry and a `done` flag.
     */
    next(): IteratorResult<Entry<T>> {
        return this.#iterator.next();
    }
}

/**
 * Creates a new `EntriesIterator` for an object or collection.
 * @typeParam T - The type of values in the entries.
 * @param target - The object or collection to iterate over its entries.
 * @returns An `IterableIterator` for the entries of the provided target.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- the default type param feeds the distributive `Entry<T>` conditional; `unknown` resolves it to `never`, gutting the exported iterator's element type for callers that don't supply T.
export const entriesIterator = <T = any>(target: object): IterableIterator<Entry<T>> => new EntriesIterator<T>(target);
