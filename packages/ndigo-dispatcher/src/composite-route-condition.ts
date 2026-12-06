/**
 * A logical conjunction of multiple route conditions.
 */

import { Route } from '@ndigo/router';
import type { RouteCondition } from './abstract-route-condition';
import { AbstractRouteCondition, likeRouteCondition } from './abstract-route-condition';
import { RouteConditionHolder } from './route-condition-holder';

const { defineProperty } = Reflect;

/**
 * Implements the {@link RouteCondition|RouteCondition} contract by delegating to multiple `RouteCondition` types and using a logical conjunction (' && ') to ensure all conditions match a given route.
 *
 * When `CompositeRouteCondition` instances are combined or compared they are expected to (a) contain the same number of conditions and (b) that conditions in the respective index are of the same type. It is acceptable to provide `null` conditions or no conditions at all to the constructor.
 *
 * @example
 * ```ts
 * import { CompositeRouteCondition, HTTPMethodCondition, PatternsRouteCondition } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * const condition = new CompositeRouteCondition(
 *     new PatternsRouteCondition('/orders/**'),
 *     new HTTPMethodCondition('GET')
 * );
 *
 * const route = { path: '/orders/42', method: 'GET' } as unknown as Route;
 * console.log(condition.match(route) !== null); // true
 * console.log(condition.match({ path: '/orders/42', method: 'POST' } as unknown as Route)); // null
 * ```
 */
export class CompositeRouteCondition extends AbstractRouteCondition<CompositeRouteCondition> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CompositeRouteCondition".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CompositeRouteCondition]"
     */
    get [Symbol.toStringTag](): string {
        return 'CompositeRouteCondition';
    }

    /** The conjunction separator. */
    get infix(): string {
        return ' && ';
    }

    /** Whether the composite has no conditions. */
    get isEmpty(): boolean {
        return this.length === 0;
    }

    /** The number of conditions. */
    get length(): number {
        return this.routeConditions.length;
    }

    /** The unwrapped conditions. */
    get conditions(): RouteCondition[] {
        return this.#unwrap(...this.routeConditions);
    }

    /** The content parts (empty when no conditions). */
    get content(): RouteCondition[] {
        return !this.isEmpty ? this.conditions : [];
    }

    /** The condition holders. */
    readonly routeConditions!: RouteConditionHolder[];

    /**
     * Create a composite condition from one or more route conditions.
     *
     * @param routeConditions - Conditions to combine.
     */
    constructor(...routeConditions: RouteCondition[] | RouteConditionHolder[]) {
        super();
        if (routeConditions.length) {
            if (likeRouteCondition(routeConditions[0])) {
                defineProperty(this, 'routeConditions', {
                    value: this.#wrap(...routeConditions),
                    configurable: true,
                    enumerable: false,
                    writable: false,
                });
            } else {
                defineProperty(this, 'routeConditions', {
                    value: routeConditions,
                    configurable: true,
                    enumerable: false,
                    writable: false,
                });
            }
        }
    }

    /**
     * If one instance is empty, return the other. If both instances have conditions, combine the individual conditions after ensuring they are of the same type and number.
     */
    /**
     * Merge two composite conditions element by element.
     *
     * @param other - The condition to merge with.
     * @returns The merged composite condition.
     */
    merge(other: CompositeRouteCondition): CompositeRouteCondition {
        if (this.isEmpty && other.isEmpty) {
            return this;
        } else if (other.isEmpty) {
            return this;
        } else if (this.isEmpty) {
            return other;
        } else {
            const length = this.length,
                combinedConditions: RouteConditionHolder[] = new Array<RouteConditionHolder>(length);
            for (let index = 0; index < length; index++) {
                combinedConditions[index] = this.routeConditions[index].merge(other.routeConditions[index]);
            }
            return new CompositeRouteCondition(...combinedConditions);
        }
    }

    /**
     * Return the subset of conditions that match the route.
     *
     * @param route - The current route.
     * @returns A matching composite condition, or `null`.
     */
    match(route: Route): CompositeRouteCondition | null {
        if (this.isEmpty) {
            return this;
        }
        const length = this.length,
            matchingConditions: (RouteConditionHolder | null)[] = new Array<RouteConditionHolder | null>(length);
        for (let index = 0; index < length; index++) {
            matchingConditions[index] = this.routeConditions[index].match(route);
            if (matchingConditions[index] === null) {
                return null;
            }
        }
        return new CompositeRouteCondition(...(matchingConditions as RouteConditionHolder[]));
    }

    /**
     * Compare two composite conditions in route-specific context.
     *
     * @param value - The condition to compare.
     * @param route - The route used to break ties, if needed.
     * @returns A comparison result.
     */
    compareTo(value: CompositeRouteCondition, route?: Route): number {
        if (this.isEmpty && value.isEmpty) {
            return 0;
        } else if (this.isEmpty) {
            return 1;
        } else if (value.isEmpty) {
            return -1;
        } else {
            const length = this.length;
            let index = 0;
            for (; index < length; index++) {
                const result = this.routeConditions[index].compareTo(value.routeConditions[index], route);
                if (result !== 0) {
                    return result;
                }
            }
            return 0;
        }
    }

    #wrap(...conditions: RouteCondition[]): RouteConditionHolder[] {
        return conditions.map((condition) => new RouteConditionHolder(condition));
    }

    #unwrap(...wrappedConditions: RouteConditionHolder[]): RouteCondition[] {
        return wrappedConditions.map((wrappedCondition) => wrappedCondition.condition);
    }
}
