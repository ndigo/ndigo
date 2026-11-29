/**
 * Proxied application context forwarding to a delegate.
 */
import { JSONObject } from '@ndigo/core';
import { GenericApplicationContext } from './generic-application-context';

/**

 *
 * Application context proxy that exposes values as dynamic object properties.
 *
 * @example
 * ```ts
 * import { ProxiedGenericApplicationContext } from '@ndigo/context';
 *
 * const context = new ProxiedGenericApplicationContext('app', { greeting: 'hello' });
 *
 * console.log(context.greeting); // 'hello'
 * context.greeting = 'hi';
 * console.log(context.greeting); // 'hi'
 * console.log('greeting' in context); // true
 * ```
 */
export class ProxiedGenericApplicationContext extends GenericApplicationContext implements Record<string, unknown> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ProxiedGenericApplicationContext".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ProxiedGenericApplicationContext]"
     */
    get [Symbol.toStringTag](): string {
        return 'ProxiedGenericApplicationContext';
    }

    [key: string]: unknown;

    /**
     * Creates a proxied context that forwards property access to values.
     *
     * @param name - The context name.
     * @param data - Optional initial values to register.
     */
    constructor(name: string, data?: JSONObject) {
        super(name, data);

        // eslint-disable-next-line no-this-alias -- proxy handler traps receive the handler as `this`, so the context must be captured
        const target = this;

        return new Proxy(this, {
            deleteProperty(_t, key: PropertyKey): boolean {
                try {
                    target.destroyValue(key as string);
                    return true;
                } catch {
                    return false;
                }
            },
            get(_t, key: PropertyKey): unknown {
                const value = target.getValue(key as string);
                if (typeof value === 'function') return value.bind(target);
                if (value !== undefined) return value;
                // Registry values no longer fall back to prototype members
                // (KRN-REV-FACTORY-14), so the context's own API surface must
                // resolve through Reflect: `context.setValue`/`destroy`/`name`
                // reach the real members instead of `undefined`.
                const member = Reflect.get(target, key);
                return typeof member === 'function' ? member.bind(target) : member;
            },
            has(_t, key: PropertyKey): boolean {
                return target.hasValue(key as string);
            },
            set(_t, key: PropertyKey, value: unknown): boolean {
                try {
                    target.setValue(key as string, value);
                    return true;
                } catch {
                    return false;
                }
            },
        });
    }
}
