/**
 * `@configurationProperties` — type-safe binding from environment properties.
 */
import { Constructable, classAnnotation } from '@ndigo/core';
import type { JSONValue } from '@ndigo/core';
import { z } from 'zod';
import { CONFIG_PROPS, defaultValue, nestedConfig, property } from '@ndigo/context';
import type { ApplicationContext } from '@ndigo/context';
import { bindConfigurationProperties } from './_configuration-properties-binding';

/**
 * The declaration `@configurationProperties` records: the keypath prefix,
 * the relaxed-binding opt-in, and the schema-mode zod type.
 */
interface ConfigurationPropertiesSpec {
    prefix?: string;
    relaxed?: boolean;
    schema?: z.ZodObject;
}

/**
 * The `@configurationProperties` handle — one key for the whole declaration.
 */
const configurationPropertiesSpec = classAnnotation<ConfigurationPropertiesSpec>(CONFIG_PROPS, { advised: false });

/**
 * Options for {@link configurationProperties}.
 *
 * @example
 * ```ts
 * const value = {} as ConfigurationPropertiesOptions;
 * ```
 */
export interface ConfigurationPropertiesOptions {
    /**
     * Enable relaxed binding: a field's declared keypath and its camelCase,
     * kebab-case and snake_case spellings all match the environment either
     * way (a camelCase field finds a kebab env key and vice versa). Off by
     * default — exact keypaths are the contract.
     */
    relaxed?: boolean;
    /**
     * Zod schema describing the bound values. When present, the
     * class binds in **schema mode**: every shape key resolves
     * `${prefix}.${key}` from the environment, and coercion, requiredness
     * and defaults all come from the schema (`z.default()` replaces
     * `@defaultValue`; no `@property` decorators needed). A missing required
     * key or a failed coercion throws at boot, naming the class. Schema mode
     * `@property`/`@defaultValue`/`@nestedConfig` decorators on the
     * class — the schema is the single source of truth.
     *
     * Schema keys are resolved **exactly** as `${prefix}.${key}`: schema mode
     * never probes the relaxed kebab/snake spellings, even when `relaxed` is
     * also set. Relaxed binding is a field-decorator-mode contract.
     */
    schema?: z.ZodObject;
}

/**
 * Marks a class as a configuration properties holder and optionally sets a
 * property key prefix.
 *
 * When the application starts, every field decorated with `@property` on the
 * class is bound from the environment (converted via `getPropertyAs`). If a
 * prefix is given, property paths are prefixed with it (e.g. prefix = 'server')
 * makes `@property('port')` resolve `server.port`. The bound
 * instance is auto-registered as an entry keyed by the camelCase-derived
 * class name (`ServerConfig` → `serverConfig`) — an existing entry of that
 * name (e.g. a hand-written `@entry()`) is overwritten by the bound instance.
 *
 * **Conversion target.** A field's target type is, in order: the
 * explicit type passed to `@property(path, Type)`; else the type inferred
 * from the field's initializer (`port = 0` → `number`, `flag = false` →
 * `boolean`, `at = new Date()` → `date`); else `String`. An untyped field
 * with NO initializer (`port!: number` is erased at runtime) therefore binds
 * the raw value with no conversion — declare the type explicitly or
 * initialize the field to get numeric/boolean/date conversion.
 *
 * Use with `@property` (+ optional `@defaultValue` / `@nestedConfig`) from
 * `@ndigo/context`.
 *
 * @param prefix - Optional property key prefix applied to all `@property` fields.
 * @param options - Additional binding options.
 * @returns A class decorator.
 *
 * @example
 * ```ts
 * import { configurationProperties, getConfigurationPropertiesPrefix } from '@ndigo/boot';
 * import { property, defaultValue } from '@ndigo/context';
 *
 * @configurationProperties('server')
 * class ServerConfig {
 *     @property('port', Number) @defaultValue('8080') port!: number;
 *     @property('host', String) @defaultValue('localhost') host!: string;
 * }
 *
 * getConfigurationPropertiesPrefix(ServerConfig); // 'server'
 * ```
 */
export function configurationProperties(prefix?: string, options?: ConfigurationPropertiesOptions) {
    return function <T extends Constructable<unknown>>(target: T, context: ClassDecoratorContext): T {
        configurationPropertiesSpec({
            ...(prefix !== undefined ? { prefix } : {}),
            ...(options?.relaxed ? { relaxed: true } : {}),
            ...(options?.schema ? { schema: options.schema } : {}),
        })(target, context);
        return target;
    };
}

/**
 * Utility to check if a class is decorated with `@configurationProperties`.
 *
 * @param target - The class (or instance) to inspect.
 * @returns Whether the target carries the `@configurationProperties` metadata.
 *
 * @example
 * ```ts
 * if (isConfigurationProperties(ServerConfig)) {
 *     console.log('prefix:', getConfigurationPropertiesPrefix(ServerConfig));
 * }
 * ```
 */
export function isConfigurationProperties(target: unknown): boolean {
    return configurationPropertiesSpec.has(target);
}

/**
 * Reads the optional prefix from a `@configurationProperties` class.
 *
 * @param target - The decorated class (or instance) to inspect.
 * @returns The declared prefix, or `undefined` when none was set.
 *
 * @example
 * ```ts
 * const prefix = getConfigurationPropertiesPrefix(ServerConfig); // 'server'
 * ```
 */
export function getConfigurationPropertiesPrefix(target: unknown): string | undefined {
    return configurationPropertiesSpec.of(target)?.prefix;
}

export { property, defaultValue, nestedConfig };

// The declaration-probing seam moved to `@ndigo/context`; it is
// re-exported here unchanged so existing consumers (`@ndigo/inspect`, the
// boot test suite) keep resolving through `@ndigo/boot`'s barrel.
export { declaredConfigurationProperties, relaxedKeyCandidates } from '@ndigo/context';
export type { DeclaredConfigurationProperty } from '@ndigo/context';

/**
 * Result of resolving a configuration properties class against an application context.
 *
 * @example
 * ```ts
 * const value = {} as ConfigurationPropertiesResult;
 * ```
 */
export interface ConfigurationPropertiesResult<T> {
    /** The resolved instance with bound property values. */
    instance: T;
    /** Whether all properties resolved successfully (always true — binders throw on failure). */
    isValid: boolean;
    /**
     * Bound paths and their resolved values. Never contains decrypted secret
     * plaintext: a scalar binding whose raw source value was a `{cipher:…}`
     * marker holds `REDACTED_VALUE` instead of the plaintext. A nested
     * `@nestedConfig` field records the bound sub-object by its top-level key.
     */
    bindings: Record<string, JSONValue | undefined>;
}

/**
 * Resolves a `@configurationProperties` class against an application context,
 * binding each `@property` field to its converted value from the environment.
 *
 * Fail-loud: a missing required field (no `@defaultValue`) or a
 * conversion failure throws, naming class.field + attempted value + target
 * type. Nested fields bind recursively via `@nestedConfig`.
 *
 * @param ctor - The configuration properties class constructor.
 * @param context - The application context providing the environment.
 * @returns The resolved instance and binding metadata.
 *
 * @example
 * ```ts
 * const { instance, bindings } = resolveConfigurationProperties(ServerConfig, context);
 * console.log(instance.port, bindings);
 * ```
 */
export function resolveConfigurationProperties<T>(
    ctor: new () => T,
    context: ApplicationContext
): ConfigurationPropertiesResult<T> {
    const instance = new ctor();
    const bindings = bindConfigurationProperties(ctor, instance, context);
    return { instance, isValid: true, bindings };
}
