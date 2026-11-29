/**
 * Loads `application.json` / `application.toon` config files, with profile
 * support, into a configurable environment.
 */
import { IllegalStateError, JSONObject } from '@ndigo/core';
import type { ConfigurableEnvironment } from '@ndigo/context';
import type { ConfigFileReader } from '@ndigo/context';
import { getErrorMessage, getEnv } from '@ndigo/util';
import { parseToonDocument } from './_toon';

/**
 * The config-file format to load. `'auto'` (default) probes
 * `application.json` then `application.toon` per location — JSON wins on
 * collision; the other values restrict probing to one format, and
 * `NDIGO_CONFIG_IMPORT` paths whose extension contradicts a restricted
 * `format` error out (imports inherit the rule). TOON files
 * follow spec v4.4 and decode through the optional `@toon-format/toon` peer
 * (see {@link StandardConfigFileLoader}).
 *
 * @example
 * ```ts
 * type _Alias = ConfigFileFormat;
 * ```
 */
export type ConfigFileFormat = 'auto' | 'json' | 'toon';

/**
 * Options accepted by {@link StandardConfigFileLoader}.
 *
 * @example
 * ```ts
 * const value = {} as ConfigFileLoaderOptions;
 * ```
 */
export interface ConfigFileLoaderOptions {
    /**
     * The file reader seam. `null` (the default) disables file loading — used
     * by browser environments and specs.
     */
    reader?: ConfigFileReader | null;
    /**
     * `./config/`, `./` by default; overridden by `NDIGO_CONFIG_LOCATION`
     * (comma-separated directories). `optional:` prefixes are honored.
     */
    locations?: string[];
    /**
     * The base file name (without directory or extension). Defaults to
     * `application`.
     */
    baseName?: string;
    /**
     * Which file format(s) to probe. Defaults to `'auto'` (JSON first, then
     * TOON). See {@link ConfigFileFormat}.
     */
    format?: ConfigFileFormat;
    /**
     * TOON decoder seam. Defaults to a lazy `import('@toon-format/toon')`
     * (the optional peer). Injectable for specs and alternative validators;
     * must return the plain JSON object the document decodes to. TOON strict
     * mode (spec §14) is the default of the reference decoder.
     */
    decodeToon?: (content: string) => JSONObject | Promise<JSONObject>;
}

const DEFAULT_LOCATIONS = ['./config/', './'];

const withTrailingSlash = (location: string): string => (location.endsWith('/') ? location : `${location}/`);

const stripPrefix = (location: string): { path: string; optional: boolean; required: boolean } => ({
    path: location.replace(/^(optional|required):/, ''),
    optional: location.startsWith('optional:'),
    required: location.startsWith('required:'),
});

/**
 * Parse a JSON config document and include the file path in any decode error.
 *
 * @param content - The JSON text.
 * @param path - The file path for diagnostics.
 * @returns The parsed JSON object.
 * @throws `IllegalStateError` when the document is not valid JSON.
 *
 * @example
 * ```ts
 * parseJsonConfig();
 * ```
 */
export function parseJsonConfig(content: string, path: string): JSONObject {
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch (cause) {
        throw new IllegalStateError(`Config file "${path}" is not valid JSON: ${getErrorMessage(cause)}`, { cause });
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new IllegalStateError(
            `Config file "${path}" must decode to a JSON object (got ${
                Array.isArray(parsed) ? 'an array' : typeof parsed
            })`
        );
    }
    return parsed as JSONObject;
}

/**
 * Recursively merges `override` into `base` (mutates a copy of `base`):
 * objects merge, scalars override, **arrays replace**.
 *
 * @param base - The lower-precedence configuration object.
 * @param override - The object whose values win.
 * @returns A new object with `override` merged over `base`.
 *
 * @example
 * ```ts
 * mergeConfig(
 *     { server: { port: 8080, hosts: ['a'] } },
 *     { server: { port: 9090, hosts: ['b'] } }
 * );
 * // { server: { port: 9090, hosts: ['b'] } }
 * ```
 */
export function mergeConfig(base: JSONObject, override: JSONObject): JSONObject {
    const result: JSONObject = { ...base };
    for (const key of Object.keys(override)) {
        const value = override[key];
        const existing = result[key];
        if (isPlainObject(existing) && isPlainObject(value)) {
            result[key] = mergeConfig(existing as JSONObject, value as JSONObject);
        } else {
            result[key] = value; // scalars override, arrays replace
        }
    }
    return result;
}

const isPlainObject = (value: unknown): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Loads `application.json` / `application-{profile}.json` (and, when
 * `format` is `'auto'` or `'toon'`, `application.toon` /
 * `application-{profile}.toon` — JSON wins the collision) config files into
 * a `ConfigurableEnvironment`, orchestrated by boot AFTER profiles are
 * applied and BEFORE CLI/builder wiring (CLI \> boot \> files \> env \>
 * defaults). See: TOON is an opt-in, decode-only authoring format;
 * JSON stays the default.
 *
 * @example
 * ```ts
 * import { StandardConfigFileLoader } from '@ndigo/boot';
 * import { StandardEnvironment } from '@ndigo/context';
 *
 * const environment = new StandardEnvironment();
 * const reader = async (path: string) => (path.endsWith('application.json') ? '{"server":{"port":8080}}' : null);
 * const loader = new StandardConfigFileLoader({ reader });
 *
 * console.log(await loader.load(environment)); // 1
 * console.log(environment.getProperty('server.port')); // 8080
 * ```
 */
