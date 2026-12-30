/**
 * Fluent builder for configuring and running an application bootstrap sequence.
 */
import {
    ConfigurableApplicationContext,
    ConfigurableEnvironment,
    EventListener,
    RemoteSourceInit,
    SecretCipher,
    SecretSchemeRegistry,
} from '@ndigo/context';
import type { EnvironmentCustomizer } from '@ndigo/context';
import type { EntryProcessor } from '@ndigo/factory';
import { FrameworkError, JSONObject, IllegalStateError } from '@ndigo/core';
import { z } from 'zod';
import { Application } from './application';
import { ConfigFileFormat, StandardConfigFileLoader } from './config-file-loader';
import { configServerFromEnvironment } from './config-server-environment';
import type { ConfigServerFromEnvironmentOptions } from './config-server-environment';
import { parseToonDocument } from './_toon';

/**
 * Options for `ApplicationBuilder.fromConfig`.
 *
 * @example
 * ```ts
 * const value = {} as FromConfigInit;
 * ```
 */
export interface FromConfigInit {
    /**
     * Restricts how the fetched document is decoded. `'auto'` (default)
     * follows the address: a `.toon` path suffix decodes the document as
     * TOON, everything else as JSON — JSON stays the default. The
     * explicit values override the address, with one refused contradiction:
     * `'toon'` always decodes as TOON, while `'json'` over a `.toon` address
     * errors instead of silently re-parsing the document as JSON.
     */
    format?: ConfigFileFormat;
    /**
     * TOON decoder seam, mirroring `ConfigFileLoaderInit.decodeToon`.
     * Defaults to the lazy optional `@toon-format/toon` peer; injectable for
     * specs and alternative validators.
     */
    decodeToon?: (content: string) => JSONObject | Promise<JSONObject>;
    /**
     * Static configuration sources keyed by the `sources` id in the document.
     * The catalog is the only source registry; ids absent from the catalog are
     * rejected. This keeps configuration consumers from importing untrusted
     * module specifiers.
     */
    sourceCatalog?: Record<string, Function>;
}

/**
 * Strips a query string and fragment from a config URL: the `.toon` address
 * detection must survive cache-busting suffixes, and a `?x=.toon` query must
 * not select TOON. Returned string (lowercase `.toon` suffix only) is also
 * the diagnostics label.
 */
const fromConfigPath = (url: string | URL): string => (url instanceof URL ? url.href : url).split(/[?#]/, 1)[0];

/** Upper bound for one fetched configuration document: 4 MiB. */
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;

/** Deadline for a configuration download: 30 seconds. */
const CONFIG_FETCH_TIMEOUT_MS = 30_000;

/**
 * Reads a response body with a byte cap. The `content-length` header is
 * checked first when present, and the decoded body is re-checked because a
 * chunked response omits it.
 *
 * @param response - The configuration response.
 * @param url - The address, for diagnostics.
 * @returns The body text.
 */
async function readBoundedConfigBody(response: Response, url: string | URL): Promise<string> {
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_CONFIG_BYTES) {
        throw new FrameworkError(`Failed to load config from ${url}: document exceeds ${MAX_CONFIG_BYTES} bytes`);
    }
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_CONFIG_BYTES) {
        throw new FrameworkError(`Failed to load config from ${url}: document exceeds ${MAX_CONFIG_BYTES} bytes`);
    }
    return text;
}

/**
 * Rejects a `fromConfig` address that is not an HTTP(S) URL: `data:`, `blob:`,
 * or `file:` URLs (and credential-bearing absolute URLs) are not configuration
 * downloads. Relative addresses leave the caller's current origin to the
 * `fetch` implementation.
 *
 * @param url - The `fromConfig` address.
 * @throws `IllegalStateError` when the URL has an unusable scheme.
 */
function assertAllowedConfigUrl(url: string | URL): void {
    const href = url instanceof URL ? url.href : String(url);
    if (!/^[a-z][a-z0-9.-]*:/iu.test(href)) return;
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(href);
    } catch {
        throw new IllegalStateError(`Config URL is not a valid URL — received '${href}'.`);
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new IllegalStateError(
            'Config URL must use https or http; local files are loaded through the config-file loader.'
        );
    }
}

/**
 * Builder for configuring and running an application bootstrap sequence.
 *
 * @example
 * ```ts
 * import { ApplicationBuilder } from '@ndigo/boot';
 *
 * class AppConfig {}
 *
 * const builder = new ApplicationBuilder([AppConfig]);
 * const application = builder.profiles('production').properties({ 'server.port': 8080 }).build();
 *
 * console.log(application.sources.has(AppConfig)); // true
 * ```
 */
export class ApplicationBuilder {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ApplicationBuilder".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ApplicationBuilder]"
     */
    get [Symbol.toStringTag](): string {
        return 'ApplicationBuilder';
    }

