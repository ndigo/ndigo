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
import {
    FrameworkError,
    likeEnumerable,
    isPrimitive,
    entriesIterator,
    isShared,
    getSharedOptions,
    satisfiesVersion,
} from '@ndigo/core';
import { Initializable, likeDestroyable, likeInitializable, likePromiseLike } from './lifecycle';
import { getErrorMessage, toError } from '@ndigo/util';
import { isNumber, isString } from '@ndigo/util/types';
import { Aware, likeAware, likeNameAware } from './aware';
import { ContextToken } from './context-tokens';
import {
    getScope,
    HashScope,
    PossibleScope,
    PrototypeScope,
    RefreshScope,
    Scope,
    ScopedFactory,
    SingletonScope,
} from './scope';
import ScopeRegistry from './_scope-registry';
import {
    EntryProcessor,
    likeConstructionAwareProcessor,
    likeDestructionAwareProcessor,
    likeInitializationAwareProcessor,
} from './entry-processor';
import { Factory, ConfigurableFactory, FactoryAware, likeFactoryAware } from './factory-contract';
import { keys, construct, defineProperty, deleteProperty } from './factory-shared';
import { getLogger } from '@ndigo/log';

const logger = getLogger('ndigo-factory:abstract-factory');

/**
 * Stored in the instance map for a value registered as `undefined`, so
 * `getValue` distinguishes "registered undefined" from "absent" with the same
 * single `Map.get` a hit uses.
 */
const registeredUndefined = Symbol('registeredUndefined');

/**
 * `true` when `value` is a function usable with `new`. The `Reflect.construct`
 * probe rejects arrow functions and shorthand methods, which `typeof` alone
 * cannot distinguish from constructors.
 */
const isConstructor = (value: unknown): value is Function => {
    if (typeof value !== 'function') return false;

    try {
        Reflect.construct(String, [], value);
        return true;
    } catch {
        return false;
    }
};

