/**
 * Parsed name/value expression contracts and base class.
 */

import { Serializable, JSONValue, Matchable } from '@ndigo/core';
import { Route } from '@ndigo/router';

/**
 * Describes a parsed name/value expression.
 *
 * @example
 * ```ts
 * const expression: NameValueExpression<string> = { isNegated: false, name: 'filter', value: 'all' };
 * ```
 */
export interface NameValueExpression<T> {
    /** Whether the expression is negated (`!`). */
    isNegated: boolean;
    /** The expression name. */
    name: string;
    /** The parsed value, when the expression has `=`. */
    value?: T;
}

const { defineProperty } = Reflect;

/**
 * Base class for parsed name/value expressions.
 *
 * @example
 * ```ts
 * import { AbstractNameValueExpression } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * class FeatureExpression extends AbstractNameValueExpression<string> {
 *     readonly isCaseSensitiveName = true;
 *     matchName(): boolean { return true; }
 *     matchValue(): boolean { return true; }
 *     parseValue(value: string): string { return value; }
 * }
 *
 * console.log(new FeatureExpression('featured').match({} as Route)); // true
 * ```
 */
export abstract class AbstractNameValueExpression<T> implements NameValueExpression<T>, Serializable, Matchable<Route> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractNameValueExpression".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractNameValueExpression]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractNameValueExpression';
    }

    /** Whether the expression is negated (`!`). */
    readonly isNegated!: boolean;
    /** The expression name. */
    readonly name!: string;
    /** The parsed value, when present. */
    readonly value?: T;

    /** Whether the name comparison is case-sensitive. */
    abstract readonly isCaseSensitiveName: boolean;

    /**
     * Parse a name/value expression.
     *
     * @param expression - The expression to parse.
     */
    constructor(expression: string) {
        const index = expression.indexOf('=');
        if (index === -1) {
            defineProperty(this, 'isNegated', {
                value: expression.startsWith('!'),
                configurable: true,
                enumerable: false,
                writable: false,
            });
            defineProperty(this, 'name', {
                value: this.isNegated ? expression.substring(1) : expression,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        } else {
            // Both spellings negate: `name!=value` (bang before `=`) and
            // `!name=value` (leading bang), the latter matching the
            // no-value branch's `!name` handling.
            const negatedBeforeEquals = index > 0 && expression[index - 1] === '!',
                leadingBang = expression.startsWith('!');
            defineProperty(this, 'isNegated', {
                value: negatedBeforeEquals || leadingBang,
                configurable: true,
                enumerable: false,
                writable: false,
            });
            defineProperty(this, 'name', {
                value: expression.substring(leadingBang ? 1 : 0, negatedBeforeEquals ? index - 1 : index),
                configurable: true,
                enumerable: false,
                writable: false,
            });
            defineProperty(this, 'value', {
                value: this.parseValue(expression.substring(index + 1)),
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    }

    /**
     * Determine whether this expression matches the given route.
     *
     * A `name` expression (no `=`) matches on the name alone; a `name=`
     * expression — including the empty value — matches on value. The branch
     * uses `!== undefined` rather than truthiness so `name=` is not silently
     * treated as a name-only expression (which would accept any route
     * carrying the name, whatever its value).
     *
     * @param route - The current route.
     * @returns `true` when the expression matches.
     */
    match(route: Route): boolean {
        const isMatch = this.value !== void 0 ? this.matchValue(route) : this.matchName(route);
        return this.isNegated !== isMatch;
    }

    /**
     * Implements {@link Matchable}: equivalent to {@link match}. Gives the
     * matcher family (`RouteDefinition`, `PathRoute`, …) a single name
     * (MTC-1).
     *
     * @param value - The route to test.
     * @returns `true` when this expression matches the route.
     */
    matches(value: Route): boolean {
        return this.match(value);
    }

    /**
     * Serialize the expression to JSON.
     *
     * @returns The string form of the expression.
     */
    toJSON(): JSONValue {
        return this.toString();
    }

    /**
     * Convert the expression to its textual form.
     *
     * @returns The expression string.
     */
    toString(): string {
        const negate = this.isNegated ? '!' : '';
        return this.value !== void 0 ? `${this.name}${negate}=${this.value}` : `${negate}${this.name}`;
    }

    /**
     * Whether the route matches the expression name.
     *
     * @param route - The current route.
     * @returns Whether the name matches.
     */
    abstract matchName(route: Route): boolean;
    /**
     * Whether the route matches the expression value.
     *
     * @param route - The current route.
     * @returns Whether the value matches.
     */
    abstract matchValue(route: Route): boolean;
    /**
     * Parses the value side of the expression.
     *
     * @param valueExpression - The raw value text.
     * @returns The parsed value.
     */
    abstract parseValue(valueExpression: string): T;
}
