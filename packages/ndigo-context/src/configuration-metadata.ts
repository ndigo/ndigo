/**
 * Configuration metadata shared by the `@configurationProperties` decorator
 * and the config-introspection tooling (`@ndigo/inspect`).
 *
 * Hosts the metadata-key and resolver-key machinery that binding
 * (`@ndigo/boot`'s `resolveConfigurationProperties`) and declaration probing
 * (`declaredConfigurationProperties`) both consume, so tooling does not have
 * to pull the whole boot layer. The public functions are re-exported
 * from `@ndigo/boot` unchanged for API continuity.
 */
import { compareBy, getSymbolMetadata, stringComparator } from '@ndigo/core';
import { z } from 'zod';
import { getImportsMetadata as readImportsMetadata } from './_configuration-metadata.js';

/**
 * A `@property` field's declaration: the environment keypath the field binds
 * from and, when `@property(path, Type)` carried one, the conversion target
 * (a type constructor or its name).
 *
 * @example
 * ```ts
 * const declaration: PropertyDeclaration = { path: 'server.port', type: Number };
 * ```
 */
export interface PropertyDeclaration {
    /** The property path to resolve from the environment. */
    path: string;
    /** The declared conversion target, when one was given. */
    type?: unknown;
}

/**
 * Returns the classes composed into a configuration by `@imports`, in
 * declaration order.
 *
 * @param target - The decorated class.
 * @returns The imported configuration classes.
 *
 * @example
 * ```ts
 * const imported = getImportsMetadata(AppConfig); // [NotificationsConfig]
 * ```
 */
export function getImportsMetadata(target: unknown): Function[] {
    return readImportsMetadata(target);
}

/** Metadata-key constants and helpers shared with `@ndigo/boot`'s binding
 * (and its schema decorator) — the metadata keys are written by the context
 * decorators and read here, so they live with the writer. */

/** The `@configurationProperties` class marker, carrying the declared binding spec. */
export const CONFIG_PROPS = 'boot:configurationProperties';

/** Field-level property metadata keys (set by the context decorators). */
export const PROPERTY_KEY = 'config:property:';
/** Metadata key for a field's default value. */
export const DEFAULT_KEY = 'config:defaultValue:';
/** Metadata key marking a nested configuration. */
export const NESTED_KEY = 'config:nested:';

/**
 * Reads configuration metadata from a class constructor.
 * @param target - The target.
 * @returns The metadata record.
 *
 * @example
 * ```ts
 * const meta = getMetadata(MyConfig);
 * ```
 */
export function getMetadata(target: unknown): Record<string, unknown> {
    return getSymbolMetadata(target);
}

/**
 * A configuration property declared by a `@configurationProperties` class.
 *
 * Deliberately value-free: it describes what a class *declares*, never what
 * the environment currently holds.
 *
 * @example
 * ```ts
 * const declared: DeclaredConfigurationProperty = { key: 'server.port', type: 'number' };
 * ```
 */
export interface DeclaredConfigurationProperty {
    /** The full environment keypath (`prefix.field`, e.g. `server.port`). */
    key: string;
    /** The declared conversion target (`number`/`boolean`/`date`/`string`), when derivable. */
    type?: string;
}

/**
 * The conversion target a `@property(path, Type)` field declares, as the
 * binding path resolves it (a string typeverbatim, a constructor lowercased).
 */
function declaredTypeOf(declared: unknown): string | undefined {
    if (typeof declared === 'string') return declared;
    if (typeof declared === 'function') return declared.name.toLowerCase();
    return undefined;
}

/**
 * Collect a class instance's declared keys into `into`, recursing through
 * `@nestedConfig` fields (the field name is the sub-prefix, mirroring
 * {@link resolveConfigurationProperties}).
 */
function collectDeclaredProperties(
    instance: Record<string, unknown>,
    prefix: string | undefined,
    into: Map<string, string | undefined>
): void {
    const meta = getMetadata(instance.constructor as new () => unknown);
    for (const fieldName of Object.getOwnPropertyNames(instance)) {
        if (meta[`${NESTED_KEY}${fieldName}`] === true) {
            const nestedInstance = instance[fieldName];
            if (nestedInstance !== null && typeof nestedInstance === 'object') {
                collectDeclaredProperties(
                    nestedInstance as Record<string, unknown>,
                    prefix ? `${prefix}.${fieldName}` : fieldName,
                    into
                );
            }
            continue;
        }
        const declaration = meta[`${PROPERTY_KEY}${fieldName}`] as PropertyDeclaration | undefined;
        const fieldPath = declaration?.path;
        if (!fieldPath) continue;
        const key = prefix ? `${prefix}.${fieldPath}` : fieldPath;
        if (!into.has(key)) into.set(key, declaredTypeOf(declaration?.type));
    }
}

