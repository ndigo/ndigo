/**
 * Node application bootstrap entry point.
 */
import { ApplicationBuilder, StandardConfigFileLoader } from '@ndigo/boot';
import type { ConfigurableApplicationContext } from '@ndigo/context';
import { IllegalStateError } from '@ndigo/core';
import type { JSONObject } from '@ndigo/core';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { HTTP_SERVER } from './context-tokens';
import { gracefulShutdown } from './graceful-shutdown';
import type { Closable, GracefulShutdownOptions } from './graceful-shutdown';
import type { HTTPServer } from './http-server';
import { NodeAutoConfiguration } from './node-auto-configuration';
import { NodeEnvironment } from './node-environment';
import { nodeConfigFileReader } from './node-config-file-reader';

const logger = getLogger('ndigo-platform-node:run-node-application');

/**
 * Options for {@link createNodeApplication}. Every implicit action has an
 * opt-out; app-specific wiring belongs in the hooks and the returned context.
 *
 * @example
 * ```ts
 * const value = {} as CreateNodeApplicationOptions;
 * ```
 */
export interface CreateNodeApplicationOptions {
    /** Port used when `PORT` is unset; applied as the `server.port` property. */
    port?: number;
    /** Active profiles. `NDIGO_PROFILES_ACTIVE` and `--profiles.active` still take precedence. */
    profiles?: readonly string[];
    /** Extra builder properties, merged above the `systemEnvironment` source. */
    properties?: JSONObject;
    /**
     * `true` (default) loads config files through {@link nodeConfigFileReader}
     * (probe locations `./config/` and `./`, overridable via
     * `NDIGO_CONFIG_LOCATION`); `false` disables file loading, and a loader
     * instance overrides both.
     */
    configFiles?: boolean | StandardConfigFileLoader;
    /** `true` (default) registers {@link NodeAutoConfiguration}. */
    platform?: boolean;
    /**
     * Extends the preset's builder wiring — secrets, the remote config
     * source, interception processors, defaults — after the preset's own
     * settings and before `run()`. The escape hatch for app-specific
     * configuration that must land before refresh.
     */
    configureBuilder?: (builder: ApplicationBuilder) => void | Promise<void>;
    /**
     * Runs after the context is refreshed and before the socket binds — the
     * seam for migrations, interceptor registration, and session restore.
     */
    beforeStart?: (context: ConfigurableApplicationContext) => void | Promise<void>;
    /** Extra resources closed after the server and before the context. */
    resources?: readonly Closable[];
    /** `true` (default) installs the `SIGINT`/`SIGTERM` teardown. */
    shutdown?: boolean | Omit<GracefulShutdownOptions, 'resources'>;
}

/**
 * A booted Node application: the refreshed context, the started server, the
 * bound port, and a programmatic teardown.
 *
 * @example
 * ```ts
 * const value = {} as NodeApplication;
 * ```
 */
export interface NodeApplication {
    /** The refreshed context — every entry stays reachable. */
    readonly context: ConfigurableApplicationContext;
    /** The started managed server. */
    readonly server: HTTPServer;
    /** The bound port (the ephemeral port when `port: 0` was requested). */
    readonly port: number;
    /** Closes the server, the extra resources, and the context. Idempotent. */
    close(): Promise<void>;
    /**
     * The `await using` twin of `close()`: `await using app = runNodeApplication(...)`
     * releases the server, the extra resources, and the context at scope
     * exit. Identical to `close()` — idempotent, so the signal-path teardown
     * and a scope exit never double-close.
     */
    [Symbol.asyncDispose](): Promise<void>;
}

/**
 * Options for {@link createNodeContext}: the wiring half of
 * {@link CreateNodeApplicationOptions}. There is no server lifecycle to
 * configure, so the resource and shutdown options are absent.
 *
 * @example
 * ```ts
 * const value = {} as CreateNodeContextOptions;
 * ```
 */
export type CreateNodeContextOptions = Omit<CreateNodeApplicationOptions, 'resources' | 'shutdown'>;

