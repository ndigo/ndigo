/**
 * Aware-processor mixin that injects the application context.
 */
import { likeContentSourceAware, likeMessageSourceAware } from '@ndigo/content';
import { likeApplicationEventEmitterAware } from './event-emitter';
import { InitializationAwareProcessor, likeAware, awareInjectionSpec } from '@ndigo/factory';
import { likeEnvironmentAware } from './environment';
import { likeResourceLoaderAware } from './resource';
import { ApplicationContext, likeApplicationContextAware, likeLoggerAware } from './context-interfaces';
import { defineProperty } from './context-shared';

/**
 * Create a new ApplicationContextAwareProcessor for the given context.
 * An {@link InitializationAwareProcessor|InitializationAwareProcessor} implementation that passes the ApplicationContext to value that implement the `EnvironmentAware`, `ResourceLoaderAware`, `ApplicationEventEmitterAware`, `ContentSourceAware`, `MessageSourceAware`, and/or `ApplicationContextAware` interfaces.
 *
 * @example
 * ```ts
 * import { ApplicationContextAwareProcessor, AsApplicationContextAware, GenericApplicationContext } from '@ndigo/context';
 *
 * const ApplicationAware = AsApplicationContextAware(class {});
 * class OrderService extends ApplicationAware {
 *     received?: unknown;
 *     setApplicationContext(applicationContext: unknown): void {
 *         this.received = applicationContext;
 *     }
 * }
 *
 * const context = new GenericApplicationContext('shop');
 * const processor = new ApplicationContextAwareProcessor(context);
 * const service = processor.processBeforeInitialization('orderService', new OrderService());
 *
 * console.log(service.received === context); // true
 * ```
 */
export class ApplicationContextAwareProcessor implements InitializationAwareProcessor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ApplicationContextAwareProcessor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ApplicationContextAwareProcessor]"
     */
    get [Symbol.toStringTag](): string {
        return 'ApplicationContextAwareProcessor';
    }

    /** The application context injected into aware values. */
    readonly applicationContext!: ApplicationContext;

    /**
     * Creates a processor bound to a specific application context.
     *
     * @param applicationContext - The context to inject into aware values.
     */
    constructor(applicationContext: ApplicationContext) {
        /**
         * @readonly
         */
        defineProperty(this, 'applicationContext', {
            value: applicationContext,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Returns the value unchanged after initialization.
     * @param name - The entry name.
     * @param value - The entry value.
     * @returns The unchanged value.
     */
    processAfterInitialization<T = unknown>(name: string, value: T): T {
        return value;
    }

    /**
     * Injects the application context into aware values before initialization.
     *
     * @param name - The entry name.
     * @param value - The initialized value.
     */
    processBeforeInitialization<T = unknown>(name: string, value: T): T {
        if (likeAware(value)) {
            const { applicationContext } = this;
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeEnvironmentAware(value) && value.setEnvironment(applicationContext.environment);
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeResourceLoaderAware(value) && value.setResourceLoader(applicationContext);
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeApplicationEventEmitterAware(value) && value.setApplicationEventEmitter(applicationContext);
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeContentSourceAware(value) && value.setContentSource(applicationContext);
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeMessageSourceAware(value) && value.setMessageSource(applicationContext);
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeApplicationContextAware(value) && value.setApplicationContext(applicationContext);
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: inject only into values implementing the contract
            likeLoggerAware(value) && value.setLogger(applicationContext.getLogger());

            // Declared bindings: owning packages carry the token and
            // setter on their mixin, so the dispatch here stays generic and
            // the foundation stops naming higher-level packages. The gate and
            // the injected value match the previous hard-coded blocks.
            const binding = awareInjectionSpec.of(value);
            if (binding !== undefined && applicationContext.hasValue(binding.token)) {
                const setter = (value as Record<string, unknown>)[binding.setter];
                if (typeof setter === 'function') {
                    (setter as (injected: unknown) => void).call(value, applicationContext.getValue(binding.token));
                }
            }
        }
        return value;
    }
}
