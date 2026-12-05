/**
 * Factory lifecycle: entry-processor orchestration and instance construction.
 *
 * This layer owns the processor list and the construction/initialization
 * passes; value resolution lives in `_factory-values.ts`.
 */
import { FrameworkError } from '@ndigo/core';
import { getErrorMessage } from '@ndigo/util';
import { Aware, likeAware, likeNameAware } from './aware';
import { Factory, FactoryAware, likeFactoryAware } from './factory-contract';
import { Initializable, likeInitializable } from './lifecycle';
import {
    EntryProcessor,
    likeConstructionAwareProcessor,
    likeDestructionAwareProcessor,
    likeInitializationAwareProcessor,
} from './entry-processor';
import { construct, defineProperty, keys } from './factory-shared';
import {
    applyProcessProperties,
    applyProcessorsAfterConstruction,
    applyProcessorsAfterInitialization,
    applyProcessorsBeforeConstruction,
    applyProcessorsBeforeDestruction,
    applyProcessorsBeforeInitialization,
} from './_processor-pipeline';

/**
 * Base factory layer that manages entry processors and the instance lifecycle.
 */
export abstract class AbstractFactoryLifecycle {
    /**
     * A list of entry processors applied to instances.
     */
    processors!: EntryProcessor[];

    /**
     * Indicates if there are any construction-aware processors.
     */
    hasConstructionAwareProcessors!: boolean;
    /**
     * Indicates if there are any destruction-aware processors.
     */
    hasDestructionAwareProcessors!: boolean;
    /**
     * Indicates if there are any initialization-aware processors.
     */
    hasInitializationAwareProcessors!: boolean;

    /**
     * Allows arbitrary properties to be added to the factory, which are then managed as values.
     */
    [key: string]: unknown;