/**
 * Metadata-only declared-key enumeration, used when the class constructor
 * throws and no instance can be built to introspect. The field name is
 * embedded in each metadata key (`config:property:<field>` /
 * `config:nested:<field>`), so the top-level keys are still recoverable.
 *
 * DEPTH LIMIT: an `@nestedConfig` subtree lives in the nested class's own metadata,
 * unreachable without an instance, so a nested field contributes only its
 * top-level key (`prefix.field`) — no descendants. The instance path (a
 * constructor that does not throw) recurses fully.
 */
function collectDeclaredPropertiesFromMetadata(
    meta: Record<string, unknown>,
    prefix: string | undefined,
    into: Map<string, string | undefined>
): void {
    for (const metaKey of Object.keys(meta)) {
        if (metaKey.startsWith(NESTED_KEY)) {
            const fieldName = metaKey.slice(NESTED_KEY.length);
            const key = prefix ? `${prefix}.${fieldName}` : fieldName;
            if (!into.has(key)) into.set(key, undefined);
            continue;
        }
        if (!metaKey.startsWith(PROPERTY_KEY)) continue;
        // The stored value is a `PropertyDeclaration` (`{ path, type? }`);
        // other `config:*` keys (`config:propertySource` from
        // `@propertySource`, the `config:defaultValue:`/`config:nested:`
        // entries) carry other shapes and are not field declarations.
        const declaration = meta[metaKey] as PropertyDeclaration | undefined;
        const fieldPath = declaration?.path;
        if (typeof fieldPath !== 'string') continue;
        const key = prefix ? `${prefix}.${fieldPath}` : fieldPath;
        if (!into.has(key)) into.set(key, declaredTypeOf(declaration?.type));
    }
}

/** zod def-type discriminants (the `ZodFirstPartyTypeKind` names) → declared conversion target. */
const SCHEMA_KIND_TARGETS: Record<string, string> = {
    string: 'string',
    number: 'number',
    boolean: 'boolean',
    date: 'date',
    object: 'object',
    array: 'array',
};

/** zod wrapper kinds whose value type is their inner type's kind (`.default()` et al.). */
const ZOD_WRAPPER_KINDS: Record<string, true> = {
    default: true,
    optional: true,
    nullable: true,
    readonly: true,
};

/**
 * The declared conversion target for a zod shape field. zod v4 ships
 * `ZodFirstPartyTypeKind` as a deprecated empty stub, so the first-party kind
 * is read structurally from the type's definition discriminant (`_def.type`),
 * which carries the same enum names. Transparent wrappers (`default`,
 * `optional`, `nullable`, `readonly`) are unwrapped to their inner type — a
 * `z.coerce.number().default(3000)` field is still `number`. A kind outside
 * the mapped set (or an absent discriminant) yields `undefined`: the type is
 * omitted, never guessed.
 */
function declaredTypeFromSchema(field: unknown): string | undefined {
    let node = field;
    // Bounded walk: wrapper chains are short; the cap guards a malformed/cyclic def.
    for (let depth = 0; depth < 8; depth++) {
        if (typeof node !== 'object' || node === null || !('_def' in node)) return undefined;
        const def = node._def;
        if (typeof def !== 'object' || def === null) return undefined;
        if (!('type' in def) || typeof def.type !== 'string') return undefined;
        if (ZOD_WRAPPER_KINDS[def.type] === true) {
            if (!('innerType' in def)) return undefined;
            node = def.innerType;
            continue;
        }
        return SCHEMA_KIND_TARGETS[def.type];
    }
    return undefined;
}

