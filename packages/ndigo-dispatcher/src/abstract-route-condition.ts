/**
 * Route condition contracts and base class.
 */

import { Serializable, Equatable, JSONValue, ResultMatcher } from '@ndigo/core';
import { like } from '@ndigo/util/types';
import { Route } from '@ndigo/router';

/**
 * Contract for route matching conditions.
 *
 * @example
 * ```ts
 * const condition: RouteCondition = { matches: (route) => true };
 * ```
 */
export interface RouteCondition<T = unknown> extends ResultMatcher<Route, T> {
    /**
     * Merge this condition with another condition of the same type.
     *
     * @param value - The condition to merge with.
     * @returns The merged condition.
     */
    merge(value: T): T;

    /**
     * Return the condition that matches a route, or `null` when no match exists.
     *
     * @param route - The current route.
     * @returns A matching condition instance or `null`.
     */
    match(route: Route): T | null;

    /**
     * Compare this condition with another condition.
     *
     * @param value - The condition to compare against.
     * @param route - The route used to break ties, if needed.
     * @returns A comparison result compatible with `Array.prototype.sort`.
     */
    compareTo(value: T, route?: Route): number;
}

/**
 * Tests whether a value behaves like a {@link RouteCondition|RouteCondition}.
 *
 * @param value - The value to test.
 * @returns `true` when the value is a RouteCondition.
 */
export const likeRouteCondition = like({ merge: Function, match: Function }) as (
    value: unknown
) => value is RouteCondition;

/**
 * Base class for route conditions built from one or more parsed expressions.
 *
 * @example
 * ```ts
 * import { AbstractRouteCondition } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * class AnyCondition extends AbstractRouteCondition<AnyCondition> {
 *     readonly content = ['any'];
 *     readonly infix = ' ';
 *     merge(_other: AnyCondition): AnyCondition { return this; }
 *     match(_route: Route): AnyCondition { return this; }
 *     compareTo(_value: AnyCondition): number { return 0; }
 * }
 *
 * const condition = new AnyCondition();
 * console.log(condition.match({} as Route) === condition); // true
 * console.log(condition.toString()); // '[any]'
 * ```
 */
export abstract class AbstractRouteCondition<T extends AbstractRouteCondition<T>>
    implements Equatable, RouteCondition<T>, Serializable
{
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractRouteCondition".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractRouteCondition]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractRouteCondition';
    }

    /**
     * Whether this condition contains no content.
     */
    get isEmpty(): boolean {
        return this.content.length === 0;
    }

    /** The condition's constituent parts. */
    abstract content: unknown[];
    /** The separator used when rendering the parts. */
    abstract infix: string;

    /**
     * Compare this condition to another value.
     *
     * @param value - The value to compare.
     * @returns `true` when both conditions are equivalent.
     */
    equals(value: unknown): boolean {
        if (this === value) {
            return true;
        }
        if (typeof value !== 'object' || value === null || this.constructor !== value.constructor) {
            return false;
        }
        return this.toString() === value.toString();
    }

    /**
     * Serialize the condition to JSON.
     *
     * @returns The string form of the condition.
     */
    toJSON(): JSONValue {
        return this.toString();
    }

    /**
     * Convert the condition to its textual form.
     *
     * @returns The condition string.
     */
    toString(): string {
        return `[${this.content.join(this.infix)}]`;
    }

    /**
     * Merges this condition with another.
     *
     * @param other - The condition to merge with.
     * @returns The merged condition.
     */
    abstract merge(other: T): T;

    /**
     * Matches the condition against a route.
     *
     * @param route - The route to match.
     * @returns The matching condition, or `null`.
     */
    abstract match(route: Route): T | null;

    /**
     * Compares this condition with another.
     *
     * @param value - The condition to compare.
     * @param route - Optional tie-breaking route.
     * @returns The comparison result.
     */
    abstract compareTo(value: T, route?: Route): number;
}
