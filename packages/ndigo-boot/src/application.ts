/**
 * Application bootstrap and lifecycle: environment preparation, context
 * creation, and shutdown.
 */
import { ConfigurableApplicationContext, ConfigurableEnvironment, Emitter, StandardEnvironment } from '@ndigo/context';
import type { EnvironmentCustomizer, RemotePropertySource, RemoteSourceInit, SecretDecryptor } from '@ndigo/context';
import { IllegalStateError, JSONObject } from '@ndigo/core';
import { toError } from '@ndigo/util';
import type { EntryProcessor } from '@ndigo/factory';
import { z } from 'zod';
import { configureProfiles, configurePropertySources, prepareEnvironment } from './_application-environment';
import { prepareApplicationContext } from './_application-context';
import { ApplicationRefreshScope } from './_application-refresh-scope';
import { ApplicationSettings } from './_application-settings';
import type { StandardConfigFileLoader } from './config-file-loader';

/**
 * Class that can be used to bootstrap and launch an application.
 *
 * @param name - The name of the application


 *
 * @example
 * ```ts
 * import { Application } from '@ndigo/boot';
 *
 * class AppConfig {}
 *
 * const application = new Application([AppConfig]);
 * application.setName('demo');
 * const context = await application.run();
 *
 * console.log(context.name); // 'demo'
 * console.log(context.isActive); // true
 * ```
 */
