/**
 * Application context creation for `Application`: source registration,
 * configuration-properties binding, refresh-scope rebinding, environment
 * validation, and route-registry scanning.
 */
import type { ConfigurableApplicationContext, ConfigurableEnvironment } from '@ndigo/context';
import {
    MetadataConfigApplicationContext,
    getEnvironmentSchema,
    getImportsMetadata,
    getScope,
    redactDiagnosticValue,
    validateEnvironment,
} from '@ndigo/context';
import { IllegalStateError, isActive } from '@ndigo/core';
import { RouteRegistry } from '@ndigo/router';
import type { z } from 'zod';
import type { ApplicationRefreshScope } from './_application-refresh-scope';
import { camelCaseName } from './_application-refresh-scope';
import type { ApplicationSettings } from './_application-settings';
import { isConfigurationProperties, resolveConfigurationProperties } from './configuration-properties';

/**
 * Collects the classes of the context's eagerly registered entries.
 *
 * `@entry()` registrations become enumerable own properties at refresh, so
 * enumerating them reads only instances the context already created; a key
 * that is not an entry (factory bookkeeping such as `processors`) resolves to
 * `undefined` and is skipped. Constructor entries stay non-enumerable until
 * first resolved, so lazy entries are deliberately left out — the registry
 * must not create anything to see it.
 *
 * @param context - The refreshed application context.
 * @returns The distinct entry classes, in registration order.
 */
function entryClassesOf(context: ConfigurableApplicationContext): Set<Function> {
    const entryClasses = new Set<Function>();
    for (const name of Object.keys(context)) {
        const entry = context.getValue(name);
        if (entry === null || (typeof entry !== 'object' && typeof entry !== 'function')) continue;
        const entryClass = (entry as { constructor?: unknown }).constructor;
        if (typeof entryClass === 'function') entryClasses.add(entryClass);
    }
    return entryClasses;
}

/**
 * Creates and refreshes the application context.
 *
 * @param environment - The prepared environment.
 * @param settings - The application's configured inputs.
 * @param refreshScope - Owns the refresh rebind listeners.
 * @param onContextCreated - Registers the context for the boot failure path.
 * @returns The refreshed application context.
 */
export function prepareApplicationContext(
    environment: ConfigurableEnvironment,
    settings: ApplicationSettings,
    refreshScope: ApplicationRefreshScope,
    onContextCreated: (context: ConfigurableApplicationContext) => void
): ConfigurableApplicationContext {
    const context = new MetadataConfigApplicationContext(settings.name ?? 'ndigo-application');
    // Track the context for `run()`'s failure path — a throw later in
    // this function (binding, validation, route scan) must close it.
    onContextCreated(context);
    context.setEnvironment(environment);

    // Entry processors register before sources are parsed and entries are
    // eagerly created at refresh end — every entry the context creates is
    // processed, including constructor entries.
    for (const processor of settings.entryProcessors) {
        context.addProcessor(processor);
    }

    // Conditions are evaluated against the environment + entry registry.
    const conditionContext = {
        getProperty: (key: string) => environment.getProperty(key),
        hasValue: (name: string) => context.hasValue(name),
        acceptsProfiles: (expression: string) => environment.acceptsProfiles(expression),
    };
    // Platform auto-configurations are NOT registered here: @ndigo/boot is
    // isomorphic and must not import @ndigo/platform-node or DOM code.
    // Node apps pass NodeAutoConfiguration explicitly; browser apps pass
    // WebAutoConfiguration. Conditions still gate the user's own sources.
    // The active list is built during this registration pass (order
    // matters: `register` materializes entries immediately, so a later
    // source's `@whenMissingEntry` may observe an earlier one) and is
    // reused below so inactive sources are also skipped by
    // config-properties binding, refresh rebinding, and schema collection
    //
    const activeSources: Function[] = [];
    for (const source of settings.sources) {
        if (isActive(source, conditionContext)) {
            activeSources.push(source);
            context.register(source);
        }
    }

    // `@imports` composition: imported classes join the active set (binding,
    // refresh scope, schema validation) even though the context parser already
    // registered the `@configuration` ones recursively.
    const seenSources = new Set<Function>(activeSources);
    const importInto = (source: Function): void => {
        for (const imported of getImportsMetadata(source) as Function[]) {
            if (seenSources.has(imported)) continue;
            seenSources.add(imported);
            if (isActive(imported, conditionContext)) {
                activeSources.push(imported);
                importInto(imported);
            }
        }
    };
    const initialSourceCount = activeSources.length;
    for (let index = 0; index < initialSourceCount; index++) {
        importInto(activeSources[index]);
    }
    context.refresh();

    // Auto-register @configurationProperties classes as bound entries
    // after refresh so the environment is fully prepared.
    for (const source of activeSources) {
        if (isConfigurationProperties(source)) {
            const name = camelCaseName(source.name);
            // Structural cast: `source` is a ctor (decorator-verified).
            const { instance } = resolveConfigurationProperties(source as new () => unknown, context);
            context.setValue(name, instance);
        }
    }

    // Live rebind — `@refreshScope` configuration classes
    // re-bind on every environment refresh (`config:refresh` event).
    // Unmarked classes keep the boot-time instance (snapshot identity).
    const refreshScoped = activeSources.filter(
        (source) => isConfigurationProperties(source) && getScope(source) === 'refresh'
    );
    if (refreshScoped.length > 0) {
        refreshScope.bind(environment, refreshScoped, context);
    }

    // Validate the environment against declared schemas:
    // explicit validateWith schema first, then @environment schemas on
    // registered (active) sources. Invalid → fail boot loudly with the
    // report.
    const schemas: z.ZodType[] = [];
    if (settings.schema) schemas.push(settings.schema);
    for (const source of activeSources) {
        const declared = getEnvironmentSchema(source as new () => unknown);
        if (declared) schemas.push(declared);
    }
    for (const schema of schemas) {
        const env = context.environment;
        if (!env) continue;
        const result = validateEnvironment(env, schema);
        if (!result.valid) {
            // A resolved value may be decrypted secret plaintext; with a
            // decryptor configured, redact every reported actual.
            const secretContext = Boolean(settings.secretDecryptor);
            const detail = result.issues
                .map((issue) => {
                    const actual = redactDiagnosticValue(issue.actual, secretContext);
                    return `  - ${issue.path}: expected ${issue.expected}, got ${actual}`;
                })
                .join('\n');
            throw new IllegalStateError(`Environment validation failed:\n${detail}`, undefined);
        }
    }

    // Build the RouteRegistry from @routeMapping decorator metadata.
    // Scan only ACTIVE sources — an inactive (condition-gated)
    // source must not populate routeRegistry, or its routes become
    // reachable despite the gate.
    const routes = new RouteRegistry();
    routes.scanSources(activeSources, context);
    // @entry()-registered controllers are not builder sources: the
    // generated app shape registers its controller as an entry instance
    // during refresh, so the source scan above sees nothing for it. The
    // dispatcher discovers these same handlers by enumerating the
    // context, and routeRegistry must match what the app actually
    // serves. `Object.keys` reads enumerable own properties only —
    // eagerly registered instances — so this creates nothing and skips
    // lazily-resolved constructor entries.
    routes.scanSources(entryClassesOf(context), context);
    context.setValue('routeRegistry', routes);
    return context;
}