/**
 * An abstract base class for implementing a {@link ConfigurableFactory} and {@link ScopedFactory}.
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
export abstract class AbstractFactory implements ConfigurableFactory, ScopedFactory {
    /**
     * The parent factory in a hierarchical setup.
     */
    #parent: Factory | null = null;
    /**
     * The registry for managing different scopes.
     */
    #scopeRegistry!: ScopeRegistry;
    /**
     * Registered instances by name. A Map (not just a name Set) so `getValue`
     * reads the value without a megamorphic own-property lookup: with many
     * factory shapes in one process, `this[name]` degrades to a dictionary
     * probe, while `Map.get` stays shape-independent. A registered `undefined`
     * is stored as {@link registeredUndefined}, so presence never needs a
     * second probe.
     */
    #instances = new Map<string, unknown>();
    /**
     * Registered instance names. Kept alongside the Map because `Map.has` is
     * slower than `Set.has`, and presence checks (`hasValue`/`hasInstance`)
     * outnumber reads in guard-heavy code.
     */
    #instanceNames = new Set<string>();
    /**
     * Registered constructor names (without the leading `$`).
     */
    #constructorNames = new Set<string>();
    /**
     * Creation sequence for managed values: every created instance and every
     * `setValue` registration stamps its name, so destruction can mirror
     * construction — the latest created value releases first.
     */
    #creationCounter = 0;
    /**
     * Last-creation ordinal per managed name.
     */
    #creationOrdinals = new Map<string, number>();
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
     * Returns the string tag for this factory.
     * @returns Always 'Factory'.
     */
    get [Symbol.toStringTag](): string {
        return 'Factory';
    }

    /**
     * Returns the parent factory.
     * @returns The parent factory.
     */
    get parent(): Factory | null {
        return this.#parent;
    }

    /**
     * Creates a new AbstractFactory instance and initializes its scope registry and default scopes.
     */
    constructor() {
        this.#scopeRegistry = new ScopeRegistry();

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

        this.registerScope('prototype', new PrototypeScope());
        this.registerScope('route', new HashScope());
        this.registerScope('hash', this.getScope('route'));
        this.registerScope('singleton', new SingletonScope());
        // Refresh-scoped entries re-create on environment refresh.
        // Registered by default so @refreshScope works with zero wiring; the
        // owning context wires the config:refresh event to scope.clear().
        this.registerScope('refresh', new RefreshScope());
    }

    /**
     * Allows arbitrary properties to be added to the factory, which are then managed as values.
     */
    [key: string]: unknown;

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
     * Destroys a value managed by the factory.
     * @param token - (the scope-entry key) The name or ContextToken of the value to destroy.
     * @typeParam T - The type of the value.
     */
    destroyValue<T = unknown>(token: ContextToken<T>): void;
    /**
     * Destroys a value managed by the factory by name.
     *
     * @param name - The value name.
     */
    destroyValue(name: string): void;
    /**
     * Destroys a value managed by the factory.
     *
     * @param nameOrToken - The value name or token.
     */
    destroyValue<T = unknown>(nameOrToken: string | ContextToken<T>): void {
        const name = typeof nameOrToken === 'string' ? nameOrToken : nameOrToken.description;

        if (!this.hasValue(name)) {
            return;
        }

        if (this.hasInstance(name)) {
            const value = this.#instances.get(name);
            if (value !== undefined && value !== registeredUndefined) {
                this.#releaseValue(name, value);
            }
            deleteProperty(this, name);
            this.#instances.delete(name);
            this.#instanceNames.delete(name);
        }

        if (this.hasConstructor(name)) {
            const constructor = this[`$${name}`],
                scopeName = getScope(constructor) ?? 'singleton';

            this.destroyScopedValue(scopeName, name);
        }
    }

    /**
     * Returns the value registered under `name`. Constructor-registered
     * values are constructed (and configured) through the internal
     * `_create` path; non-constructor values (instances, primitives) are
     * returned as-is, preserving identity. An unregistered name
     * resolves to `undefined`.
     * @param name - The name of the value.
     * @param argumentsList - (constructor arguments) Optional arguments to pass to the constructor if the value is a constructor.
     * @returns An instance of the value.
     * @typeParam T - The type of the instance.
     */
    getInstance<T = unknown>(name: string, argumentsList: unknown[] = []): T {
        if (this.hasConstructor(name)) {
            return this._create<T>(name, argumentsList);
        }
        // Non-constructor values are stored directly under `name`; return them
        // as-is — no `Object.create` wrapper (which threw for primitives and
        // broke identity for objects). The own-property guard keeps inherited
        // `Object.prototype` members (`toString`, …) from leaking out as
        // registered values (KRN-REV-FACTORY-14).
        return (this.hasInstance(name) ? this[name] : undefined) as T;
    }

    /**
     * Retrieves a value from the factory, creating it if necessary.
     * @param token - (the scope-entry key) The name or ContextToken of the value to retrieve.
     * @returns The retrieved value.
     * @typeParam T - The type of the value.
     */
    getValue<T = unknown>(token: ContextToken<T>): T;
    /**
     * Retrieves a value by name, creating it when necessary.
     *
     * @param name - The value name.
     * @param argumentsList - Constructor arguments.
     * @returns The retrieved value.
     */
    getValue<T = unknown>(name: string, argumentsList?: unknown[]): T;
    /**
     * Retrieves a value by name or token.
     *
     * @param nameOrToken - The value name or token.
     * @param argumentsList - Constructor arguments.
     * @returns The retrieved value.
     */
    getValue<T = unknown>(nameOrToken: string | ContextToken<T>, argumentsList: unknown[] = []): T {
        const name = typeof nameOrToken === 'string' ? nameOrToken : nameOrToken.description;

        // Hot path: one shape-independent Map probe for both hits and misses.
        // A registered `undefined` is stored as the sentinel.
        const cached = this.#instances.get(name);
        if (cached !== undefined) {
            return (cached === registeredUndefined ? undefined : cached) as T;
        }

        if (this.hasConstructor(name)) {
            const constructor = this[`$${name}`],
                scopeName = getScope(constructor) ?? 'singleton',
                scope = this.getScope(scopeName);

            const value = scope.getValue<T>(name, () => {
                const instance = this._create<T>(name, argumentsList);

                // The scope's value factory runs only when a
                // new instance is created, so lifecycle teardown is registered
                // exactly once per instance (never on cache hits).
                this.#markCreated(name);
                this.#registerScopeDestructionCallback(scope, name, instance);
                return instance;
            });

            if (scopeName === 'singleton') {
                defineProperty(this, name, {
                    value,
                    configurable: true,
                    enumerable: false,
                    writable: false,
                });
                this.#instances.set(name, value === undefined ? registeredUndefined : value);
                this.#instanceNames.add(name);
            }

            return value;
        }

        // Resolve from parent chain if not found locally
        if (this.#parent) {
            // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
            const value = (this.#parent as unknown as AbstractFactory).getValue<T>(name, argumentsList);
            this._checkVersion(nameOrToken, value);
            return value;
        }

        // Last resort: own instance values (`setValue<T>`) were already handled
        // above, so only inherited `Object.prototype` members could resolve
        // here — they are not registered and must not leak (KRN-REV-FACTORY-14).
        return undefined as T;
    }

    /**
     * Releases a managed value: runs destruction processors, then destroys
     * the value when it implements `Destroyable`. Every release path —
     * {@link destroyValue} and scope teardown — funnels through here, so
     * processors reach every managed value exactly once per release.
     */
    #releaseValue(name: string, value: unknown): void {
        this._applyProcessorsBeforeDestruction(name, value);

        if (likeDestroyable(value)) {
            const result: unknown = value.destroy();
            // AsyncDestroyable's promise is not awaited (the close contract is
            // synchronous), but a rejection must not vanish as an unhandled
            // rejection — report it like the other teardown failures.
            if (likePromiseLike(result)) {
                void Promise.resolve(result).catch((error: unknown) => {
                    logger.error(
                        `[ndigo-factory] async destroy() of '${name}' rejected; teardown continues`,
                        toError(error)
                    );
                });
            }
        }
    }

    /**
     * Orders managed names for destruction: created instances first, in
     * reverse creation order, so dependents release before the dependencies
     * they resolved. Names never created follow in their given order — they
     * hold nothing to release.
     *
     * @param names - The managed names to order.
     * @returns The names in release order.
     */
    protected _destructionOrder(names: Iterable<string>): string[] {
        const created: string[] = [],
            rest: string[] = [];

        for (const name of names) {
            if (this.#creationOrdinals.has(name)) {
                created.push(name);
            } else {
                rest.push(name);
            }
        }

        created.sort((a, b) => (this.#creationOrdinals.get(b) ?? 0) - (this.#creationOrdinals.get(a) ?? 0));

        return [...created, ...rest];
    }

    /**
     * Stamps `name` as created, for reverse-creation destruction ordering.
     *
     * @param name - The created value's name.
     */
    #markCreated(name: string): void {
        this.#creationOrdinals.set(name, ++this.#creationCounter);
    }

    /**
     * Registers a destruction callback for a managed value owned by a
     * caching, scope-managed lifecycle, so that scope's teardown releases the
     * value before discarding it: `RefreshScope.clear()` on environment
     * `config:refresh` and `HashScope.endScope()` at the end of a
     * route/request.
     *
     * Every managed value registers — destruction processors must reach
     * values that implement no release method (an annotated instance can
     * carry a destruction hook without implementing `Destroyable`).
     *
     * Only refresh and hash/route scopes opt in. `SingletonScope` also declares
     * the hook, but singleton values are torn down by {@link destroyValue}
     * itself; a factory-registered callback there would release the value
     * twice. Prototype-scoped values are never cached, so nothing outlives
     * them.
     */
    #registerScopeDestructionCallback(scope: Scope, name: string, value: unknown): void {
        if (!(scope instanceof RefreshScope || scope instanceof HashScope)) {
            return;
        }

        scope.registerDestructionCallback(name, () => this.#releaseValue(name, value));
    }

    /**
     * Checks the resolved value's version against the token's requiredVersion and warns on mismatch.
     *
     * @param nameOrToken - The value name or token.
     * @param value - The resolved value.
     */
    _checkVersion<T>(nameOrToken: string | ContextToken<T>, value: T): void {
        if (typeof nameOrToken === 'string') {
            return; // no version info without a token
        }

        const requiredVersion = nameOrToken.requiredVersion;
        if (!requiredVersion) {
            return;
        }

        const actualVersion = typeof value === 'function' ? getSharedOptions(value as Function)?.version : undefined;
        if (!actualVersion) {
            return;
        }

        // Warn if the actual version doesn't satisfy the token's required range.
        if (!satisfiesVersion(actualVersion, requiredVersion)) {
            logger.warn(
                `Dependency '${nameOrToken.description}' version ${actualVersion} does not satisfy ` +
                    `required range '${requiredVersion}'`
            );
        }
    }

    /**
     * Destroys a scoped value.
     * @param scopeName - The name of the scope.
     * @param valueName - The name of the value within the scope.
     */
    destroyScopedValue(scopeName: PossibleScope, valueName: string): void {
        this.#scopeRegistry.destroyScopedValue(scopeName, valueName);
    }

    /**
     * Retrieves a scope by its name.
     * @param name - The name of the scope.
     * @returns The Scope instance.
     */
    getScope(name: PossibleScope): Scope {
        return this.#scopeRegistry.getScope(name);
    }

    /**
     * Returns an array of all registered scope names.
     * @returns An array of PossibleScope names.
     */
    getScopeNames(): PossibleScope[] {
        return this.#scopeRegistry.getScopeNames();
    }

    /**
     * Checks if the factory has a constructor registered under the given name.
     * @param name - The name of the constructor.
     * @returns `true` if a constructor is registered, `false` otherwise.
     */
    hasConstructor(name: string): boolean {
        return this.#constructorNames.has(name);
    }

    /**
     * Checks if the factory has an instance registered under the given name.
     * @param name - The name of the instance.
     * @returns `true` if an instance is registered, `false` otherwise.
     */
    hasInstance(name: string): boolean {
        return this.#instanceNames.has(name);
    }

    /**
     * Checks if the factory has its own value (either an instance or a constructor) registered under the given name.
     * @param name - The name of the value.
     * @returns `true` if this factory has its own value, `false` otherwise.
     */
    hasOwnValue(name: string): boolean {
        return (
            Object.prototype.hasOwnProperty.call(this, name) || Object.prototype.hasOwnProperty.call(this, `$${name}`)
        );
    }

    /**
     * Checks if the factory has a value (either an instance or a constructor) registered under the given name or token.
     * @param token - (the scope-entry key) The name or ContextToken of the value.
     * @returns `true` if a value is registered, `false` otherwise.
     * @typeParam T - The type of the value.
     */
    hasValue<T = unknown>(token: ContextToken<T>): boolean;
    /**
     * Checks whether a value is registered by name.
     *
     * @param name - The value name.
     * @returns Whether a value is registered.
     */
    hasValue(name: string): boolean;
    /**
     * Checks whether a value is registered by name or token.
     *
     * @param nameOrToken - The value name or token.
     * @returns Whether a value is registered.
     */
    hasValue<T = unknown>(nameOrToken: string | ContextToken<T>): boolean {
        const name = typeof nameOrToken === 'string' ? nameOrToken : nameOrToken.description;
        if (this.hasInstance(name) || this.hasConstructor(name)) {
            return true;
        }
        const parent = this.#parent;
        if (parent === null) {
            return false;
        }
        // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
        return (parent as unknown as AbstractFactory).hasValue(name);
    }

    /**
     * Whether the constructor registered under `name` can be eagerly
     * instantiated by a boot-time "finish sweep" without side effects.
     *
     * A sweep must skip non-caching scopes: `prototype`
     * would build an instance that is discarded immediately, and `hash`/
     * `route` have no active scope key at boot, so `HashScope.getValue` throws
     * `IllegalStateError` and aborts the sweep. Caching scopes (`singleton`,
     * `refresh`) and custom scopes are instantiated as before. Unregistered
     * names return `false`.
     *
     * @param name - The name of the value.
     * @returns `true` when eager instantiation is safe and non-wasteful.
     */
    shouldEagerlyInstantiate(name: string): boolean {
        if (!this.hasConstructor(name)) {
            return false;
        }

        const scopeName = getScope(this[`$${name}`]) ?? 'singleton';
        return scopeName !== 'prototype' && scopeName !== 'route' && scopeName !== 'hash';
    }

    /**
     * Registers a new scope with the factory.
     * @param name - The name of the scope.
     * @param scope - The Scope instance to register.
     */
    registerScope(name: PossibleScope, scope: Scope): void {
        this.#scopeRegistry.registerScope(name, scope);
    }

    /**
     * Sets the parent factory for this hierarchical factory.
     * @param parent - The parent factory.
     */
    setParent(parent: Factory | null): void {
        this.#parent = parent;
    }

    /**
     * Sets a value (either a constructor or an instance) in the factory.
     * @param token - (the scope-entry key) The name or ContextToken under which to register the value.
     * @param value - The value to register.
     * @typeParam T - The type of the value.
     */
    setValue<T = unknown>(token: ContextToken<T>, value: T): void;
    /**
     * Sets a value by name.
     *
     * @param name - The value name.
     * @param value - The value to register.
     */
    setValue<T = unknown>(name: string, value: T): void;
    /**
     * Sets a value by name or token.
     *
     * @param nameOrToken - The value name or token.
     * @param value - The value to register.
     */
    setValue<T = unknown>(nameOrToken: string | ContextToken<T>, value: T): void {
        const name = typeof nameOrToken === 'string' ? nameOrToken : nameOrToken.description;

        // Skip @sharedDependency entries in child factories — resolved from parent chain
        if (isConstructor(value) && isShared(value as Function) && this.#parent) {
            return;
        }

        // Constructor
        if (isConstructor(value)) {
            defineProperty(this, `$${name}`, {
                value: value,
                configurable: true,
                enumerable: false,
                writable: false,
            });
            this.#constructorNames.add(name);
        } else {
            defineProperty(this, name, {
                value: value,
                configurable: true,
                enumerable: true,
                writable: false,
            });
            this.#instances.set(name, value === undefined ? registeredUndefined : value);
            this.#instanceNames.add(name);
            this.#markCreated(name);
            const stored = this[name];

            if (likeEnumerable(stored)) {
                const alwaysName = () => name,
                    entries = entriesIterator(stored);

                for (const [key, entryValue] of entries) {
                    // Do not process an enumerable of primitives
                    if (isPrimitive(entryValue)) {
                        break;
                    }

                    let instanceName: string;
                    if (key === entryValue) {
                        // Simple Collection, e.g. Set, where entry is [ value, value ]
                        instanceName = alwaysName();
                    } else if (isNumber(key)) {
                        // Indexed Collection, e.g. Array, where entry is [ index, value ]
                        instanceName = `${name}[${String(key)}]`;
                    } else if (isString(key)) {
                        // Keyed Collection, e.g. Map, where entry is [ key, value ]
                        instanceName = String(key);
                    } else {
                        instanceName = alwaysName();
                    }

                    this._configure(instanceName, entryValue);
                }
            } else {
                this._configure(name, stored);
            }
        }
    }

    /**
     * Applies construction-aware processors after an instance has been constructed.
     * @param name - The name of the instance.
     * @param instance - The constructed instance.
     * @returns `true` if properties should be populated, `false` otherwise.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsAfterConstruction<T = unknown>(name: string, instance: T): boolean {
        let populateProperties = true;

        if (this.hasConstructionAwareProcessors) {
            const length = this.processors.length;
            let index = 0;
            for (; index < length; index++) {
                const processor = this.processors[index];
                if (likeConstructionAwareProcessor(processor)) {
                    const populate = processor.processAfterConstruction?.(name, instance);
                    if (populate === false) {
                        populateProperties = false;
                        break;
                    }
                }
            }
        }

        return populateProperties;
    }

    /**
     * Applies initialization-aware processors after an instance has been initialized.
     * @param name - The name of the instance.
     * @param instance - The initialized instance.
     * @returns The processed instance.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsAfterInitialization<T>(name: string, instance: T): T {
        let result = instance;

        if (this.hasInitializationAwareProcessors) {
            const length = this.processors.length;
            let index = 0;
            for (; index < length; index++) {
                const processor = this.processors[index];
                if (likeInitializationAwareProcessor(processor) && processor.processAfterInitialization) {
                    const processed = processor.processAfterInitialization(name, result);
                    // `null` is the documented stop sentinel; other falsy
                    // values (`false`, `0`, `''`) are legitimate processed
                    // instances and must replace the running result.
                    if (processed === null) {
                        return result;
                    }
                    result = processed;
                }
            }
        }

        return result;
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
        let result: T | null = null;

        if (this.hasConstructionAwareProcessors) {
            const length = this.processors.length;
            let index = 0;
            for (; index < length; index++) {
                const processor = this.processors[index];
                if (likeConstructionAwareProcessor(processor) && processor.processBeforeConstruction) {
                    result = processor.processBeforeConstruction<T>(name, constructor, argumentsList);
                    // `null` is the documented "proceed with default
                    // construction" sentinel; other falsy values (`false`,
                    // `0`, `''`) are legitimate replacements and must reach
                    // `_create` instead of triggering default construction.
                    if (result === null) {
                        return result;
                    }
                }
            }
        }

        return result;
    }

    /**
     * Applies destruction-aware processors before an instance is destroyed.
     * @param name - The name of the instance.
     * @param instance - The instance to be destroyed.
     */
    protected _applyProcessorsBeforeDestruction(name: string, instance: unknown): void {
        if (this.hasDestructionAwareProcessors) {
            // Reverse registration order: teardown mirrors construction, where
            // processors apply in registration order.
            for (let index = this.processors.length - 1; index >= 0; index--) {
                const processor = this.processors[index];
                if (likeDestructionAwareProcessor(processor) && processor.processBeforeDestruction) {
                    processor.processBeforeDestruction(name, instance);
                }
            }
        }
    }

    /**
     * Applies initialization-aware processors before an instance is initialized.
     * @param name - The name of the instance.
     * @param instance - The instance to be initialized.
     * @returns The processed instance.
     * @typeParam T - The type of the instance.
     */
    protected _applyProcessorsBeforeInitialization<T>(name: string, instance: T): T {
        let result = instance;
        if (this.hasInitializationAwareProcessors) {
            const length = this.processors.length;
            let index = 0;
            for (; index < length; index++) {
                const processor = this.processors[index];
                if (likeInitializationAwareProcessor(processor) && processor.processBeforeInitialization) {
                    const processed = processor.processBeforeInitialization(name, result);
                    // `null` is the documented stop sentinel; other falsy
                    // values (`false`, `0`, `''`) are legitimate processed
                    // instances and must replace the running result.
                    if (processed === null) {
                        return result;
                    }
                    result = processed;
                }
            }
        }

        return result;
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

        let populateProperties = true,
            processedValue: T = instance,
            processedProperties: PropertyDescriptorMap | undefined,
            index: number;
        const { hasConstructionAwareProcessors } = this,
            length = this.processors.length;

        if (hasConstructionAwareProcessors) {
            populateProperties = this._applyProcessorsAfterConstruction<T>(name, instance);
        }
        if (!populateProperties) {
            return;
        }

        if (hasConstructionAwareProcessors) {
            index = 0;
            for (; index < length; index++) {
                const processor = this.processors[index];
                if (likeConstructionAwareProcessor(processor) && processor.processProperties) {
                    processedProperties = processor.processProperties(properties, name, processedValue);
                }
            }
        }

        if (processedProperties) {
            const props = processedProperties;
            keys(props).forEach(function (key) {
                defineProperty(processedValue as object, key, props[key]);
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
            (instance as FactoryAware).setFactory(this);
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

/**
 * A default implementation of {@link AbstractFactory}.
 * @example
 * ```ts
 * const factory = new DefaultFactory();
 * factory.setValue('foo', 123);
 * factory.getValue('foo'); //=> 123
 * factory.hasValue('foo'); //=> true
 * factory.deleteValue('foo');
 * factory.hasValue('foo'); //=> false
 * ```
 */
