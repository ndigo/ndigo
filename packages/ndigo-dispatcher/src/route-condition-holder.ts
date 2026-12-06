/**
 * A single wrapped route condition holder.
 */

import { Route } from '@ndigo/router';
import type { RouteCondition } from './abstract-route-condition';
import { AbstractRouteCondition } from './abstract-route-condition';

const { defineProperty } = Reflect;

/**
 * Supports "name=value" style expressions.
 *
 * @see {@link ParamExpression}
 */

/**
 * A base class for {@link RouteCondition|RouteCondition} types.
 */

/**
 * The discrete items a route condition is composed of, e.g. URL patterns, param expressions, etc.
 *
 * @example
 * ```ts
 * import { HTTPMethodCondition, RouteConditionHolder } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * const holder = new RouteConditionHolder(new HTTPMethodCondition('POST'));
 *
 * console.log(holder.match({ method: 'GET' } as unknown as Route)); // null
 * console.log(holder.match({ method: 'POST' } as unknown as Route) !== null); // true
 * ```
 */
export class RouteConditionHolder extends AbstractRouteCondition<RouteConditionHolder> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RouteConditionHolder".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RouteConditionHolder]"
     */
    get [Symbol.toStringTag](): string {
        return 'RouteConditionHolder';
    }

    /**
     * Wrapped condition, when present.
     */
    readonly condition!: RouteCondition;

    /** The wrapped condition parts. */
    get content(): RouteCondition[] {
        return this.condition ? [this.condition] : [];
    }

    /** The separator used when rendering. */
    get infix(): string {
        return ' ';
    }

    /**
     * Create a holder for an optional condition.
     *
     * @param routeCondition - The wrapped condition, if any.
     */
    constructor(routeCondition: RouteCondition | null = null) {
        super();
        defineProperty(this, 'condition', {
            value: routeCondition,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Combine the route conditions held by the two RouteConditionHolder instances after making sure the conditions are of the same type. Or if one holder is empty, the other holder is returned.
     */
    /**
     * Merge two holders, preserving empty holders when possible.
     *
     * @param other - The holder to merge with.
     * @returns A merged holder.
     */
    merge(other: RouteConditionHolder): RouteConditionHolder {
        if (!this.condition && !other.condition) {
            return this;
        } else if (!this.condition) {
            return other;
        } else if (!other.condition) {
            return this;
        } else {
            const combined = this.condition.merge(other.condition);
            // merge returns the same concrete condition type this holder wraps;
            // the RouteCondition<unknown> interface is widened only here.
            return new RouteConditionHolder(combined as RouteCondition);
        }
    }

    /**
     * Return a holder for the wrapped condition when it matches the route.
     *
     * @param route - The current route.
     * @returns A matching holder, or `null`.
     */
    match(route: Route): RouteConditionHolder | null {
        if (!this.condition) {
            return this;
        }
        // A matching condition is the same concrete type this holder wraps;
        // the RouteCondition<unknown> interface is widened only here.
        const match = this.condition.match(route) as RouteCondition | null;
        return match ? new RouteConditionHolder(match) : null;
    }

    /**
     * Compare two holders by comparing their wrapped conditions.
     *
     * @param value - The holder to compare.
     * @param route - The route used to break ties, if needed.
     * @returns A comparison result.
     */
    compareTo(value: RouteConditionHolder, route?: Route): number {
        if (!this.condition && !value.condition) {
            return 0;
        } else if (!this.condition) {
            return 1;
        } else if (!value.condition) {
            return -1;
        } else {
            return this.condition.compareTo(value.condition, route);
        }
    }
}