    constructor() {
        this.processors = [];
        defineProperty(this, 'hasConstructionAwareProcessors', {
            value: false,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'hasDestructionAwareProcessors', {
            value: false,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'hasInitializationAwareProcessors', {
            value: false,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Adds an entry processor to the factory.
     * @param processor - The entry processor to add.
     */
    addProcessor(processor: EntryProcessor): void {
        const index = this.processors.indexOf(processor);
        if (index !== -1) {
            this.processors.splice(index, 1);
        }
        if (!this.hasConstructionAwareProcessors && likeConstructionAwareProcessor(processor)) {
            defineProperty(this, 'hasConstructionAwareProcessors', {
                value: true,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
        if (!this.hasDestructionAwareProcessors && likeDestructionAwareProcessor(processor)) {
            defineProperty(this, 'hasDestructionAwareProcessors', {
                value: true,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
        if (!this.hasInitializationAwareProcessors && likeInitializationAwareProcessor(processor)) {
            defineProperty(this, 'hasInitializationAwareProcessors', {
                value: true,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
        this.processors.push(processor);
    }

    /**
     * Applies construction-aware processors after an instance has been constructed.
     * @param name - The name of the instance.
     * @param instance - The constructed instance.
     * @returns `true` if properties should be populated, `false` otherwise.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsAfterConstruction<T = unknown>(name: string, instance: T): boolean {
        return applyProcessorsAfterConstruction(this.processors, this.hasConstructionAwareProcessors, name, instance);
    }

    /**
     * Applies initialization-aware processors after an instance has been initialized.
     * @param name - The name of the instance.
     * @param instance - The initialized instance.
     * @returns The processed instance.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsAfterInitialization<T>(name: string, instance: T): T {
        return applyProcessorsAfterInitialization(
            this.processors,
            this.hasInitializationAwareProcessors,
            name,
            instance
        );
    }

    /**
     * Applies construction-aware processors before an instance is constructed.
     * @param name - The name of the instance.
     * @param constructor - The constructor function.
     * @param argumentsList - (constructor arguments) Optional arguments to pass to the constructor.
     * @returns The instance to use, or `null` to proceed with default construction.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsBeforeConstruction<T = unknown>(
        name: string,
        constructor: Function,
        argumentsList: unknown[] = []
    ): T | null {
        return applyProcessorsBeforeConstruction<T>(
            this.processors,
            this.hasConstructionAwareProcessors,
            name,
            constructor,
            argumentsList
        );
    }

    /**
     * Applies destruction-aware processors before an instance is destroyed.
     * @param name - The name of the instance.
     * @param instance - The instance to be destroyed.
     */
    protected _applyProcessorsBeforeDestruction(name: string, instance: unknown): void {
        applyProcessorsBeforeDestruction(this.processors, this.hasDestructionAwareProcessors, name, instance);
    }

    /**
     * Applies initialization-aware processors before an instance is initialized.
     * @param name - The name of the instance.
     * @param instance - The instance to be initialized.
     * @returns The processed instance.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsBeforeInitialization<T>(name: string, instance: T): T {
        return applyProcessorsBeforeInitialization(
            this.processors,
            this.hasInitializationAwareProcessors,
            name,
            instance
        );
    }

    /**
     * Configures an instance by populating properties, invoking aware callbacks, and initializing.
     * @param name - The name of the instance.
     * @param instance - The instance to configure.
     * @returns The configured instance.
     * @throws If configuration fails.
     * @typeParam T - The type of the instance.
     */
    protected _configure<T = unknown>(name: string, instance: T): T {
        try {
            this._populate<T>(name, instance);
            if (likeAware(instance)) {
                instance = this.#invokeAware(name, instance) as T & Aware;
            }
            instance = this._initialize<T>(name, instance);
        } catch (e) {
            throw new FrameworkError(`Failed to configure entry '${name}': ${getErrorMessage(e)}`);
        }

        return instance;
    }

    /**
     * Creates a new instance from a registered constructor.
     * @param name - The name of the constructor.
     * @param argumentsList - (constructor arguments) Optional arguments to pass to the constructor.
     * @returns The newly created instance.
     * @throws If instance creation fails.
     * @typeParam T - The type of the instance.
     */
    protected _create<T = unknown>(name: string, argumentsList: unknown[] = []): T {
        let instance: T | null = null;

        try {
            // `hasConstructor(name)` was verified by the caller, so `$${name}` holds a Function.
            const registered = this[`$${name}`];
            const constructor = typeof registered === 'function' ? registered : undefined;

            if (constructor) {
                instance = this._applyProcessorsBeforeConstruction<T>(name, constructor, argumentsList);

                // A processor that declines (the `null` sentinel, or a
                // contract-violating `undefined`) leaves default construction
                // in charge; a falsy replacement (`false`, `0`, `''`) is an
                // instance and must not be discarded.
                if (instance === null || instance === undefined) {
                    instance = construct(constructor, argumentsList);
                }
            }
        } catch (e) {
            throw new FrameworkError(`Failed to create entry '${name}': ${getErrorMessage(e)}`);
        }

        return this._configure<T>(name, instance as T);
    }

    /**
     * Initializes an instance by applying initialization processors and invoking the `init` method if available.
     * Initialization is fail-loud: an `init()` failure propagates, so a half-initialized instance is never served.
     * @param name - The name of the instance.
     * @param instance - The instance to initialize.
     * @returns The initialized instance.
     * @throws If initialization fails.
     * @typeParam T - The type of the instance.
     */
    protected _initialize<T>(name: string, instance: T): T {
        instance = this._applyProcessorsBeforeInitialization(name, instance);

        if (likeInitializable(instance)) {
            this.#invokeInit(name, instance);
        }

        instance = this._applyProcessorsAfterInitialization(name, instance);

        return instance;
    }

    /**
     * Populates properties of an instance, applying construction-aware processors.
     * @param name - The name of the instance.
     * @param instance - The instance to populate.
     * @param properties - Optional property descriptor map to apply.
     * @typeParam T - The type of the instance.
     */
    protected _populate<T = unknown>(name: string, instance: T, properties: PropertyDescriptorMap = {}): void {
        if (instance === null) {
            return;
        }

        if (this.hasConstructionAwareProcessors && !this._applyProcessorsAfterConstruction(name, instance)) {
            return;
        }

        const processedProperties = applyProcessProperties(
            this.processors,
            this.hasConstructionAwareProcessors,
            properties,
            name,
            instance
        );

        if (processedProperties) {
            const props = processedProperties;
            keys(props).forEach(function (key) {
                defineProperty(instance as object, key, props[key]);
            });
        }
    }

    /**
     * Invokes aware callbacks on an instance.
     * @param name - The name of the instance.
     * @param instance - The instance to invoke callbacks on.
     * @returns The instance after aware callbacks have been invoked.
     */
    #invokeAware(name: string, instance: Aware): Aware {
        if (likeNameAware(instance)) {
            instance.setName(name);
        }
        if (likeFactoryAware(instance)) {
            // The lifecycle layer sees only its own surface; the full `Factory`
            // contract is added by the derived layers that compose it.
            (instance as FactoryAware).setFactory(this as unknown as Factory);
        }
        return instance;
    }

    /**
     * Invokes the `init` method on an initializable instance.
     * @param name - The name of the instance.
     * @param instance - The initializable instance.
     * @throws If initialization fails.
     */
    #invokeInit(name: string, instance: Initializable): void {
        try {
            instance.init();
        } catch (e) {
            throw new FrameworkError(`Initialization failed for entry '${name}': ${getErrorMessage(e)}`);
        }
    }
}
