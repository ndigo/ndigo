/**
 * Comparison contracts: `Comparable`, `Comparator`, and combinators for ordering values.
 *
 * Provides `Comparable`/`StringComparable` contracts, a `Comparator` type, and
 * combinators (`chainComparisons`, `compareBy`, `invertComparison`) for
 * building multi-key and reversed orderings.
 *
 * @example
 * ```ts
 * const byName = compareBy((u: { name: string }) => u.name);
 * const users = [{ name: 'b' }, { name: 'a' }].sort(byName);
 * ```
 */
import { like } from '@ndigo/util';

/**
 * A function that compares two values for order. Returns a negative integer, zero, or a positive integer
 * as the first argument is less than, equal to, or greater than the second.
 * @typeParam T - The type of values being compared.
 * @param value1 - The first value to compare.
 * @param value2 - The second value to compare.
 * @returns A negative integer, zero, or a positive integer as the first argument is less than, equal to, or greater than the second.
 *
 * @example
 * ```ts
 * const cmp: comparison<number> = (a, b) => a - b;
 * ```
 */
export type comparison<T> = (value1: T, value2: T) => number;

/**
 * A function that evaluates a condition between two values, returning a boolean.
 * @typeParam T - The type of values being evaluated.
 * @param value1 - The first value.
 * @param value2 - The second value.
 * @returns `true` if the condition is met, `false` otherwise.
 *
 * @example
 * ```ts
 * const pred: predicate<number> = (a, b) => a > b;
 * ```
 */
export type predicate<T> = (value1: T, value2: T) => boolean;

/**
 * Interface for objects that can be compared to another object of the same type.
 * @typeParam T - The type of the object being compared.
 *
 * @example
 * ```ts
 * class Version implements Comparable<Version> {
 *     compare(other: Version): number { return this.value - other.value; }
 * }
 * ```
 */
export interface Comparable<T> {
    /**
     * Compares this object with the specified object for order. Returns a negative integer, zero, or a positive integer
     * as this object is less than, equal to, or greater than the specified object.
     * @param value - The object to be compared.
     * @returns A negative integer, zero, or a positive integer as this object is less than, equal to, or greater than the specified object.
     */
    compareTo(value: T): number;
}

/**
 * Interface for string-based objects that can be compared to another object of the same type, with case-insensitive comparison.
 * @typeParam T - The type of the string-based object being compared.
 *
 * @example
 * ```ts
 * class Name implements StringComparable<Name> {
 *     compareIgnoreCase(other: Name): number { return this.value.localeCompare(other.value, undefined, { sensitivity: 'base' }); }
 * }
 * ```
 */
export interface StringComparable<T> extends Comparable<T> {
    /**
     * Compares this string-based object with the specified string-based object for order, ignoring case.
     * Returns a negative integer, zero, or a positive integer as this object is less than, equal to, or greater than the specified object.
     * @param value - The object to be compared.
     * @returns A negative integer, zero, or a positive integer as this object is less than, equal to, or greater than the specified object.
     */
    compareToIgnoreCase(value: T): number;
}

/**
 * Interface for objects that can compare two values of a specific type.
 * @typeParam T - The type of values being compared.
 *
 * @example
 * ```ts
 * const cmp: Comparator<number> = { compare: (a, b) => a - b };
 * [3, 1, 2].sort(cmp.compare);
 * ```
 */
export interface Comparator<T> {
    /**
     * Compares its two arguments for order. Returns a negative integer, zero, or a positive integer
     * as the first argument is less than, equal to, or greater than the second.
     * @param value1 - The first value to compare.
     * @param value2 - The second value to compare.
     * @returns A negative integer, zero, or a positive integer as the first argument is less than, equal to, or greater than the second.
     */
    compare: comparison<T>;
}

const { defineProperty } = Reflect,
    naturalPredicate = <T>(value1: T, value2: T): boolean => value1 < value2,
    _comparator =
        <T>(pred: predicate<T>): comparison<T> =>
        (a: T, b: T): number =>
            pred(a, b) ? -1 : pred(b, a) ? 1 : 0;

/**
 * Base comparator storing a readonly context string for pattern-ordering strategies.
 *
 * @example
 * ```ts
 * import { AbstractValueComparator } from '@ndigo/core';
 *
 * class NameComparator extends AbstractValueComparator {
 *     compare(a: string, b: string): number {
 *         return a.localeCompare(b);
 *     }
 * }
 *
 * const comparator = new NameComparator('user');
 *
 * console.log(comparator.compare('alice', 'bob')); // -1
 * console.log(comparator.compare('bob', 'bob'));   // 0
 * ```
 */
export abstract class AbstractValueComparator implements Comparator<string> {
    /**
     * The string value being compared.
     */
    readonly value!: string;

    /**
     * The string tag for this class.
     */
    get [Symbol.toStringTag](): string {
        return 'ValueComparator';
    }

