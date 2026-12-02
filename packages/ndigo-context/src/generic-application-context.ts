/**
 * Generic application context implementation.
 *
 * `GenericApplicationContext` is the default `ApplicationContext` implementation:
 * it wires property sources, bean definitions, lifecycle processors, and event
 * emission. Create one per module/feature and refresh it to materialize beans.
 *
 * @example
 * ```ts
 * const ctx = new GenericApplicationContext('feature');
 * ctx.refresh();
 * ```
 */
import { toError } from '@ndigo/util';
import { JSONObject } from '@ndigo/core';
import {
    ContentSource,
    LanguageCode,
    MessageParams,
    MessageSource,
    StaticContentSource,
    Theme,
    ThemeSource,
    StaticThemeSource,
} from '@ndigo/content';
import { AsEventEmitter } from './event-emitter';
import {
    DefaultLifecycleCoordinator,
    LifecycleCoordinator,
    likeEntryRegistryProcessor,
    DefaultFactory,
    Factory,
    RefreshScope,
} from '@ndigo/factory';
import { Environment, StandardEnvironment, ConfigurableEnvironment, CONFIG_REFRESH_EVENT } from './environment';
import { AsModuleResourceLoader } from './resource';
import { ApplicationContext } from './context-interfaces';
import { defineProperty, ownKeys } from './context-shared';
import { ApplicationContextAwareProcessor } from './application-context-aware-processor';
import { LifecycleAnnotationProcessor } from '@ndigo/factory';
import { resolveSchemaConfig } from './schema-config';
import type { z } from 'zod';
import { getLogger, type Logger, LoggerFactory, levelToSeverityNumber } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';

const logger = getLogger('ndigo-context:application-context');

let uuid = 0;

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
export class GenericApplicationContext extends AsEventEmitter(AsModuleResourceLoader(DefaultFactory)) {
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

    #children: GenericApplicationContext[];
    #contentSource: ContentSource;
    #customThemeSource: boolean;
    #environment: Environment | null;
    #refreshEnvironment: ConfigurableEnvironment | null = null;
    #refreshListener: (() => void) | null = null;
    #refreshFailHandler: ((error: Error) => void) | null = null;
    #id!: number;
    #isActive: boolean;
    #lifecycleCoordinator: LifecycleCoordinator | null;
    #messageSource: MessageSource | null;
    #name: string;
    #parent: ApplicationContext | null;
    #themeName: string;
    #themeSource: ThemeSource | null;

    /** Timestamp when the context was created. */
    createdTimestamp!: number;
    /** Whether the context has been destroyed. */
    destroyed!: boolean;
    /** Timestamp when the context was destroyed. */
    destroyedTimestamp?: number;

    /**
     * The lazily created environment for this context.
     */
    get environment(): Environment {
        if (!this.#environment) {
            this.#environment = this._createEnvironment();
            this.#wireRefreshScope(this.#environment as ConfigurableEnvironment);
        }
        return this.#environment;
    }

    /**
     * Schema-typed configuration read off the context environment.
     * @param prefix - The prefix.
     * @param schema - The schema.
     * @returns The value.
     */
    typedConfig<S extends z.ZodType>(prefix: string, schema: S): z.infer<S> | undefined {
        return resolveSchemaConfig(schema, prefix, this.environment);
    }

    /**
     * The content source used to resolve theme content.
     */
    get contentSource(): ContentSource {
        return this.#contentSource;
    }

    /**
     * The direct child contexts.
     */
    get children(): readonly ApplicationContext[] {
        return this.#children;
    }

    /**
     * The stable identifier assigned at construction.
     */
    get id(): number {
        return this.#id;
    }

    /**
     * Indicates whether the context has been refreshed and not yet closed.
     */
    get isActive(): boolean {
        return this.#isActive;
    }

    /**
     * The configured context name.
     */
    get name(): string {
        return this.#name;
    }

    /**
     * The current parent context.
     */
    get parent(): ApplicationContext | null {
        return this.#parent;
    }

    /**
     * The slash-delimited hierarchy path from the root to this context.
     */
    get path(): string {
        const path: string[] = [];
        // eslint-disable-next-line no-this-alias -- cursor walks the parent chain; not a scope-escape alias
        let ctx: ApplicationContext = this;

        // eslint-disable-next-line no-unused-expressions -- guarded dispatch: include name only when present
        this.name && path.unshift(this.name);

        while (ctx.parent) {
            ctx = ctx.parent;
            path.unshift(ctx.name);
        }

        return path.join('/');
    }

