/**
 * Application context, environment, and awareness interfaces.
 */
import { JSONObject } from '@ndigo/core';
import type { ChildNode, ParentNode } from '@ndigo/collections';
import type { z } from 'zod';
import { ContentSource, MessageSource, Theme, ThemeSource, likeContentSource, likeMessageSource } from '@ndigo/content';
import { like } from '@ndigo/util/types';
import { EventEmitter, likeEventEmitter, EventType, EventHandlers } from './event-emitter';
import type { ContextEvents } from './context-events';
import {
    ConfigurableFactory,
    Destroyable,
    likeDestroyable,
    likeFactory,
    likeRegistry,
    likeAwareAnd,
    Aware,
} from '@ndigo/factory';
import { EnvironmentSource, likeEnvironmentSource, ConfigurableEnvironment } from './environment';
import { ResourceLoader, likeResourceLoader } from './resource';
import type { Logger } from '@ndigo/log';

/**
 * Central application context: a hierarchical, configurable factory and event emitter.
 *
 * @example
 * ```ts
 * const ctx = new GenericApplicationContext('app');
 * ctx.register(AppConfig);
 * ctx.refresh();
 * ```
 */
export interface ApplicationContext
    extends
        ChildNode<ApplicationContext>,
        ParentNode<ApplicationContext>,
        ConfigurableFactory,
        ContentSource,
        MessageSource,
        Destroyable,
        EventEmitter,
        EnvironmentSource,
        ResourceLoader {
    /**
     * The timestamp when this context was created.
     */
    readonly createdTimestamp: number;
    /**
     * A read-only array of child contexts.
     */
    readonly children: readonly ApplicationContext[];
    /**
     * The unique identifier for this context.
     */
    readonly id: number;
    /**
     * Indicates if the context is currently active.
     */
    readonly isActive: boolean;
    /**
     * The name of this context.
     */
    readonly name: string;
    /**
     * The hierarchical path of this context within the application context tree.
     */
    readonly path: string;
    /**
     * The name of the theme associated with this context.
     */
    readonly themeName: string;

    /**
     * The parent context in the hierarchy.
     */
    parent: ApplicationContext | null;

    /**
     * The timestamp when this context was destroyed, if applicable.
     */
    destroyedTimestamp?: number;

    /**
     * Whether this context has been destroyed — its `close()` completed.
     */
    readonly destroyed: boolean;

    /**
     * Closes this application context and all of its descendants, then destroys associated resources.
     *
     * **Sequence:**
     * 1. Emits `'context:close'` on the closing context.
     * 2. Recursively calls `close()` on each direct child (depth-first).
     * 3. Invokes `onClose()` on the lifecycle processor, if one is configured.
     * 4. Destroys all registered factory values via `_destroyValues()`.
     * 5. Removes this context from its parent's children list.
     * 6. Emits `'context:destroy'` and marks `destroyed = true`.
     *
     * Calling `close()` on an already-destroyed context is a safe no-op.
     */
    close(): void;
    /**
     * The lexical-disposal twin of {@link Destroyable.destroy}: releases the
     * context through `close()` when the context is bound with `using`.
     *
     * `Symbol.dispose` marks *caller-owned* lifetimes — a context created and
     * bound in a test or a script. A context registered inside another
     * context is released by its parent's close cascade; do not bind such a
     * context with `using`.
     */
    [Symbol.dispose](): void;
    /**
     * Retrieves a theme by name.
     * @param name - The optional name of the theme to retrieve. If not provided, the context's default theme is used.
     * @returns The requested theme.
     */
    getTheme(name?: string): Theme;

    /**
     * Returns a logger backed by the shared `LoggerFactory`. When `name` is
     * omitted the context's own name is used, so a component's logger is
     * identifiable in the `/loggers` actuator endpoint.
     *
     * The returned logger participates in the active OpenTelemetry span
     * (traceId/spanId stamping) just like a module-level `getLogger(...)`,
     * so records from either API correlate to the same trace tree.
     *
     * @param name - Optional logger name. Defaults to the context name.
     * @returns A `Logger` handle following the factory's current settings.
     */
    getLogger(name?: string): Logger;
    /**
     * Checks if this context has a specific child context.
     * @param node - The application context to check for.
     * @returns True if the context is a child, false otherwise.
     */
    hasChild(node: ApplicationContext): boolean;
    /**
     * Creates a new child application context.
     * @param name - The optional name for the new child context.
     * @param data - Optional initial data for the child context.
     * @returns The newly created child application context.
     */
    newChild(name?: string, data?: JSONObject): ApplicationContext;
    /**
     * Activates the application context and runs the full initialization lifecycle.
     *
     * **Sequence:**
     * 1. Emits `'context:preparing'` — processors may register additional entries.
     * 2. Runs all registered `LifecycleCoordinator` and `EntryRegistryProcessor` instances.
     * 3. Emits `'context:refresh'` — signals that the context is fully active.
     * 4. Sets `isActive` to `true`.
     *
     * Calling `refresh()` on an already-active context is a safe no-op.
     */
    refresh(): void;
    /**
     * Removes a child context from this context.
     * @param node - The child application context to remove.
     * @returns True if the child was successfully removed, false otherwise.
     */
    removeChild(node: ApplicationContext): boolean;

    /**
     * Resolves a schema-typed configuration value from the context's
     * environment — convenience mirror of
     * `Environment.typedConfig` for context-held callers.
     *
     * @param prefix - Property prefix (a keypath for scalar schemas).
     * @param schema - The zod schema describing the value.
     * @returns The parsed typed value, or `undefined` when absent.
     */
    typedConfig<S extends z.ZodType>(prefix: string, schema: S): z.infer<S> | undefined;

    /**
     * Typed event overloads: lifecycle events deliver their
     * {@link ContextEvents} payloads to the listener; any other event type
     * falls through to the raw `EventEmitter` surface.
     * @example
     * ```ts
     * context.on('context:refresh', (refreshed) => refreshed.isActive); // typed
     * context.on('custom:event', (...data: unknown[]) => {});            // raw
     * ```
     */
    /** Registers a typed listener. @param type - Event type. @param listener - Listener. @returns This. */
    on<K extends keyof ContextEvents>(type: K, listener: (...payload: ContextEvents[K]) => void): this;
    /** Registers a listener. @param type - Event type. @param listener - Listener. @returns This. */
    on(type: EventType | EventHandlers, listener?: Function): this;
    /** Removes a typed listener. @param type - Event type. @param listener - Listener. @returns This. */
    off<K extends keyof ContextEvents>(type: K, listener: (...payload: ContextEvents[K]) => void): this;
    /** Removes a listener. @param type - Event type. @param listener - Listener. @returns This. */
    off(type: EventType, listener: Function): this;
    /** Emits a typed event. @param type - Event type. @param payload - Payload. @returns Whether a listener ran. */
    emit<K extends keyof ContextEvents>(type: K, ...payload: ContextEvents[K]): boolean;
    /** Emits an event. @param type - Event type. @param data - Data. @returns Whether a listener ran. */
    emit(type: EventType, ...data: unknown[]): boolean;
}