    #application: Application;
    #context!: ConfigurableApplicationContext;
    #environment!: ConfigurableEnvironment;
    #parent: ApplicationBuilder | null;
    #profiles: Set<string>;
    #properties: JSONObject;
    #runPromise: Promise<ConfigurableApplicationContext> | null;
    #sources: Set<Function>;

    /**
     * Gets the configured application instance.
     *
     * @returns The application built by this builder.
     */
    get application(): Application {
        return this.#application;
    }

    /**
     * Gets the application context created by the builder after the first run.
     *
     * @returns The cached application context, if the builder has already run.
     */
    get context(): ConfigurableApplicationContext {
        return this.#context;
    }

    /**
     * Creates a builder for the provided application source classes.
     *
     * @param sources - Source classes that should be included in the application.
     * @param parent - Optional parent builder used to share configuration.
     */
    constructor(sources: Function[], parent: ApplicationBuilder | null = null) {
        this.#application = new Application(sources);
        this.#parent = parent;
        this.#profiles = new Set<string>();
        this.#properties = {};
        this.#runPromise = null;
        this.#sources = new Set<Function>();
    }

    /**
     * Builds the configured application instance.
     *
     * @returns The configured application.
     */
    build(): Application {
        return this.#application;
    }

    /**
     * Creates a child builder that inherits configuration from this builder.
     *
     * @param sources - Source classes to register on the child application.
     * @returns A child application builder.
     */
    child(...sources: Function[]): ApplicationBuilder {
        const child = new ApplicationBuilder(sources, this);
        child.properties(this.#properties);
        if (this.#environment) {
            child.environment(this.#environment);
        }
        return child;
    }

    /**
     * Creates a builder from a configuration URL (JSON, or TOON).
     *
     * Fetches the config from the given URL and uses the top-level
     * `sources`, `profiles`, and `properties` keys to bootstrap the application.
     *
     * The document format follows the address: a `.toon` path suffix (query
     * string and fragment stripped) decodes as TOON, everything else as
     * JSON — JSON stays the default, and an explicit `format` option
     * overrides the address (a `.toon` address under `format: 'json'`
     * errors rather than silently re-parsing). TOON decoding follows the
     * same contract as `.toon` config files: strict mode, JSON-shaped
     * rename hint, object shape guard, bounded decoder diagnostics.
     *
     * The `sources` array is expected to contain static source catalog keys.
     * `sourceCatalog` is required to resolve them; the `import()` seam is not
     * called with remote specifiers, so a config document cannot start code.
     *
     * @param url - URL pointing to a JSON or TOON configuration file.
     * @param init - Decode options: an explicit `format`, a TOON decoder
     *   seam, and the static source catalog.
     * @returns A promise resolving to the configured builder.
     *
     * @example
     * ```ts
     * // config.json:
     * // {
     * //   "sources": ["app"],
     * //   "profiles": ["production"],
     * //   "properties": { "server.port": 8080 }
     * // }
     *
     * const app = await ApplicationBuilder.fromConfig('/config.json', {
     *   sourceCatalog: { app: AppConfiguration },
     * });
     * app.run();
     * ```
     */
    static async fromConfig(url: string | URL, init: FromConfigInit = {}): Promise<ApplicationBuilder> {
        assertAllowedConfigUrl(url);
        // A remote config endpoint is an external service: bound the wait and
        // the document size so a hung or hostile endpoint cannot stall startup
        // or exhaust memory.
        const response = await fetch(url, { signal: AbortSignal.timeout(CONFIG_FETCH_TIMEOUT_MS) });
        if (!response.ok) {
            throw new FrameworkError(`Failed to load config from ${url}: ${response.status}`);
        }
        const address = fromConfigPath(url);
        const format = init.format ?? 'auto';
        const isToon = address.endsWith('.toon');
        if (format === 'json' && isToon) {
            throw new IllegalStateError(
                `Config file "${address}" is TOON but the fromConfig format option is 'json'. ` +
                    'Remove the format option, or point at a JSON document.'
            );
        }
        // One bounded read feeds both decoders: `Response.text()` decodes UTF-8
        // exactly like `Response.json()` did, and JSON keeps the platform's
        // parse semantics through `JSON.parse`.
        const document = await readBoundedConfigBody(response, url);
        const config: Record<string, unknown> =
            isToon || format === 'toon'
                ? await parseToonDocument(document, address, init.decodeToon)
                : (JSON.parse(document) as JSONObject as Record<string, unknown>);

        const sources: Function[] = [];
        const rawSources = config.sources;
        if (Array.isArray(rawSources)) {
            for (const rawSource of rawSources) {
                if (typeof rawSource !== 'string') {
                    throw new IllegalStateError(`Config file "${address}" source entries must be strings.`);
                }
                const source = init.sourceCatalog?.[rawSource];
                if (typeof source !== 'function') {
                    throw new IllegalStateError(
                        `Config file "${address}" source "${rawSource}" is not present in the ` +
                            'source catalog. Supply a static sourceCatalog to whitelisted sources.'
                    );
                }
                sources.push(source);
            }
        }

        const builder = new ApplicationBuilder(sources);

        const rawProfiles = config.profiles;
        if (Array.isArray(rawProfiles)) {
            builder.profiles(...rawProfiles.map(String));
        }

        const rawProperties = config.properties;
        if (rawProperties && typeof rawProperties === 'object') {
            builder.properties(rawProperties as JSONObject);
        }

        return builder;
    }

    /**
     * Sets the environment used when the application prepares its context.
     *
     * @param environment - The environment to use for the application.
     * @returns This builder for chaining.
     */
    environment(environment: ConfigurableEnvironment): ApplicationBuilder {
        this.#application.setEnvironment(environment);
        this.#environment = environment;
        return this;
    }

    /**
     * Returns the parent builder, creating one if necessary.
     *
     * @param sources - Source classes for a newly created parent builder.
     * @returns The parent builder.
     */
    parent(...sources: Function[]): ApplicationBuilder {
        if (this.#parent === null) {
            this.#parent = new ApplicationBuilder(sources);
        }

        return this.#parent;
    }

    /**
     * Adds active profiles to the application configuration.
     *
     * @param profiles - Profile names to activate.
     * @returns This builder for chaining.
     */
    profiles(...profiles: string[]): ApplicationBuilder {
        const length = profiles.length;
        for (let index = 0; index < length; index++) {
            this.#profiles.add(profiles[index]);
        }
        this.#application.setProfiles(...this.#profiles);
        return this;
    }

    /**
     * Merges properties into the application configuration.
     *
     * @param properties - Property values to add to the environment.
     * @returns This builder for chaining.
     */
    properties(properties: JSONObject): ApplicationBuilder {
        properties = properties || {};
        this.#properties = Object.assign(this.#properties, properties);
        this.#application.setProperties(this.#properties);
        return this;
    }

    /**
     * Runs the configured application once and caches the resulting context.
     *
     * @param args - Command-line arguments passed to the application.
     * @returns A promise resolving to the application context (file loading is async).
     */
    async run(...args: string[]): Promise<ConfigurableApplicationContext> {
        // CTX-09 single-flight: concurrent run() calls share one in-flight
        // boot. Without caching the promise both calls await `#running`, boot
        // twice, and leak the first context.
        if (this.#runPromise) {
            return this.#runPromise;
        }
        this.#runPromise = this.build().run(...args);
        try {
            this.#context = await this.#runPromise;
            return this.#context;
        } catch (error) {
            // A failed boot is retryable: drop the in-flight promise so a
            // later run() retries instead of replaying the rejection.
            this.#runPromise = null;
            throw error;
        }
    }

    /**
     * Sets the config-file loader used during environment preparation.
     *
     * @param loader - The loader (supply a reader to enable file loading).
     * @returns This builder for chaining.
     */
    configFiles(loader: StandardConfigFileLoader): ApplicationBuilder {
        this.#application.setConfigFileLoader(loader);
        return this;
    }

    /**
     * Registers environment customizers, applied after the environment is
     * prepared and before the context reads it (registration order).
     *
     * @param customizers - The customizers to run.
     * @returns This builder for chaining.
     */
    customizers(...customizers: EnvironmentCustomizer[]): ApplicationBuilder {
        this.#application.setCustomizers(customizers);
        return this;
    }

    /**
     * Registers entry processors on the application context before it
     * refreshes. Every entry the context creates is processed — including
     * constructor entries eagerly created at refresh end.
     *
     * The natural consumer is container-managed method advice
     * (`@ndigo/advice`):
     *
     * ```ts
     * const rules = new MethodInterceptorRegistry()
     *     .add({ when: hasAnnotation(audited), use: audit });
     * const builder = new ApplicationBuilder([NodeAppConfiguration])
     *     .processors(interception(rules));
     * ```
     *
     * Replaces any previously registered processors (chained calls do not
     * accumulate). Register **at most one** `interception(...)` processor:
     * features contribute rules to its registry instead of adding their own,
     * and a second processor fails loudly when it meets an already-advised
     * entry (see `@ndigo/advice`).
     *
     * @param processors - The entry processors to register.
     * @returns This builder for chaining.
     */
    processors(...processors: EntryProcessor[]): ApplicationBuilder {
        this.#application.setEntryProcessors(processors);
        return this;
    }

    /**
     * Enables at-rest secret decryption for this application.
     *
     * Registers a cipher backend so `{cipher:...}` values in any source
     * (config files, env, CLI, and the config server) resolve
     * to plaintext at lookup and binding time. The cipher's capability gate
     * runs here: a backend that cannot supply key-path AAD binding is refused
     * loudly (pluggability never downgrades the threat model).
     *
     * Node apps conventionally pass `AESGCMCipher.fromEnvironment()` (reads
     * `NDIGO_SECRET_KEY`); the builder stays isomorphic and accepts any
     * {@link SecretCipher}.
     *
     * @param cipher - The cipher backend to register (e.g. `AESGCMCipher`).
     * @returns This builder for chaining.
     */
    secrets(cipher: SecretCipher): ApplicationBuilder {
        const registry = new SecretSchemeRegistry();
        registry.register(cipher);
        this.#application.setSecretDecryptor(registry);
        return this;
    }

    /**
     * Configures a remote config source.
     *
     * Fetches a plain JSON document over HTTPS at boot (and optionally polls
     * it) into the `configServer` precedence slot:
     * commandLine \> boot \> systemEnvironment \> configServer \> dotenv \>
     * application-(profile) \> application \> defaults. Changes merge at
     * poll time and trigger `environment.refresh()` to `\@refreshScope` entries
     * rebind (D-8 loop). cipher values in a fetched document decrypt
     * when `secrets(...)` is also wired (the "remote values decrypt too"
     * decision).
     *
     * Auth via static headers — source the token from env
     * (`NDIGO_CONFIG_SERVER_TOKEN`), never from `application.json`; the token
     * header is itself a secret. For the operator env contract
     * (`NDIGO_CONFIG_SERVER_URL`, `_POLL_MS`, `_OPTIONAL`, `_TIMEOUT_MS`,
     * `_TOKEN` / `_AUTHORIZATION`) use
     * {@link ApplicationBuilder.configServerFromEnvironment} or
     * `configServerFromEnvironment(...)` from `@ndigo/boot` instead of
     * hand-parsing each variable.
     *
     * @param options - The remote source configuration.
     * @returns This builder for chaining.
     */
    configServer(options: RemoteSourceInit): ApplicationBuilder {
        this.#application.setConfigServerOptions(options);
        return this;
    }

    /**
     * Configures the remote config source from the documented
     * `NDIGO_CONFIG_SERVER_*` environment contract — a no-op when
     * `NDIGO_CONFIG_SERVER_URL` is unset. Equivalent to reading
     * `configServerFromEnvironment(overrides)` and calling `configServer`
     * only when it returns options.
     *
     * @param options - Explicit seams and inputs (an env record for tests,
     *   `fetch` / `scheduler` for local HTTP stubs, extra `headers`).
     * @returns This builder for chaining.
     * @throws When a variable is malformed, or `NDIGO_CONFIG_SERVER_TOKEN`
     *   and `NDIGO_CONFIG_SERVER_AUTHORIZATION` are both set.
     */
    configServerFromEnvironment(options: ConfigServerFromEnvironmentOptions = {}): ApplicationBuilder {
        const init = configServerFromEnvironment(options);
        if (init !== null) {
            this.#application.setConfigServerOptions(init);
        }
        return this;
    }

    /**
     * The active remote config source, when configured.
     *
     * @returns The wired source (exposed for observability and tests).
     */
    get configServerSource() {
        return this.#application.configServerSource;
    }

    /**
     * Declares a zod schema the prepared environment must satisfy — boot
     * fails loudly with the aggregate report when invalid.
     *
     * @param schema - The zod object schema of the environment's shape.
     * @returns This builder for chaining.
     */
    validateWith(schema: z.ZodType): ApplicationBuilder {
        this.#application.setValidationSchema(schema);
        return this;
    }

    /**
     * Sets the default property source (lowest precedence).
     *
     * @param defaults - The default property values.
     * @returns This builder for chaining.
     */
    defaults(defaults: JSONObject): ApplicationBuilder {
        this.#application.setDefaults(defaults);
        return this;
    }

    /**
     * Adds source classes to the application configuration.
     *
     * @param sources - Source classes to register.
     * @returns This builder for chaining.
     */
    sources(sources: Function[]): ApplicationBuilder {
        const length = sources.length;
        for (let index = 0; index < length; index++) {
            const source = sources[index];
            this.#sources.add(source);
            this.#application.sources.add(source);
        }
        return this;
    }

    /**
     * Registers an event listener on the application, enabling lifecycle hooks.
     * Returns `this` for chaining with {@link run}.
     *
     * @param event - The event name (e.g. `'started'`, `'closed'`).
     * @param listener - The callback invoked when the event fires.
     * @returns This builder instance for chaining.
     *
     * @example
     * ```ts
     * ApplicationBuilder.from(MyConfig)
     *   .on('started', (ctx) => console.log('Ready', ctx))
     *   .run();
     * ```
     */
    on(event: string, listener: EventListener): this {
        this.#application.on(event, listener);
        return this;
    }
}