export class Application extends Emitter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "Application".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object Application]"
     */
    get [Symbol.toStringTag](): string {
        return 'Application';
    }

    readonly #config: ApplicationSettings;
    readonly #refreshScope = new ApplicationRefreshScope();
    // The context created by `_prepareContext` during `run()`; closed in
    // `run()`'s catch when boot fails after creation, cleared once boot succeeds.
    #pendingContext: ConfigurableApplicationContext | null = null;

    /**
     * The active remote config source, when configured.
     *
     * @returns The wired source, or `null` when no `configServer` is configured.
     */
    get configServerSource(): RemotePropertySource | null {
        return this.#config.configServerSource;
    }

    /**
     * Gets the source classes registered with this application bootstrapper.
     *
     * @returns The registered source classes.
     */
    get sources() {
        return this.#config.sources;
    }

    /**
     * Creates an application bootstrapper for the given source classes.
     *
     * @param sources - Source classes that will be registered when the application runs.
     */
    constructor(sources: Function[]) {
        super();
        this.#config = new ApplicationSettings(sources);
    }

    /**
     * Runs the application and refreshes a new application context.
     *
     * @param args - Command-line arguments used while preparing the environment.
     * @returns The refreshed application context.
     * @throws When application startup fails.
     */
    async run(...args: string[]): Promise<ConfigurableApplicationContext> {
        try {
            const environment = await this._prepareEnvironment(args);
            const context = this._prepareContext(environment, args);
            // Start remote-config polling once boot fully succeeded; stop it when
            // the returned context closes (D-6 lifecycle) so tests and shutdown
            // are clean.
            if (this.#config.configServerSource && this.#config.configServer?.pollMs) {
                this.#config.configServerSource.start();
                context.on('context:close', () => this.#config.configServerSource?.stop());
            }
            this.emit('started', context);
            // Boot succeeded — the caller now owns the context.
            this.#pendingContext = null;
            return context;
        } catch (error: unknown) {
            // A boot failure after context creation (binding, validation,
            // route scan) must not leak the context's listeners/entries — close
            // it first, then run the remaining cleanup.
            this.#pendingContext?.close();
            this.#pendingContext = null;
            this.#refreshScope.detach();
            // A polling source started before a later boot failure has no context
            // to stop it — tear it down here to avoid dangling intervals.
            this.#config.configServerSource?.stop();
            const failure = toError(error);
            // Surface the underlying reason in the outer message (e.g. the
            // config-server URL on an `optional: false` fetch failure), while
            // keeping the original error reachable as `cause`.
            throw new IllegalStateError(`Application startup failed: ${failure.message}`, { cause: failure });
        }
    }

    /**
     * Sets the environment that will be reused instead of creating a new one.
     *
     * @param environment - The environment to reuse.
     */
    setEnvironment(environment: ConfigurableEnvironment): void {
        this.#config.environment = environment;
    }

    /**
     * Sets the application name used when the application context is created.
     *
     * @param name - The application name.
     */
    setName(name: string): void {
        this.#config.name = name;
    }

    /**
     * Replaces the active profiles that will be applied before the context refreshes.
     *
     * @param profiles - The profile names to activate.
     */
    setProfiles(...profiles: string[]): void {
        this.#config.profiles = profiles;
    }

    /**
     * Sets the property sources that will be added during environment preparation.
     *
     * @param properties - Property values to expose to the application environment.
     */
    setProperties(properties: JSONObject): void {
        this.#config.properties = properties;
    }

    /**
     * Sets the config-file loader used during environment preparation.
     *
     * @param loader - The loader, or `null` to disable file loading.
     */
    setConfigFileLoader(loader: StandardConfigFileLoader | null): void {
        this.#config.configFileLoader = loader;
    }

    /**
     * Registers environment customizers, applied in registration order after
     * the environment is prepared and before the context reads it.
     *
     * @param customizers - The customizers to run.
     */
    setCustomizers(customizers: readonly EnvironmentCustomizer[]): void {
        this.#config.customizers = [...customizers];
    }

    /**
     * Registers entry processors, applied to every entry instance the
     * context creates — including constructor entries eagerly created at
     * refresh end (`_finishFactoryInitialization`). Registration replaces
     * any previous processors (chained `processors(...)` calls do not
     * accumulate). Register at most one `@ndigo/advice` interception
     * processor (see `ApplicationBuilder.processors`).
     *
     * @param processors - The entry processors to register on the context
     *   before it refreshes.
     */
    setEntryProcessors(processors: readonly EntryProcessor[]): void {
        this.#config.entryProcessors = [...processors];
    }

    /**
     * Sets a zod schema the prepared environment must satisfy (fail-loud boot).
     *
     * @param schema - The zod object schema of the environment's shape.
     */
    setValidationSchema(schema: z.ZodType): void {
        this.#config.schema = schema;
    }

    /**
     * Sets the default property source (lowest precedence; always present).
     *
     * @param defaults - The default property values.
     */
    setDefaults(defaults: JSONObject): void {
        this.#config.defaults = defaults;
    }

    /**
     * Attaches an at-rest secret decryptor.
     *
     * Applied to the prepared environment in `_prepareEnvironment` (before the
     * context reads it), so `{cipher:...}` values resolve to plaintext for
     * `@configurationProperties` binding and every environment lookup.
     *
     * @param decryptor - The secret decryptor (e.g. a `SecretSchemeRegistry`).
     */
    setSecretDecryptor(decryptor: SecretDecryptor | null): void {
        this.#config.secretDecryptor = decryptor;
    }

    /**
     * Configures a remote config source.
     *
     * Fetch-once at boot and optional polling of a JSON document, merged into
     * the environment at the documented `configServer` precedence slot. When
     * `pollMs` is set, boot starts polling and stops it when the returned
     * context closes.
     *
     * @param options - The remote source configuration, or `null` to disable.
     */
    setConfigServerOptions(options: RemoteSourceInit | null): void {
        this.#config.configServer = options;
    }

    /**
     * Applies environment-level configuration before the application context is created.
     *
     * Order matters: profiles first (file loading is profile-aware),
     * then config files, then CLI + builder sources (CLI \> boot \> files \> env
     * \> defaults).
     *
     * @param environment - The environment being prepared.
     * @param args - Command-line arguments supplied to the application.
     * @returns A promise that resolves once profiles, config files, and property sources are applied.
     */
    protected async _configureEnvironment(environment: ConfigurableEnvironment, args: string[]): Promise<void> {
        this._configureProfiles(environment, args);
        if (this.#config.configFileLoader) {
            await this.#config.configFileLoader.load(environment);
        }
        this._configurePropertySources(environment, args);
    }

    /**
     * Applies the configured active profiles to the environment, in
     * precedence order: CLI `--profiles.active=` \> env
     * `NDIGO_PROFILES_ACTIVE` \> builder `.profiles()`. `profiles.default` /
     * `NDIGO_PROFILES_DEFAULT` set the default set; `profiles.group.*` /
     * `NDIGO_PROFILES_GROUPS` expand group names to members.
     *
     * @param environment - The environment being prepared.
     * @param args - Command-line arguments supplied to the application.
     */
    protected _configureProfiles(environment: ConfigurableEnvironment, args: string[]): void {
        configureProfiles(environment, args, this.#config.profiles);
    }

    /**
     * Adds configured property sources to the environment.
     *
     * @param environment - The environment being prepared.
     * @param args - Command-line arguments supplied to the application.
     */
    protected _configurePropertySources(environment: ConfigurableEnvironment, args: string[]): void {
        configurePropertySources(environment, args, this.#config.properties);
    }

    /**
     * Creates and refreshes the application context.
     *
     * @param environment - The prepared environment.
     * @param args - Command-line arguments supplied to the application.
     * @returns The refreshed application context.
     */
    protected _prepareContext(environment: ConfigurableEnvironment, args: string[]): ConfigurableApplicationContext {
        void args;
        return prepareApplicationContext(environment, this.#config, this.#refreshScope, (context) => {
            this.#pendingContext = context;
        });
    }

    /**
     * Prepares the environment used for application startup.
     *
     * @param args - Command-line arguments supplied to the application.
     * @returns The prepared environment.
     */
    protected _prepareEnvironment(args: string[]): Promise<ConfigurableEnvironment> {
        return prepareEnvironment(
            this.#config,
            args,
            () => this.#getOrCreateEnvironment(),
            (environment, cliArgs) => this._configureEnvironment(environment, cliArgs)
        );
    }

    /**
     * Returns the configured environment or creates a standard one when none was supplied.
     *
     * @returns The existing or default environment.
     */
    #getOrCreateEnvironment(): ConfigurableEnvironment {
        return this.#config.environment ? this.#config.environment : new StandardEnvironment();
    }

    /**
     * Closes the application and releases resources.
     *
     * Emits `'closed'`, detaches the config-refresh rebind listener (and its
     * fail-loud handler) from the wired environment, then destroys the
     * emitter. Detaching also happens automatically when the application
     * context closes.
     */
    close(): void {
        this.emit('closed');
        // ARC-6: detach the rebind listener (+ fail-loud handler) so a closed
        // application is not reachable through the environment.
        this.#refreshScope.detach();
        super.destroy();
    }
}