    /**
     * Creates an instance of AbstractValueComparator.
     * @param value - The string value to be used for comparison.
     */
    constructor(value: string) {
        defineProperty(this, 'value', {
            value: value,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Compares two string patterns. This method must be implemented by subclasses.
     * @param pattern1 - The first string pattern.
     * @param pattern2 - The second string pattern.
     * @returns A negative integer, zero, or a positive integer as the first pattern is less than, equal to, or greater than the second.
     */
    abstract compare(pattern1: string, pattern2: string): number;
}

/**
 * Type guard to check if a value implements the `Comparable` interface.
 * @param value - The value to check.
 * @returns `true` if the value is `Comparable`, `false` otherwise.
 */
export const likeComparable = like({ compareTo: Function }) as (value: unknown) => value is Comparable<unknown>;

/**
 * Type guard to check if a value implements the `Comparator` interface.
 * @param value - The value to check.
 * @returns `true` if the value is `Comparator`, `false` otherwise.
 */
export const likeComparator = like({ compare: Function }) as (value: unknown) => value is Comparator<unknown>;

/**
 * A comparison function that uses natural ordering (less than operator).
 * @typeParam T - The type of values being compared.
 * @param value1 - The first value.
 * @param value2 - The second value.
 * @returns A negative integer, zero, or a positive integer as the first argument is less than, equal to, or greater than the second.
 */
export const naturalComparison = _comparator(naturalPredicate);

/**
 * Inverts the order of a given comparison function.
 * @typeParam T - The type of values being compared.
 * @param compare - The comparison function to invert.
 * @returns A new comparison function with inverted order.
 */
export const invertComparison =
    <T>(compare: comparison<T>): comparison<T> =>
    (value1: T, value2: T) =>
        -compare(value1, value2);

/**
 * Compares values using their Comparable ordering, without coercing them.
 */
export const comparableComparison = <T extends Comparable<T>>(a: T, b: T): number => a.compareTo(b);

/**
 * Creates a comparison for a selected key using an explicit key ordering.
 */
export const compareBy =
    <T, K>(select: (value: T) => K, compare: comparison<K>): comparison<T> =>
    (a: T, b: T): number =>
        compare(select(a), select(b));

/**
 * Applies comparisons in order, returning the first nonzero result.
 * Returns zero when every comparison ties, including an empty chain.
 *
 * @example
 * ```ts
 * items.sort(chainComparisons(compareBy((x) => x.name, stringComparator.compare)));
 * ```
 */
export const chainComparisons =
    <T>(...comparisons: comparison<T>[]): comparison<T> =>
    (a: T, b: T): number => {
        const length = comparisons.length;
        for (let index = 0; index < length; index++) {
            const result = comparisons[index](a, b);
            if (result !== 0) {
                return result;
            }
        }
        return 0;
    };

/**
 * A comparator that uses a predicate function to determine order.
 * @typeParam T - The type of values being compared.
 */
class PredicateComparator<T> implements Comparator<T> {
    /**
     * The string tag for this class.
     */
    get [Symbol.toStringTag](): string {
        return 'PredicateComparator';
    }

    /**
     * The comparison function used by this comparator.
     */
    compare!: comparison<T>;

    /**
     * Creates an instance of PredicateComparator.
     * @param pred - The predicate function to use for comparison.
     */
    constructor(pred: predicate<T>) {
        defineProperty(this, 'compare', {
            value: _comparator<T>(pred),
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }
}

/**
 * A comparator that uses natural ordering for comparison.
 * @typeParam T - The type of values being compared.
 */
class NaturalComparator<T> extends PredicateComparator<T> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NaturalComparator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NaturalComparator]"
     */
    get [Symbol.toStringTag](): string {
        return 'NaturalComparator';
    }

    /**
     * Creates an instance of NaturalComparator.
     */
    constructor() {
        super(naturalPredicate);
    }
}

/**
 * A comparator for `number` objects.
 *
 * @example
 * ```ts
 * import { NumberComparator } from '@ndigo/core';
 *
 * const comparator = new NumberComparator();
 *
 * console.log(comparator.compare(2, 10));  // -1 — numeric, not lexical
 * console.log(comparator.compare(10, 10)); // 0
 * console.log([3, 1, 2].sort((a, b) => comparator.compare(a, b))); // [1, 2, 3]
 * ```
 */
export class NumberComparator extends NaturalComparator<number> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NumberComparator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NumberComparator]"
     */
    get [Symbol.toStringTag](): string {
        return 'NumberComparator';
    }
}

/**
 * A comparator for `string` objects, with a method for case-insensitive comparison.
 *
 * @example
 * ```ts
 * import { StringComparator } from '@ndigo/core';
 *
 * const comparator = new StringComparator();
 *
 * console.log(comparator.compare('apple', 'banana'));          // -1
 * console.log(comparator.compareIgnoreCase('Apple', 'apple')); // 0
 * ```
 */
export class StringComparator extends NaturalComparator<string> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "StringComparator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object StringComparator]"
     */
    get [Symbol.toStringTag](): string {
        return 'StringComparator';
    }

    /**
     * Compares two strings ignoring case.
     * @param value1 - The first string.
     * @param value2 - The second string.
     * @returns A negative integer, zero, or a positive integer as the first string is less than, equal to, or greater than the second (case-insensitive).
     */
    compareIgnoreCase(value1: string, value2: string): number {
        const result =
            typeof value1 === 'string' &&
            typeof value2 === 'string' &&
            this.compare(value1.toLowerCase(), value2.toLowerCase());
        return typeof result === 'number' ? result : 0;
    }
}

/**
 * A `Comparator` instance for `number` objects.
 */
export const numberComparator = new NumberComparator();

/**
 * A `Comparator` instance for `string` objects.
 */
export const stringComparator = new StringComparator();