/**
 * Interface to be implemented by any object that wishes to be notified of the {@link ApplicationContext|ApplicationContext} that it runs in.
 *
 * Implementing this interface makes sense for example when an object requires access to a set of collaborating values.
 *
 * This interface can also be implemented if an object needs access to file resources, i.e. wants to call {@link ResourceLoader#getResource|getResource}, wants to emit an application event, or requires access to the {@link ContentSource|ContentSource}. However, it is preferable to implement the more specific `ResourceLoaderAware`, `ApplicationEventEmitterAware` or `ContentSourceAware` interface in such a specific scenario.
 *
 * `AsApplicationContextAware` is a convenience mixin for application objects, implementing this interface.
 *
 * @example
 * ```ts
 * const service: ApplicationContextAware = new OrderService();
 * service.setApplicationContext(applicationContext);
 * ```
 */
export interface ApplicationContextAware extends Aware {
    /**
     * The ApplicationContext injected by `ApplicationContextAwareProcessor`.
     * Present after `setApplicationContext` runs; undefined before injection.
     * Implementations that model "unset" as `null` remain assignable.
     */
    readonly applicationContext?: ApplicationContext | null;

    /**
     * Set the ApplicationContext that this object runs in. Normally this call will be used to initialize the object.
     *
     * Invoked after population of normal value properties but before an `init` callback.
     * @param applicationContext - The ApplicationContext to be used by this object.
     */
    setApplicationContext(applicationContext: ApplicationContext): void;
}

/**
 * Interface to be implemented by any object that wishes to be notified of a
 * {@link Logger|Logger} (typically obtained from the owning
 * {@link ApplicationContext|ApplicationContext}) that it runs in.
 *
 * Implementing this interface lets the context inject a logger during
 * initialization, mirroring the other `*Aware` interfaces. Prefer this over
 * module-level `getLogger(...)` in application components so the logger can be
 * reconfigured and tested through the context; framework internals and leaf
 * packages may keep using the module-level API.
 *
 * `AsLoggerAware` is a convenience mixin implementing this interface.
 *
 * @example
 * ```ts
 * const logger: LoggerAware = new OrderComponent();
 * logger.setLogger(applicationContext.getLogger());
 * ```
 */