export class StandardConfigFileLoader {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "StandardConfigFileLoader".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object StandardConfigFileLoader]"
     */
    get [Symbol.toStringTag](): string {
        return 'StandardConfigFileLoader';
    }

    #reader: ConfigFileReader | null;
    #locations: string[];
    #baseName: string;
    #format: ConfigFileFormat;
    #decodeToon: ((content: string) => JSONObject | Promise<JSONObject>) | null;

    constructor(options: ConfigFileLoaderOptions = {}) {
        this.#reader = options.reader ?? null;
        this.#locations =
            options.locations ?? (getEnv('NDIGO_CONFIG_LOCATION') || DEFAULT_LOCATIONS.join(',')).split(',');
        this.#baseName = options.baseName ?? 'application';
        this.#format = options.format ?? 'auto';
        this.#decodeToon = options.decodeToon ?? null;
    }

    /**
     * Loads the config files into the given environment: base file first,
     * then per-active-profile files (later profiles higher precedence), then
     * `NDIGO_CONFIG_IMPORT` files. Each becomes a named source in registry
     * order (first = lowest precedence).
     *
     * @param environment - The environment to load into.
     * @returns The number of files loaded.
     */
    async load(environment: ConfigurableEnvironment): Promise<number> {
        const reader = this.#reader;
        if (!reader) return 0;

        const sources = environment.getPropertySources();
        let count = 0;

        const loadFile = async (path: string, required: boolean): Promise<boolean> => {
            const content = await reader(path);
            if (content === null) {
                if (required) {
                    throw new IllegalStateError(`Required config file not found: ${path}`);
                }
                return false;
            }
            const parsed = path.endsWith('.toon')
                ? await this.#parseToon(content, path)
                : parseJsonConfig(content, path);
            // All files (base + profile variants) deep-merge into ONE
            // `application` source: later files (profiles) override earlier
            // ones (objects merge, scalars override, arrays replace). Nested
            // objects across files would otherwise be shadowed by
            // whole-subtree first-wins in the chain.
            const existing = sources.get(this.#baseName)?.properties;
            if (existing) {
                sources.replace(this.#baseName, mergeConfig(existing as JSONObject, parsed));
            } else {
                sources.addLast(this.#baseName, parsed);
            }
            count++;
            return true;
        };

        const addLocation = async (fileName: string): Promise<boolean> => {
            // First-present-wins per file across locations; no cross-location merge.
            const probes: ConfigFileFormat[] = this.#format === 'auto' ? ['json', 'toon'] : [this.#format];
            const probeNames = probes.map((format) => `${fileName}.${format}`);
            for (const rawLocation of this.#locations) {
                const { path: location, optional, required } = stripPrefix(rawLocation.trim());
                // `required:` covers the probed formats as a pair: fail fast for
                // this location only after both probes missed it, so a later
                // location cannot silently substitute (original semantics).
                const effectiveRequired = required && !optional;
                for (const format of probes) {
                    // oxlint-disable-next-line no-await-in-loop -- formats are probed in order so JSON wins the collision; locations must be probed in order so an earlier hit stops the search.
                    if (await loadFile(`${withTrailingSlash(location)}${fileName}.${format}`, false)) {
                        return true;
                    }
                }
                if (effectiveRequired) {
                    throw new IllegalStateError(
                        `Required config file not found: ${probeNames.join(' / ')} in ${this.#locations.join(', ')}`
                    );
                }
            }
            return false;
        };

        await addLocation(this.#baseName);
        // Profile order is meaningful: later profiles must not shadow earlier
        // ones, so each is resolved (and may throw) before the next loads.
        for (const profile of environment.activeProfiles) {
            // oxlint-disable-next-line no-await-in-loop -- activeProfiles are first-present-wins and ordered; parallelizing would race the merge semantics.
            await addLocation(`${this.#baseName}-${profile}`);
        }

        const importValue = getEnv('NDIGO_CONFIG_IMPORT');
        if (importValue) {
            // Imports load in declaration order and share the same
            // first-present-wins source chain, so they must stay sequential.
            for (const spec of importValue.split(',')) {
                const trimmed = spec.trim();
                if (!trimmed) continue;
                const { path, optional } = stripPrefix(trimmed);
                // A restricted `format` admits one parser; an import whose
                // extension contradicts it must not sidestep the option
                // (imports inherit the `format` rule).
                if (this.#format !== 'auto') {
                    const actual = path.endsWith('.toon') ? 'toon' : 'json';
                    if (actual !== this.#format) {
                        throw new IllegalStateError(
                            `NDIGO_CONFIG_IMPORT file "${path}" is ${actual.toUpperCase()} but the loader's format option is '${this.#format}'. ` +
                                'Remove the format option or convert the file.'
                        );
                    }
                }
                // oxlint-disable-next-line no-await-in-loop -- imports resolve into one ordered source chain; parallel loads would race last-writer semantics.
                await loadFile(path, !optional);
            }
        }

        return count;
    }

    /**
     * Decodes a `.toon` document (spec v4.4) into the JSON object the
     * property-source merge consumes — the shared {@link parseToonDocument}
     * contract (strict mode, JSON-shaped rename hint, object shape guard,
     * bounded decoder diagnostics). The JSON path intentionally keeps its raw
     * `JSON.parse` errors; TOON errors carry the file path and a sanitized,
     * truncated decoder message.
     */
    async #parseToon(content: string, path: string): Promise<JSONObject> {
        return parseToonDocument(content, path, this.#decodeToon ?? undefined);
    }
}
