/**
 * `management.*` configuration reads and the exposure model.
 */
import { type ConfigurableEnvironment, type Environment } from '@ndigo/context';
import { z } from 'zod';

/**
 * The management endpoint vocabulary: the ids the exposure model, guard
 * scoping, and controllers share.
 *
 * @example
 * ```ts
 * const id: ManagementEndpointId = 'health';
 * ```
 */
export type ManagementEndpointId = 'health' | 'metrics' | 'info' | 'loggers' | 'env' | 'configprops';

/**
 * The endpoint ids the exposure model understands. `'*'` expands to this
 * set; `exclude` wins over `include`.
 *
 * @example
 * ```ts
 * const ids: readonly string[] = MANAGEMENT_ENDPOINT_IDS;
 * ```
 */
export const MANAGEMENT_ENDPOINT_IDS: readonly ManagementEndpointId[] = Object.freeze([
    'health',
    'metrics',
    'info',
    'loggers',
    'env',
    'configprops',
] as const);

/** The root path each endpoint id serves at. */
const ENDPOINT_PATHS: Record<ManagementEndpointId, string> = Object.freeze({
    health: '/health',
    metrics: '/metrics',
    info: '/info',
    loggers: '/loggers',
    env: '/env',
    configprops: '/configprops',
});

/** Whether a string is a known management endpoint id. */
function isManagementEndpointId(value: string): value is ManagementEndpointId {
    return (MANAGEMENT_ENDPOINT_IDS as readonly string[]).includes(value);
}

/**
 * The exposure defaults when neither options nor a `management.*` source
 * section is present: the two pre-existing endpoints stay
 * served, everything new is opt-in.
 *
 * The endpoints carry no built-in authentication: guard them before enabling
 * `/env`, `/loggers`, or `/configprops` on a reachable interface.
 *
 * @example
 * ```ts
 * const exposure: readonly string[] = DEFAULT_EXPOSURE; // ['health', 'metrics']
 * ```
 */
export const DEFAULT_EXPOSURE: readonly ManagementEndpointId[] = Object.freeze(['health', 'metrics'] as const);

/**
 * Schema for the `management` config-file section — validation and the
 * file-model defaults live here (the shape that boot's schema
 * mode would apply; the reader below reuses it without importing
 * `@ndigo/boot`, per the REU-9 layering).
 */
const exposureShape = z.object({
    include: z.array(z.string()).default(() => ['health', 'metrics']),
    exclude: z.array(z.string()).default(() => []),
});
const envShape = z.object({
    showValues: z.boolean().default(() => false),
});
const metricsShape = z.object({
    unitSuffixes: z.boolean().default(() => true),
});
const endpointsShape = z.object({
    exposure: exposureShape.default(() => exposureShape.parse({})),
    env: envShape.default(() => envShape.parse({})),
    metrics: metricsShape.default(() => metricsShape.parse({})),
});
const groupsShape = z.record(z.string(), z.object({ include: z.array(z.string()).default(() => []) }));
const healthShape = z.object({
    groups: groupsShape.default(() => groupsShape.parse({})),
});

/**
 * Schema for the `management` config-file section — validation and the
 * file-model defaults live here (the shape that boot's schema
 * mode would apply; the reader below reuses it without importing
 * `@ndigo/boot`, per the REU-9 layering).
 *
 * @example
 * ```ts
 * const settings = managementSchema.parse({});
 * ```
 */
export const managementSchema = z
    .object({
        endpoints: endpointsShape.default(() => endpointsShape.parse({})),
        health: healthShape.default(() => healthShape.parse({})),
    })
    .default(() => ({ endpoints: endpointsShape.parse({}), health: healthShape.parse({}) }));

/**
 * The validated `management.*` settings (see {@link managementSchema}).
 *
 * @example
 * ```ts
 * const properties: ManagementProperties = {};
 * ```
 */
export type ManagementProperties = z.infer<typeof managementSchema>;

/** A plain JSON object (property-source documents are JSON). */
type JSONRecord = Record<string, unknown>;

const isPlainRecord = (value: unknown): value is JSONRecord =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Merges `over` onto `base` recursively, arrays and scalars replace
 * whole — the property-index precedence model for nested documents.
 */
function deepMerge(base: JSONRecord, over: JSONRecord): JSONRecord {
    const merged: JSONRecord = { ...base };
    for (const [key, value] of Object.entries(over)) {
        const existing = merged[key];
        merged[key] = isPlainRecord(existing) && isPlainRecord(value) ? deepMerge(existing, value) : value;
    }
    return merged;
}

/**
 * Reads the `management` config-file section from the environment's
 * property sources.
 *
 * Sources are visited lowest-precedence first and their `management`
 * subtrees deep-merged, so the result matches exactly what the property
 * index would resolve per dotted key — the same JSON-file convention
 * `@configurationProperties` classes bind. Values are raw source text:
 * no placeholder resolution, no secret decryption.
 *
 * The defaults kick in per missing section (`endpoints.exposure.include`
 * defaults to `["health","metrics"]`), so `{}` is a valid configuration.
 *
 * @param environment - The application environment.
 * @returns The validated management settings.
 *
 * @example
 * ```ts
 * const settings = readManagementSettings(context.environment);
 * settings.endpoints.exposure.include; // ['health', 'metrics']
 * ```
 */