export interface LoggerAware extends Aware {
    /**
     * The Logger injected by the context, when available.
     */
    readonly logger?: Logger;

    /**
     * Set the Logger that this object runs with.
     *
     * Invoked after population of normal value properties but before an
     * `init` callback.
     * @param logger - The Logger to be used by this object.
     */
    setLogger(logger: Logger): void;
}

/**
 * Returns whether a value behaves like a logger-aware object.
 */
export const likeLoggerAware = likeAwareAnd(like({ setLogger: Function })) as (value: unknown) => value is LoggerAware;

/**
 * Mutable application-context variant used during configuration.
 *
 * @example
 * ```ts
 * const ctx: ConfigurableApplicationContext = new GenericApplicationContext('app');
 * ctx.register(AppConfig);
 * ctx.refresh();
 * ```
 */
export interface ConfigurableApplicationContext extends ApplicationContext {
    /**
     * Replaces the content source used by this context.
     * @param contentSource - The content source.
     */
    setContentSource(contentSource: ContentSource): void;
    /**
     * Replaces the message source used by this context.
     * @param messageSource - The message source.
     */
    setMessageSource(messageSource: MessageSource): void;
    /**
     * Replaces the environment used by this context.
     * @param environment - The environment.
     */
    setEnvironment(environment: ConfigurableEnvironment): void;
    /**
     * Updates the context identifier.
     * @param id - The id.
     */
    setId(id: number): void;
    /**
     * Updates the context name.
     * @param name - The name.
     */
    setName(name: string): void;
    /**
     * Reassigns the parent context and keeps the child list in sync.
     * @param parent - The parent context.
     */
    setParent(parent: ApplicationContext): void;
    /**
     * Updates the default theme name.
     * @param themeName - The theme name.
     */
    setThemeName(themeName: string): void;
    /**
     * Replaces the theme source used by this context.
     * @param themeSource - The theme source.
     */
    setThemeSource(themeSource: ThemeSource): void;
}

/**
 * Central interface to provide configuration for an application.
 * An ApplicationContext provides:
 * * Factory methods for accessing application components.
 * * The ability to load file resources in a generic fashion.
 * * The ability to emit events to registered listeners.
 * * The ability to resolve content.
 * * Inheritance from a parent context unless it is the root context.
 *
 * In addition to standard {@link Factory|Factory} lifecycle capabilities, `ApplicationContext` implementations detect and invoke `ApplicationContextAware` values as well as `ResourceLoaderAware`.
 */

/**
 * Interface to be implemented by any object that wishes to be notified of the {@link ApplicationContext|ApplicationContext} that it runs in.
 *
 * Implementing this interface makes sense for example when an object requires access to a set of collaborating values.
 *
 * This interface can also be implemented if an object needs access to file resources, i.e. wants to call {@link ResourceLoader#getResource|getResource}, wants to emit an application event, or requires access to the {@link ContentSource|ContentSource}. However, it is preferable to implement the more specific `ResourceLoaderAware`, `ApplicationEventEmitterAware` or `ContentSourceAware` interface in such a specific scenario.
 *
 * `AsApplicationContextAware` is a convenience mixin for application objects, implementing this interface.
 */

/**
 * Set the ApplicationContext that this object runs in. Normally this call will be used to initialize the object.
 *
 * Invoked after population of normal value properties but before an `init` callback.
 * @param context - The ApplicationContext to be used by this object.
 */

/**
 * Returns whether a value behaves like an application context.
 *
 * @param value - The value to test.
 * @returns `true` when the value looks like an application context.
 */
export const likeApplicationContext = (value: unknown): value is ApplicationContext =>
    likeContentSource(value) &&
    likeMessageSource(value) &&
    likeDestroyable(value) &&
    likeEnvironmentSource(value) &&
    likeEventEmitter(value) &&
    likeFactory(value) &&
    likeRegistry(value) &&
    likeResourceLoader(value);

/**
 * Returns whether a value can receive an application context.
 *
 * @param value - The value to test.
 * @returns `true` when the value looks like an application context aware.
 */
export const likeApplicationContextAware = likeAwareAnd(like({ setApplicationContext: Function })) as (
    value: unknown
) => value is ApplicationContextAware;

// GenericApplicationContext extends AsEventEmitter(AsModuleResourceLoader(DefaultFactory))
// which provides EventEmitter and ResourceLoader functionality via mixins.
// TypeScript 5.7 has stricter checking for mixin implementations, so we don't explicitly
// declare 'implements ConfigurableApplicationContext' here - the mixin chain provides it.