/**
 * Enumerate the configuration keys a `@configurationProperties` class declares,
 * without resolving any value.
 *
 * Field mode walks `@property` fields (plus `@nestedConfig` sub-objects); schema
 * mode walks the `schema` shape keys and maps each zod type to its declared
 * conversion target. Keys are the same full keypaths binding uses
 * (`prefix.field`), deduplicated and sorted. This is the introspection seam
 * for tooling that must list declared configuration without touching the
 * environment — and so without ever exposing a value.
 *
 * When a field-mode class's constructor throws, enumeration falls back to
 * metadata: top-level keys are still listed, but `@nestedConfig` subtrees are
 * limited to their top-level key (see `collectDeclaredPropertiesFromMetadata`).
 *
 * @param ctor - The configuration properties class constructor.
 * @returns The declared keys, sorted by key, with the declared type when known.
 *
 * @example
 * ```ts
 * const declared = declaredConfigurationProperties(AppConfig);
 * // [{ key: 'server.port', type: 'number' }]
 * ```
 */
export function declaredConfigurationProperties(ctor: new () => unknown): DeclaredConfigurationProperty[] {
    const meta = getMetadata(ctor);
    const spec = meta[CONFIG_PROPS] as { prefix?: string; schema?: z.ZodObject } | undefined;
    const prefix = spec?.prefix;
    const schema = spec?.schema;
    const declared = new Map<string, string | undefined>();

    if (schema) {
        for (const key of Object.keys(schema.shape)) {
            declared.set(prefix ? `${prefix}.${key}` : key, declaredTypeFromSchema(schema.shape[key]));
        }
    } else {
        try {
            const instance = new (ctor as new () => Record<string, unknown>)();
            collectDeclaredProperties(instance, prefix, declared);
        } catch {
            // A throwing constructor still declares its keys via metadata;
            // fall back to metadata-only enumeration (nested subtrees are
            // listed by their top-level key only — no recursion).
            collectDeclaredPropertiesFromMetadata(meta, prefix, declared);
        }
    }

    return [...declared]
        .map(([key, type]) => (type === undefined ? { key } : { key, type }))
        .sort(compareBy((declaredProperty) => declaredProperty.key, stringComparator.compare));
}

/**
 * Normalizes a key for relaxed binding: kebab/snake → camel (`host-name` /
 * `host_name` → `hostName`). Exact keypaths are the default; this only runs
 * when a class opts in via `{ relaxed: true }`.
 */
const camelize = (key: string): string => key.replace(/[-_]([a-z])/g, (_match, letter: string) => letter.toUpperCase());

/**
 * The candidate environment keys `valueAt` probes for a dotted key under
 * relaxed binding, exact key first, then its camelCase, kebab-case and
 * snake_case spellings — each rewritten to resolver-safe form via
 * `toLookupKey` and de-duplicated (a spelling that equals the exact key
 * collapses). This is the single definition of the relaxed candidate set, so
 * declaration probing (`@ndigo/inspect`) and binding cannot drift apart.
 *
 * @param key - The dotted keypath as declared (e.g. `server.hostName`).
 * @returns The lookup-ready candidate keys, exact key first.
 *
 * @example
 * ```ts
 * const candidates = relaxedKeyCandidates('server.hostName');
 * // ['server.hostName', 'server.hostName', ...]
 * ```
 */
export function relaxedKeyCandidates(key: string): string[] {
    return dedupeLookups([
        key,
        camelize(key),
        key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
        key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
    ]);
}

/** Rewrites each spelling to a lookup key, dropping duplicates (first wins). */
function dedupeLookups(spellings: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const spelling of spellings) {
        const lookup = toLookupKey(spelling);
        if (seen.has(lookup)) continue;
        seen.add(lookup);
        out.push(lookup);
    }
    return out;
}

/**
 * Rewrites a keypath into resolver-safe form: a hyphen is not an identifier
 * character, so a hyphenated segment must be expressed as a quoted bracket
 * access (`server.host-name` → `server["host-name"]`). Every other segment is
 * passed through untouched, so existing bracket syntax (`arr[1]`) is preserved.
 *
 * @param key - The dotted keypath.
 * @returns The equivalent keypath the environment can resolve.
 *
 * @example
 * ```ts
 * const lookup = toLookupKey('server.host-name');
 * // server["host-name"]
 * ```
 */
export function toLookupKey(key: string): string {
    let lookup = '';
    for (const segment of key.split('.')) {
        const part = segment.includes('-') ? `["${segment}"]` : segment;
        // Bracket segments attach directly (`server["host-name"]`); every
        // other segment keeps its dot separator.
        lookup += lookup === '' || part.startsWith('[') ? part : `.${part}`;
    }
    return lookup;
}