export function readManagementSettings(environment: Environment | undefined): ManagementProperties {
    // `getPropertySources` is the configurable-environment seam (the same
    // cast the property-source processor applies, configuration.ts).
    const sources = (environment as ConfigurableEnvironment | undefined)?.getPropertySources();
    if (!sources) {
        return managementSchema.parse({});
    }
    let merged: JSONRecord = {};
    const ordered = [...sources.entries()].reverse(); // lowest precedence first
    for (const [, source] of ordered) {
        const section = source.properties['management'];
        if (isPlainRecord(section)) {
            merged = deepMerge(merged, section);
        }
    }
    return managementSchema.parse(merged);
}

/**
 * Computes the served endpoint-id set from an exposure pair.
 *
 * `'*'` in `include` expands to every known id; unknown ids are dropped
 * (the schema documents the vocabulary); `exclude` wins over `include`.
 *
 * @param include - The ids to serve (or `'*'`).
 * @param exclude - The ids to withhold.
 * @returns The served id set.
 *
 * @example
 * ```ts
 * resolveExposure(['*'], ['env']); // every endpoint except 'env'
 * ```
 */
export function resolveExposure(
    include: readonly string[] | undefined = DEFAULT_EXPOSURE,
    exclude: readonly string[] | undefined = []
): ReadonlySet<ManagementEndpointId> {
    const excluded = new Set(exclude);
    const candidates = include.includes('*') ? MANAGEMENT_ENDPOINT_IDS : include;
    const selected = candidates.filter(
        (id): id is ManagementEndpointId => isManagementEndpointId(id) && !excluded.has(id)
    );
    return new Set(selected);
}

/**
 * The root path of a management endpoint id, e.g. `'loggers'` → `/loggers`.
 *
 * @param id - The endpoint id.
 * @returns The root path.
 *
 * @example
 * ```ts
 * endpointPath('loggers'); // '/loggers'
 * ```
 */
export function endpointPath(id: string): string | undefined {
    return isManagementEndpointId(id) ? ENDPOINT_PATHS[id] : undefined;
}

/**
 * Resolves whether an endpoint id is served: `options` (programmatic)
 * win over the `management.*` source section; the default
 * posture serves health+metrics.
 *
 * @param environment - The application environment (may be undefined pre-injection).
 * @param options - The programmatic exposure override.
 * @param id - The endpoint id to test.
 * @returns `true` when the endpoint is served.
 *
 * @example
 * ```ts
 * isEndpointExposed(context.environment, undefined, 'health'); // true
 * ```
 */
export function isEndpointExposed(
    environment: Environment | undefined,
    options: { include?: string[]; exclude?: string[] } | undefined,
    id: string
): boolean {
    if (!isManagementEndpointId(id)) {
        return false;
    }
    const settings = readManagementSettings(environment);
    return resolveExposure(
        options?.include ?? settings.endpoints.exposure.include,
        options?.exclude ?? settings.endpoints.exposure.exclude
    ).has(id);
}

/**
 * One management endpoint's effective exposure state.
 *
 * @example
 * ```ts
 * const state: ManagementEndpointExposure = { id: 'health', path: '/health', exposed: true };
 * ```
 */
export interface ManagementEndpointExposure {
    /** The endpoint id (`health`, `metrics`, `info`, `loggers`, `env`, `configprops`). */
    readonly id: ManagementEndpointId;
    /** The endpoint's root path (`/health`, `/info`, …). */
    readonly path: string;
    /** Whether the endpoint is served; disabled endpoints answer `404`. */
    readonly exposed: boolean;
}

/**
 * Computes the effective exposure state of every management endpoint:
 * programmatic `options` win over the `management.*` source section, defaults
 * apply, and the rows are sorted by endpoint id for deterministic output.
 * Every endpoint is reported, including disabled ones (their routes stay
 * registered and answer `404` per request).
 *
 * @param environment - The application environment (may be undefined pre-injection).
 * @param options - The programmatic exposure override.
 * @returns All endpoint states, sorted by id.
 *
 * @example
 * ```ts
 * resolveExposureState(undefined, { include: ['*'], exclude: ['env'] });
 * // [{ id: 'configprops', path: '/configprops', exposed: true }, …]
 * ```
 */
export function resolveExposureState(
    environment: Environment | undefined,
    options?: { include?: string[]; exclude?: string[] }
): ManagementEndpointExposure[] {
    const settings = readManagementSettings(environment);
    const exposed = resolveExposure(
        options?.include ?? settings.endpoints.exposure.include,
        options?.exclude ?? settings.endpoints.exposure.exclude
    );
    return [...MANAGEMENT_ENDPOINT_IDS]
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        .map((id) => ({ id, path: ENDPOINT_PATHS[id], exposed: exposed.has(id) }));
}