/**
 * Runs a Node application: builds the context (`NodeAutoConfiguration` and
 * `NodeEnvironment` by default), loads config files, starts the managed
 * `HTTP_SERVER`, and wires `SIGINT`/`SIGTERM` to a graceful teardown.
 *
 * Composes the existing pieces rather than replacing them — the returned
 * context is the same container `ApplicationBuilder` would have produced, so
 * every entry stays reachable and full manual control remains one
 * `ApplicationBuilder` away. Startup failures are logged and rethrown (never
 * `process.exit`); the caller's top-level `await` decides the exit code.
 *
 * @example
 * ```ts
 * const app = await createNodeApplication([AppConfiguration], { port: 3000 });
 * logger.info(`listening on http://127.0.0.1:${app.port}`);
 * ```
 *
 * @param sources - Application source classes (configurations, controllers, …).
 * @param options - Preset options; every implicit action has an opt-out.
 * @returns The booted application.
 */
export async function createNodeApplication(
    sources: readonly Function[],
    options: CreateNodeApplicationOptions = {}
): Promise<NodeApplication> {
    const context = await createNodeContext(sources, options);

    if (!context.hasValue(HTTP_SERVER)) {
        context.close();
        throw new IllegalStateError(
            'createNodeApplication: no HTTP_SERVER entry in the context — register NodeAutoConfiguration (the default) or provide your own `httpServer` entry'
        );
    }

    const server = context.getValue(HTTP_SERVER);
    try {
        await server.start();
    } catch (error) {
        logger.error(`Startup failed: ${getErrorMessage(error)}`);
        context.close();
        throw error;
    }

    const extraResources = options.resources ?? [];
    let unregisterSignals: (() => void) | undefined;
    if (options.shutdown !== false) {
        const shutdownOptions = typeof options.shutdown === 'object' ? options.shutdown : {};
        unregisterSignals = gracefulShutdown(context, { ...shutdownOptions, resources: [server, ...extraResources] });
    }

    let closed = false;
    const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        unregisterSignals?.();
        try {
            await server.close();
            for (const resource of extraResources) {
                // eslint-disable-next-line no-await-in-loop -- sequential teardown is intentional: resources close in order, after the server and before the context
                await resource.close();
            }
        } finally {
            context.close();
        }
    };

    return {
        context,
        server,
        port: server.port,
        close,
        [Symbol.asyncDispose]: close,
    };
}

/**
 * Boots the Node application context without binding a port: the same
 * assembly, `NodeEnvironment`, config files, builder hook, and `beforeStart`
 * hook as {@link createNodeApplication}, minus the server lifecycle and the
 * signal teardown. The caller owns closing the context — the shape
 * `ndigo inspect` entries are built on.
 *
 * @example
 * ```ts
 * const context = await createNodeContext([AppConfiguration]);
 * const manifest = inspectApplication({ context });
 * process.stdout.write(JSON.stringify(manifest, null, 2));
 * context.close();
 * ```
 *
 * @param sources - Application source classes (configurations, controllers, …).
 * @param options - The wiring options shared with `createNodeApplication`.
 * @returns The refreshed application context.
 */
export async function createNodeContext(
    sources: readonly Function[],
    options: CreateNodeContextOptions = {}
): Promise<ConfigurableApplicationContext> {
    const builder = new ApplicationBuilder([
        ...((options.platform ?? true) ? [NodeAutoConfiguration] : []),
        ...sources,
    ]).environment(new NodeEnvironment());

    if (options.profiles?.length) {
        builder.profiles(...options.profiles);
    }

    const properties: JSONObject = { ...options.properties };
    if (options.port !== undefined) {
        properties['server.port'] = options.port;
    }
    if (Object.keys(properties).length > 0) {
        builder.properties(properties);
    }

    const configFiles = options.configFiles ?? true;
    if (configFiles !== false) {
        builder.configFiles(
            configFiles === true ? new StandardConfigFileLoader({ reader: nodeConfigFileReader }) : configFiles
        );
    }

    try {
        await options.configureBuilder?.(builder);
    } catch (error) {
        logger.error(`Startup failed: ${getErrorMessage(error)}`);
        throw error;
    }

    const context = await builder.run();

    try {
        await options.beforeStart?.(context);
    } catch (error) {
        logger.error(`Startup failed: ${getErrorMessage(error)}`);
        context.close();
        throw error;
    }

    return context;
}
