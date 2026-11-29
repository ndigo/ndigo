/**
 * A route condition that matches an HTTP request method.
 */
import { Route } from '@ndigo/router';
import type { HTTPMethod } from '@ndigo/http';
import { AbstractRouteCondition } from './route-condition';

const { defineProperty } = Reflect;

/**
 * Matches a route's `method` against a required HTTP method.
 *
 * @example
 * ```ts
 * import { HTTPMethodCondition } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * const route = { method: 'GET' } as unknown as Route;
 * const condition = new HTTPMethodCondition('GET');
 *
 * console.log(condition.match(route) !== null); // true
 * console.log(new HTTPMethodCondition('POST').match(route)); // null
 * ```
 */
export class HTTPMethodCondition extends AbstractRouteCondition<HTTPMethodCondition> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "HTTPMethodCondition".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object HTTPMethodCondition]"
     */
    get [Symbol.toStringTag](): string {
        return 'HTTPMethodCondition';
    }

    /**
     * The required HTTP method, or `undefined` to match any method.
     */
    readonly method: HTTPMethod | undefined;

    /** The condition's content parts. */
    get content(): HTTPMethod[] {
        return this.method ? [this.method] : [];
    }

    /** The separator used when rendering. */
    get infix(): string {
        return ' ';
    }

    /**
     * Create a method condition.
     *
     * @param method - The required HTTP method. Omit for any-method matching.
     */
    constructor(method?: HTTPMethod) {
        super();
        defineProperty(this, 'method', {
            value: method,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Merge two conditions. A concrete method wins over `undefined`; when both
     * specify a method, `other` (the method-level mapping) wins as the more
     * specific of the two.
     *
     * @param other - The condition to merge with.
     * @returns The merged condition.
     */
    merge(other: HTTPMethodCondition): HTTPMethodCondition {
        return new HTTPMethodCondition(other.method ?? this.method);
    }

    /**
     * Return this condition when the route's method matches (or this condition
     * has no method constraint); `null` otherwise.
     *
     * A `HEAD` request matches a `GET`-constrained mapping when no HEAD
     * mapping exists (RFC 9110 §9.3.2: HEAD is GET without the message body).
     * Node's `ServerResponse` suppresses the body natively for HEAD while
     * keeping the headers — conditional-GET revalidation probes (caches,
     * `curl -I`) rely on this.
     *
     * @param route - The current route.
     * @returns This condition, or `null`.
     */
    match(route: Route): HTTPMethodCondition | null {
        if (this.method === undefined || route.method === undefined) {
            return this;
        }
        if (route.method === 'HEAD' && this.method === 'GET') {
            return this;
        }
        return this.method === route.method ? this : null;
    }

    /**
     * A concrete method is more specific than the any-method condition.
     *
     * For a `HEAD` request, an explicit `HEAD` mapping is more specific than
     * a `GET` mapping reached only through the HEAD→GET fallback — RFC 9110
     * §9.3.2 requires the explicit mapping to win regardless of registration
     * order. The fallback still serves HEAD when no HEAD mapping
     * exists: without a `route` (or for non-HEAD requests) the two concrete
     * conditions remain equally specific.
     *
     * @param value - The condition to compare.
     * @param route - The current route, when known.
     * @returns A comparison result.
     */
    compareTo(value: HTTPMethodCondition, route?: Route): number {
        if (this.method === undefined && value.method !== undefined) {
            return 1;
        }
        if (this.method !== undefined && value.method === undefined) {
            return -1;
        }
        if (route?.method === 'HEAD') {
            if (this.method === 'HEAD' && value.method === 'GET') {
                return -1;
            }
            if (this.method === 'GET' && value.method === 'HEAD') {
                return 1;
            }
        }
        return 0;
    }

    /**
     * The method name, or an empty string for the any-method condition.
     *
     * @returns The method or `''`.
     */
    toString(): string {
        return this.method ?? '';
    }
}
