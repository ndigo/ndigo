/**
 * Default factory implementations.
 */
import { RegistryProxyHandler } from './registry';
import { AbstractFactory } from './abstract-factory';

/**
 * Default {@link AbstractFactory} implementation with no extra behavior.
 *
 * @example
 * ```ts
 * import { DefaultFactory } from '@ndigo/factory';
 *
 * const factory = new DefaultFactory();
 * factory.setValue('greeting', 'hello');
 *
 * console.log(factory.hasValue('greeting'));            // true
 * console.log(factory.getValue<string>('greeting'));    // 'hello'
 *
 * factory.destroyValue('greeting');
 * console.log(factory.hasValue('greeting'));            // false
 * ```
 */
export class DefaultFactory extends AbstractFactory {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DefaultFactory".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DefaultFactory]"
     */
    get [Symbol.toStringTag](): string {
        return 'DefaultFactory';
    }
}

/**
 * A factory that uses a Proxy to allow direct property access for value manipulation.

 * @example
 * ```ts
 * import { ProxiedFactory } from '@ndigo/factory';
 *
 * const factory = new ProxiedFactory();
 * factory.cacheSize = 100;
 *
 * console.log(factory.cacheSize);      // 100 — property access reads the registry
 * console.log('cacheSize' in factory); // true
 *
 * delete factory.cacheSize;
 * console.log('cacheSize' in factory); // false
 * ```
 * @see {@link DefaultFactory}
 */
export class ProxiedFactory extends DefaultFactory implements Record<string, unknown> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ProxiedFactory".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ProxiedFactory]"
     */
    get [Symbol.toStringTag](): string {
        return 'ProxiedFactory';
    }

    /**
     * Allows arbitrary properties to be added to the factory, which are then managed as values.
     */
    [key: string]: unknown;

    /**
     * Creates a new ProxiedFactory instance.
     * @returns A Proxy that wraps the factory, allowing direct property access.
     */
    constructor() {
        super();
        return new Proxy(this, new RegistryProxyHandler<this>());
    }
}
