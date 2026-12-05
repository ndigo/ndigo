/**
 * Abstract factory with scopes, lifecycle, and version checks.
 *
 * `AbstractFactory` is the base for context-aware factories: it manages bean
 * definitions, scopes (singleton/prototype/refresh), and lifecycle callbacks.
 *
 * @example
 * ```ts
 * class MyFactory extends AbstractFactory {}
 * const factory = new MyFactory();
 * factory.registerScope('request', new PrototypeScope());
 * ```
 */
import { ConfigurableFactory } from './factory-contract';
import { ScopedFactory } from './scope';
import { AbstractFactoryValues } from './_factory-values';

/**
 * An abstract base class for implementing a {@link ConfigurableFactory} and {@link ScopedFactory}.
 *
 * The implementation is composed in layers: lifecycle and processor
 * orchestration, scope registration, and value resolution. This class carries
 * the public identity and delegates the layers through inheritance.
 *
 * @example
 * ```ts
 * import { AbstractFactory } from '@ndigo/factory';
 *
 * class ConfigFactory extends AbstractFactory {}
 *
 * const factory = new ConfigFactory();
 * factory.setValue('region', 'eu-west-1');
 *
 * console.log(factory.getValue<string>('region')); // 'eu-west-1'
 * ```
 */
export abstract class AbstractFactory extends AbstractFactoryValues implements ConfigurableFactory, ScopedFactory {
    /**
     * Returns the string tag for this factory.
     * @returns Always 'Factory'.
     */
    get [Symbol.toStringTag](): string {
        return 'Factory';
    }
}