    /**
     * The default theme name associated with this context.
     */
    get themeName(): string {
        return this.#themeName;
    }

    /**
     * Creates a new application context.
     *
     * @param name - The optional context name.
     * @param data - Optional initial values to register.
     */
    constructor(name?: string, data?: JSONObject) {
        super();

        this.#contentSource = new StaticContentSource();
        this.#children = [];
        this.#customThemeSource = false;
        this.#environment = null;
        this.#isActive = false;
        this.#lifecycleCoordinator = null;
        this.#messageSource = null;
        this.#name = name ?? '';
        this.#parent = null;
        this.#themeName = 'default';
        this.#themeSource = null;

        this.setId(++uuid);

        defineProperty(this, 'createdTimestamp', {
            value: Date.now(),
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'root', {
            value: this,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'destroyed', {
            value: false,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'destroyedTimestamp', {
            value: -1,
            configurable: true,
            enumerable: false,
            writable: false,
        });

        if (data) {
            for (const key in data) {
                this.setValue(key, data[key]);
            }
        }
    }

    /**
     * Closes the context and all descendants.
     *
     * Teardown sequence: emit `context:close`, close each child, run the
     * lifecycle processor's `onClose`, destroy managed values, detach the
     * environment refresh subscription ({@link unsubscribeRefresh}), unhook
     * from the parent, mark `destroyed`/`destroyedTimestamp`, emit
     * `context:destroy`, then remove every listener.
     *
     * Exception-safe: a throwing listener or teardown hook is
     * reported and swallowed so the remaining steps still run — `destroyed`
     * is always set and children/entries are still torn down. Exceptions from
     * `context:close`/`context:destroy` listeners otherwise abort teardown
     * mid-way (the emitter re-throws when no `error` listener is attached).
     */
    close(): void {
        if (this.destroyed) {
            return;
        }

        try {
            this.emit('context:close', this);
        } catch (error) {
            this.#reportTeardownError(error);
        }

        // eslint-disable-next-line unicorn/no-useless-spread -- snapshot is required: child.close() splices this.#children via removeChild during iteration
        for (const child of [...this.#children]) {
            try {
                child.close();
            } catch (error) {
                this.#reportTeardownError(error);
            }
        }

        try {
            this.#lifecycleCoordinator?.onClose(this);
        } catch (error) {
            this.#reportTeardownError(error);
        }
        try {
            this._destroyValues();
        } catch (error) {
            this.#reportTeardownError(error);
        }
        // ARC-6: a closed context must not stay reachable through the
        // environment — later config:refresh events must not write into it.
        try {
            this.unsubscribeRefresh();
        } catch (error) {
            this.#reportTeardownError(error);
        }
        if (this.parent instanceof GenericApplicationContext) {
            try {
                this.parent.removeChild(this);
            } catch (error) {
                this.#reportTeardownError(error);
            }
        }

        defineProperty(this, 'destroyed', {
            value: true,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'destroyedTimestamp', {
            value: Date.now(),
            configurable: true,
            enumerable: false,
            writable: false,
        });

        this.#isActive = false;
        try {
            this.emit('context:destroy', this);
        } catch (error) {
            this.#reportTeardownError(error);
        }

        for (const eventType of this.eventTypes()) {
            const listeners = this.listeners(eventType);
            for (const listener of listeners) {
                this.off(eventType, listener);
            }
        }
    }

    /**
     * Reports a teardown failure and swallows it so close() can continue
     * Teardown is best-effort by contract: every step must run.
     *
     * @param error - The error thrown by a teardown listener or hook.
     */
    #reportTeardownError(error: unknown): void {
        logger.error(
            `[ndigo-context] error during teardown of "${this.#name ?? 'context'}"; teardown continues`,
            toError(error)
        );
    }

    /**
     * Releases this context's resources.
     */
    destroy(): void {
        this.close();
    }

    /**
     * The `using` twin of `close()`: `using ctx = ...` releases the context at
     * scope exit. Identical to `close()` — terminal, idempotent, synchronous.
     */
    [Symbol.dispose](): void {
        this.close();
    }

    /**
     * Resolves content locally and then delegates to the parent if needed.
     * Missing content resolves to the key itself, matching the content
     * layer's fallback convention.
     *
     * @param key - The content key.
     * @param language - The language identifier.
     * @returns The resolved content.
     */
    async getContent(key: string, language: string | LanguageCode): Promise<string> {
        const local = this.#contentSource ? await this.#contentSource.getContent(key, language) : undefined;

        if (local !== undefined && local !== key) {
            return local;
        }

        if (this.parent) {
            return this.parent.getContent(key, language);
        }

        return local ?? key;
    }

    /**
     * Resolves and formats a message, delegating to the registered message
     * source when present, the content source otherwise, and the parent
     * context last.
     *
     * @param key - The message key to resolve.
     * @param params - Optional formatting parameters.
     * @param language - The language to use.
     * @returns The formatted message, or the key when nothing resolves it.
     */
    async getMessage(key: string, params?: MessageParams, language?: string | LanguageCode): Promise<string> {
        let value: string | undefined;
        if (this.#messageSource) {
            value = await this.#messageSource.getMessage(key, params, language);
        }
        if (value === undefined || value === key) {
            value = await this.#contentSource.getContent(key, language ?? '');
        }
        if (value !== undefined && value !== key) {
            return value;
        }
        if (this.parent) {
            const parentValue = await this.parent.getMessage(key, params, language);
            if (parentValue !== undefined && parentValue !== key) {
                return parentValue;
            }
        }
        return key;
    }

    /**
     * Resolves a theme by name or the default theme.
     *
     * @param name - Optional theme name.
     * @returns The resolved theme.
     */
    getTheme(name?: string): Theme {
        if (!this.#themeSource) {
            this.#themeSource = this._createThemeSource();
        }

        return this.#themeSource.getTheme(name || this.#themeName);
    }

    /**
     * Returns a logger backed by the shared `LoggerFactory`. When `name` is
     * omitted the context's own name is used.
     *
     * The returned logger is context-aware: when a span is active its
     * records carry the span's `traceId`/`spanId`, so a module-level
     * `getLogger(...)` and a context-injected logger correlate to the same
     * trace tree.
     *
     * @param name - Optional logger name. Defaults to the context name.
     * @returns A `Logger` handle following the factory's current settings.
     */
    getLogger(name?: string): Logger {
        return getLogger(name || this.#name);
    }

    /**
     * Returns whether the given context is a direct child.
     *
     * @param node - The application context to check for.
     * @returns `true` when the context is a child, false otherwise.
     */
    hasChild(node: ApplicationContext): boolean {
        return this.#children.includes(node as GenericApplicationContext);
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

    /**
     * Initializes the context lifecycle if it is not already active.
     */
    refresh(): void {
        if (this.#isActive) {
            return;
        }

        this.emit('context:preparing', this);

        this._prepareFactory();
        this._postProcessFactory();
        this._invokeRegistryProcessors();
        this._finishFactoryInitialization();
        this._onRefresh();
        this._applyLoggingConfig();

        if (!this.#lifecycleCoordinator) {
            this.#lifecycleCoordinator = new DefaultLifecycleCoordinator();
        }

        this.#lifecycleCoordinator.onRefresh(this);
        this.#isActive = true;
        this.emit('context:refresh', this);
    }

    /**
     * Removes a child from the direct child list.
     *
     * @param node - The child application context to remove.
     * @returns `true` when the child was successfully removed, false otherwise.
     */
    removeChild(node: ApplicationContext): boolean {
        const index = this.#children.indexOf(node as GenericApplicationContext);

        if (index === -1) {
            return false;
        }

        this.#children.splice(index, 1);
        return true;
    }

    /**
     * Replaces the content source used by this context.
     * @param contentSource - The content source.
     */
    setContentSource(contentSource: ContentSource): void {
        this.#contentSource = contentSource;

        if (!this.#customThemeSource) {
            this.#themeSource = null;
        }
    }

    /**
     * Replaces the message source used by message lookups.
     *
     * @param messageSource - The message source to attach.
     */
    setMessageSource(messageSource: MessageSource): void {
        this.#messageSource = messageSource;
    }

    /**
     * Replaces the environment used by this context.
     * @param environment - The environment.
     */
    setEnvironment(environment: ConfigurableEnvironment): void {
        this.unsubscribeRefresh();
        this.#environment = environment;
        this.#wireRefreshScope(environment);
    }

    /**
     * Wires the registered `refresh` scope's `clear()` to the environment's
     * `config:refresh` event: refresh-scoped entries re-create from
     * their factories when the environment refreshes. Re-subscribing on a new
     * environment detaches the previous subscription (listener identity
     * tracked).
     *
     * A fail-loud `'error'` handler is registered alongside the refresh
     * listener: the emitter re-dispatches listener exceptions as
     * `'error'` events, and with no handler those would vanish — a throwing
     * `@destroyable` teardown or rebind failure must reach the console, not
     * silently half-apply a refresh.
     */
    #wireRefreshScope(environment: ConfigurableEnvironment): void {
        const refreshScope = this.getScope('refresh');
        if (refreshScope instanceof RefreshScope) {
            this.#refreshListener = () => refreshScope.clear();
            this.#refreshFailHandler = (error: Error) => {
                logger.error(
                    `[ndigo-context] config:refresh listener failed (${this.#name ?? 'context'}): the refresh ` +
                        'may have half-applied — see the exception below.',
                    error
                );
            };
            environment.on(CONFIG_REFRESH_EVENT, this.#refreshListener);
            environment.on('error', this.#refreshFailHandler);
            this.#refreshEnvironment = environment;
        }
    }

    /**
     * Detaches the refresh listener and its fail-loud handler from the wired
     * environment: a closed context must not stay reachable through
     * the environment, and a later `refresh()` must not write into it.
     */
    unsubscribeRefresh(): void {
        if (this.#refreshEnvironment && this.#refreshListener) {
            this.#refreshEnvironment.off(CONFIG_REFRESH_EVENT, this.#refreshListener);
        }
        if (this.#refreshEnvironment && this.#refreshFailHandler) {
            this.#refreshEnvironment.off('error', this.#refreshFailHandler);
        }
        this.#refreshEnvironment = null;
        this.#refreshListener = null;
        this.#refreshFailHandler = null;
    }

    /**
     * Updates the identifier assigned to this context.
     * @param id - The id.
     */
    setId(id: number): void {
        this.#id = id;
    }

    /**
     * Updates the context name.
     * @param name - The name.
     */
    setName(name: string): void {
        this.#name = name;
    }

    /**
     * Reassigns the parent context and keeps the child list in sync.
     * @param parent - The parent context.
     */
    setParent(parent: ApplicationContext): void {
        if (this.#parent instanceof GenericApplicationContext) {
            this.#parent.removeChild(this);
        }

        this.#parent = parent;

        if (parent instanceof GenericApplicationContext && !parent.hasChild(this)) {
            parent.#children.push(this);
        }

        // Wire the factory parent chain so getValue/hasValue walk up through context hierarchy
        super.setParent(parent as Factory);

        defineProperty(this, 'root', {
            value: this.#resolveRoot(),
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Updates the default theme name.
     * @param themeName - The theme name.
     */
    setThemeName(themeName: string): void {
        this.#themeName = themeName;
    }

    /**
     * Replaces the theme source used by this context.
     * @param themeSource - The theme source.
     */
    setThemeSource(themeSource: ThemeSource): void {
        this.#customThemeSource = true;
        this.#themeSource = themeSource;
    }

    /** Creates the environment for this context. */
    protected _createEnvironment(): Environment {
        return new StandardEnvironment();
    }

    /** Creates the theme source for this context. */
    protected _createThemeSource(): ThemeSource {
        return new StaticThemeSource(
            [
                {
                    name: this.#themeName,
                    contentSource: this.#contentSource,
                },
            ],
            this.#themeName
        );
    }

    /**
     * Destroys managed values in reverse creation order — teardown mirrors
     * construction, so dependents release before the dependencies they
     * resolved.
     */
    protected _destroyValues(): void {
        const names: Set<string> = new Set();

        for (const key of ownKeys(this)) {
            if (typeof key !== 'string') {
                continue;
            }

            if (key.startsWith('$')) {
                // Constructor-registered entries (`$name` holds the constructor);
                // destroyValue resolves the instance from the scope.
                names.add(key.slice(1));
            } else if (this.hasInstance(key)) {
                // Plain-instance entries (`@entry` results and `setValue`
                // values). Every managed value is released — processors may
                // attach to a value with no release method. Container
                // references (`root` may point at an ancestor context) never
                // qualify.
                const value = this[key];
                if (!(value instanceof GenericApplicationContext)) {
                    names.add(key);
                }
            }
        }

        for (const name of this._destructionOrder(names)) {
            if (!name) continue;
            // One entry's destroy failure must not strand the rest of
            // the managed values — isolate and report each.
            try {
                this.destroyValue(name);
            } catch (error) {
                this.#reportTeardownError(error);
            }
        }
    }

    /** Finishes factory initialization. */
    protected _finishFactoryInitialization(): void {
        for (const key of ownKeys(this)) {
            if (typeof key !== 'string' || !key.startsWith('$')) {
                continue;
            }

            const name = key.slice(1);

            // FACTORY-12: only eagerly instantiate scopes that support it —
            // hash/route scopes have no active key at refresh (getValue would
            // throw) and prototype entries would be created then discarded.
            // Singleton/refresh/custom scopes stay eager.
            if (name && this.hasValue(name) && this.shouldEagerlyInstantiate(name)) {
                this.getValue(name);
            }
        }
    }

    /** Hook invoked on refresh. */
    protected _onRefresh(): void {}

    /**
     * Applies logging settings from the environment, if present.
     *
     * Reads optional `logging.type` ('console' | 'open-telemetry' | 'none'),
     * `logging.threshold` (a level name, e.g. 'debug'/'info'/'warn'/'error'),
     * and `logging.contextAware` (boolean) from the environment and forwards
     * them to `LoggerFactory`. Absent keys leave the current (default)
     * settings untouched, so module-level `getLogger(...)` and context-injected
     * loggers keep their defaults when no logging config is supplied.
     *
     * Ownership (ARC-03): `LoggerFactory` is process-global, so only a ROOT
     * context (no parent) configures it — a child or feature context that
     * refreshes later must not reconfigure logging for unrelated contexts.
     * Two independent root contexts in one process are outside this guard:
     * the later refresh wins, which is why boot wiring (a single root)
     * remains the recommended place for logging configuration.
     */
    protected _applyLoggingConfig(): void {
        if (this.#parent !== null) {
            return;
        }
        try {
            const type = this.environment.getProperty('logging.type');
            const threshold = this.environment.getProperty('logging.threshold');
            const contextAware = this.environment.getProperty('logging.contextAware');

            const settings: {
                type?: 'console' | 'open-telemetry' | 'none';
                threshold?: ReturnType<typeof levelToSeverityNumber>;
                contextAware?: boolean;
            } = {};
            if (typeof type === 'string' && (type === 'console' || type === 'open-telemetry' || type === 'none')) {
                settings.type = type;
            }
            if (typeof threshold === 'string') {
                settings.threshold = levelToSeverityNumber(threshold);
            }
            if (typeof contextAware === 'boolean') {
                settings.contextAware = contextAware;
            }
            if (Object.keys(settings).length > 0) {
                LoggerFactory.configure(settings as Parameters<typeof LoggerFactory.configure>[0]);
            }
        } catch (error) {
            // Logging config is optional; never fail refresh because of it —
            // but report the ignored value instead of swallowing silently.
            this.getLogger('ndigo-context').warn(`Ignoring invalid logging configuration: ${getErrorMessage(error)}`);
        }
    }

    /** Post-processes the factory. */
    protected _postProcessFactory(): void {}

    /** Prepares the factory. */
    protected _prepareFactory(): void {
        const hasAwareProcessor = this.processors.some(
            (processor) => processor instanceof ApplicationContextAwareProcessor
        );

        if (!hasAwareProcessor) {
            this.addProcessor(new ApplicationContextAwareProcessor(this));
        }

        const hasLifecycleAnnotationProcessor = this.processors.some(
            (processor) => processor instanceof LifecycleAnnotationProcessor
        );

        if (!hasLifecycleAnnotationProcessor) {
            this.addProcessor(new LifecycleAnnotationProcessor());
        }
    }

    /** Invokes registry processors. */
    protected _invokeRegistryProcessors(): void {
        const { processors } = this;
        const length = processors.length;

        for (let index = 0; index < length; index++) {
            const processor = processors[index];

            if (likeEntryRegistryProcessor(processor)) {
                processor.processEntryRegistry(this);
            }
        }
    }

    #resolveRoot(): ApplicationContext {
        // eslint-disable-next-line no-this-alias -- cursor walks the parent chain; not a scope-escape alias
        let root: ApplicationContext = this;

        while (root.parent) {
            root = root.parent;
        }

        return root;
    }
}
