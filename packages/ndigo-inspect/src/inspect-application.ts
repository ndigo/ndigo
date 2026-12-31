/**
 *
 * `inspectApplication` — build a deterministic, versioned JSON manifest for a
 * running application: its identity, routes, handler mappings and declared
 * configuration keys (never values).
 */

import type { ApplicationContext } from '@ndigo/context';
import { DISPATCHER } from '@ndigo/dispatcher';
import { collectConfig } from './config';
import { collectJobs } from './jobs';
import { collectManagement } from './management';
import { collectMappings } from './mappings';
import { collectRoutes } from './routes';
import { like } from '@ndigo/util/types';
import type {
    InspectApp,
    InspectDispatcherLike,
    InspectInput,
    InspectManifest,
    InspectMappingTable,
    MappingSource,
    RouteSource,
} from './types';

/**
 * The application identity block: context name (when set) and active profiles.
 * Profiles are sorted and de-duplicated so the manifest is deterministic
 * regardless of activation order or repeats.
 */
function buildApp(context: ApplicationContext): InspectApp {
    const profiles = [...new Set(context.environment?.activeProfiles ?? [])].sort();
    const app: InspectApp = { profiles };
    if (typeof context.name === 'string' && context.name.length > 0) app.name = context.name;
    return app;
}

/**
 * Build a deterministic, versioned manifest from an application context.
 *
 * Every collection is sorted and de-duplicated, so two runs over the same
 * application produce identical output apart from `generatedAt` (pin it with
 * `input.now` for byte-identical results). Configuration values are never
 * read — only key presence and origin — so secrets cannot leak.
 *
 * Routes and mappings default to the context's own registrations: the
 * `routeRegistry` entry `@ndigo/boot` publishes and the `DISPATCHER` entry the
 * platform auto-configuration provides. An explicit input always wins.
 *
 * @param input - The context plus optional route/mapping/config/job sources.
 * @returns The application manifest.
 *
 * @example
 * ```ts
 * const manifest = inspectApplication({ context });
 * console.log(JSON.stringify(manifest, null, 2));
 * ```
 */
export function inspectApplication(input: InspectInput): InspectManifest {
    const { context } = input;
    // An explicit source wins; an explicitly null source stays a caller error
    // (`=== undefined`, never `??`), so the null-rejection contract holds.
    const routes = input.routes === undefined ? contextRoutes(context) : input.routes;
    const mappings = input.mappings === undefined ? contextMappings(context) : input.mappings;
    const management = collectManagement(context);
    return {
        version: 1,
        generatedAt: input.now ?? new Date().toISOString(),
        app: buildApp(context),
        routes: collectRoutes(routes),
        mappings: collectMappings(mappings),
        config: collectConfig(input.configurationClasses ?? [], context.environment),
        jobs: collectJobs(input.jobs),
        ...(management === undefined ? {} : { management }),
    };
}

/**
 * The context's route registry, when it publishes one and exposes `getValue`.
 * Stubs in tests omit the method; a real context without the entry resolves to
 * `undefined` (the factory never throws on a miss).
 */
function contextRoutes(context: ApplicationContext): RouteSource | undefined {
    if (!like({ getValue: Function })(context)) return undefined;
    // oxlint-disable-next-line @ndigo/no-string-token-lookup -- the registry is published by @ndigo/boot under this name; it declares no ContextToken
    const registry = context.getValue('routeRegistry') as unknown;
    if (typeof registry !== 'object' || registry === null) return undefined;
    return like({ entries: Function, get: Function })(registry) ? (registry as RouteSource) : undefined;
}

/**
 * The context's mapping source, when the platform published one: either the
 * dispatcher (its `handlerMappings` read model) or a bare mapping table
 * (`getMappingEntries`/`getHandlerMethods`). Read structurally, so the
 * derivation needs no dispatcher type in the caller.
 */
function contextMappings(context: ApplicationContext): MappingSource | undefined {
    if (!like({ getValue: Function })(context)) return undefined;
    const value = context.getValue(DISPATCHER) as unknown;
    if (typeof value !== 'object' || value === null) return undefined;
    if ('handlerMappings' in value) return value as InspectDispatcherLike;
    if (like({ getMappingEntries: Function })(value) || like({ getHandlerMethods: Function })(value)) {
        return value as InspectMappingTable;
    }
    return undefined;
}
