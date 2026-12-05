/**
 * Generic application context implementation.
 *
 * `GenericApplicationContext` is the default `ApplicationContext` implementation:
 * it wires property sources, bean definitions, lifecycle processors, and event
 * emission. Create one per module/feature and refresh it to materialize beans.
 *
 * The implementation is composed in layers: hierarchy and identity, content
 * providers, environment and refresh wiring, logging, factory bootstrap, and
 * refresh/teardown. This class carries the public identity and constructs
 * child contexts.
 *
 * @example
 * ```ts
 * const ctx = new GenericApplicationContext('feature');
 * ctx.refresh();
 * ```
 */
import { JSONObject } from '@ndigo/core';
import { ApplicationContext } from './context-interfaces';
import { AbstractContextLifecycle } from './_context-lifecycle';

/**
 * Default application context implementation used throughout the package.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext } from '@ndigo/context';
 *
 * const context = new GenericApplicationContext('orders', { currency: 'EUR' });
 * context.refresh();
 *
 * console.log(context.getValue<string>('currency')); // 'EUR'
 * console.log(context.isActive); // true
 * ```
 */
export class GenericApplicationContext extends AbstractContextLifecycle {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "GenericApplicationContext".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object GenericApplicationContext]"
     */
    get [Symbol.toStringTag](): string {
        return 'GenericApplicationContext';
    }

    /**
     * Creates a new application context.
     *
     * @param name - The optional context name.
     * @param data - Optional initial values to register.
     */
    constructor(name?: string, data?: JSONObject) {
        super(name);

        if (data) {
            for (const key in data) {
                this.setValue(key, data[key]);
            }
        }
    }

    /**
     * Creates and attaches a child context.
     *
     * @param name - The optional context name.
     * @param data - Optional initial child data.
     * @returns The created child application context.
     */
    newChild(name?: string, data?: JSONObject): ApplicationContext {
        const child = new GenericApplicationContext(name, data);
        child.setParent(this);
        return child;
    }
}
