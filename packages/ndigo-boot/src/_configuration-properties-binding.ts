/**
 * Binding orchestration for `@configurationProperties`: field mode, schema
 * mode, and recursive `@nestedConfig` binding.
 */
import { IllegalStateError } from '@ndigo/core';
import type { JSONValue } from '@ndigo/core';
import { getErrorMessage, isError } from '@ndigo/util';
import { CONFIG_PROPS, DEFAULT_KEY, NESTED_KEY, PROPERTY_KEY, getMetadata, parseSchemaConfig } from '@ndigo/context';
import type { ApplicationContext, PropertyDeclaration } from '@ndigo/context';
import type { z } from 'zod';
import { bindingValue, convertRaw, getValueAs, targetFor, valueAt } from './_configuration-properties-values';

const { defineProperty } = Reflect;

/**
 * The declaration `@configurationProperties` records, as read back from class
 * metadata during binding.
 */
interface BindingSpec {
    prefix?: string;
    relaxed?: boolean;
    schema?: z.ZodObject;
}

/**
 * Binds a `@configurationProperties` instance from its context environment.
 *
 * @param ctor - The configuration properties class constructor.
 * @param instance - The fresh instance whose fields are bound.
 * @param context - The application context providing the environment.
 * @returns The bound paths and their resolved values.
 */
export function bindConfigurationProperties<T>(
    ctor: new () => T,
    instance: T,
    context: ApplicationContext
): Record<string, JSONValue | undefined> {
    const meta = getMetadata(ctor);
    const spec = meta[CONFIG_PROPS] as BindingSpec | undefined;
    const prefix = spec?.prefix;
    const relaxed = spec?.relaxed === true;
    const schema = spec?.schema;

    if (schema) {
        return resolveFromSchema(ctor, instance, prefix, schema, context);
    }

    const bindings: Record<string, JSONValue | undefined> = {};

    for (const key of Object.getOwnPropertyNames(instance)) {
        const isNested = meta[`${NESTED_KEY}${key}`] === true;

        if (isNested) {
            // Bind recursively into the nested field's existing instance
            // (author provides the initializer; @nestedConfig alone, no @property —
            // the field NAME is the sub-prefix: `db` → `server.db`).
            const fieldInstance = (instance as Record<string, unknown>)[key] as Record<string, unknown>;
            resolveNested(ctor, key, key, prefix, fieldInstance, context, relaxed);
            Object.assign(bindings, { [`${prefix ? `${prefix}.` : ''}${key}`]: fieldInstance });
            continue;
        }

        const declaration = meta[`${PROPERTY_KEY}${key}`] as PropertyDeclaration | undefined;
        const fieldPath = declaration?.path;
        if (!fieldPath) continue;

        const fullPath = prefix ? `${prefix}.${fieldPath}` : fieldPath;
        const environment = context.environment;
        if (!environment) {
            throw new IllegalStateError(`Cannot bind ${ctor.name}.${key}: the application context has no environment`);
        }

        const resolved = valueAt(environment, prefix, fieldPath, relaxed);
        if (resolved.value === undefined) {
            const rawDefault = meta[`${DEFAULT_KEY}${key}`] as string | undefined;
            if (rawDefault !== undefined) {
                // The resolver's getPropertyAs(key, type, default) converts a
                // default through the same path as a real value.
                const target = targetFor(instance, key, meta);
                const typed = convertRaw(environment, fullPath, target, rawDefault, false);
                bindings[fullPath] = rawDefault;
                defineProperty(instance as Record<string, unknown>, key, {
                    value: typed,
                    configurable: true,
                    writable: true,
                    enumerable: true,
                });
                continue;
            }
            throw new IllegalStateError(`Missing required property "${fullPath}" for ${ctor.name}.${key}`);
        }

        const targetType = targetFor(instance, key, meta);
        let typed: JSONValue;
        try {
            // Read through the WINNING key so a relaxed hit converts the same
            // spelling that resolved.
            typed = getValueAs(environment, resolved.key, targetType, true) as JSONValue;
        } catch (error) {
            // The key path identifies the binding; the value is deliberately
            // NOT interpolated — it may be a decrypted secret,
            // and the underlying resolver error already names the attempted
            // value (redacted when a decryptor is wired).
            throw new IllegalStateError(
                `Cannot bind ${ctor.name}.${key} from "${resolved.key}": ${(error as Error).message}`,
                isError(error) ? { cause: error } : undefined
            );
        }
        bindings[resolved.key] = bindingValue(environment, resolved.key, resolved.value);
        defineProperty(instance as Record<string, unknown>, key, {
            value: typed,
            configurable: true,
            writable: true,
            enumerable: true,
        });
    }

    return bindings;
}

/**
 * Resolves a schema-mode `@configurationProperties` class: every
 * schema shape key binds `${prefix}.${key}` from the environment; coercion,
 * requiredness and defaults follow the schema. Values materialize onto the
 * instance (writable, enumerable) with the environment's values mirrored in
 * `bindings`. Fail-loud: missing required keys and failed coercions throw an
 * `IllegalStateError` naming the class and the offending value, matching the
 * field-mode contract.
 *
 * Schema keys are probed **exactly** as `${prefix}.${key}` — the relaxed
 * kebab/snake candidate set is a field-decorator-mode contract and is never
 * consulted here, even when the class also sets `{ relaxed: true }`.
 */
function resolveFromSchema<T>(
    ctor: new () => T,
    instance: T,
    prefix: string | undefined,
    schema: z.ZodObject,
    context: ApplicationContext
): Record<string, JSONValue | undefined> {
    const environment = context.environment;
    if (!environment) {
        throw new IllegalStateError(`Cannot bind ${ctor.name}: the application context has no environment`);
    }

    const bindings: Record<string, JSONValue | undefined> = {};
    const raw: Record<string, unknown> = {};
    const shape = schema.shape;

    for (const key of Object.keys(shape)) {
        const resolved = valueAt(environment, prefix, key, false);
        if (resolved.value !== undefined) {
            raw[key] = resolved.value;
            bindings[resolved.key] = bindingValue(environment, resolved.key, resolved.value);
        }
    }

    let parsed: Record<string, unknown>;
    try {
        parsed = parseSchemaConfig(schema, raw) as Record<string, unknown>;
    } catch (error) {
        const message = getErrorMessage(error);
        throw new IllegalStateError(
            `Cannot bind ${ctor.name} from schema keys (${Object.keys(raw).join(', ')}): ${message}`,
            isError(error) ? { cause: error } : undefined
        );
    }

    for (const [key, value] of Object.entries(parsed)) {
        defineProperty(instance as Record<string, unknown>, key, {
            value,
            configurable: true,
            writable: true,
            enumerable: true,
        });
    }

    return bindings;
}

/**
 * Binds a nested `@nestedConfig` object in place: the sub-prefix is the field's
 * `@property` keypath, and the nested object's own `@property` fields bind
 * under it. The nested object is the field's existing instance (the author
 * writes a field initializer — decorators cannot see field types).
 */
function resolveNested<T>(
    root: new () => T,
    fieldName: string,
    fieldPath: string,
    prefix: string | undefined,
    nestedInstance: Record<string, unknown>,
    context: ApplicationContext,
    relaxed: boolean
): void {
    const nestedMeta = getMetadata(nestedInstance.constructor as new () => unknown);
    const base = prefix ? `${prefix}.${fieldPath}` : fieldPath;

    for (const key of Object.getOwnPropertyNames(nestedInstance)) {
        const innerDeclaration = nestedMeta[`${PROPERTY_KEY}${key}`] as PropertyDeclaration | undefined;
        const fieldPathInner = innerDeclaration?.path;
        if (!fieldPathInner) continue;
        const innerNested = nestedMeta[`${NESTED_KEY}${key}`] === true;
        const fullPath = `${base}.${fieldPathInner}`;
        const environment = context.environment;
        if (!environment) {
            throw new IllegalStateError(
                `Cannot bind ${root.name}.${fieldName}.${key}: the application context has no environment`
            );
        }
        if (innerNested) {
            const innerInstance = nestedInstance[key] as Record<string, unknown>;
            resolveNested(
                root,
                `${fieldName}.${key}`,
                `${fieldPath}.${fieldPathInner}`,
                prefix,
                innerInstance,
                context,
                relaxed
            );
            continue;
        }
        const resolved = valueAt(environment, undefined, fullPath, relaxed);
        if (resolved.value === undefined) {
            const rawDefault = nestedMeta[`${DEFAULT_KEY}${key}`] as string | undefined;
            if (rawDefault !== undefined) {
                // The nested default goes through `convertRaw` — the
                // same conversion path as top-level defaults (and real
                // values) — so `@defaultValue('5432')` binds a number, not
                // the raw string.
                const typed = convertRaw(
                    environment,
                    fullPath,
                    targetFor(nestedInstance, key, nestedMeta),
                    rawDefault,
                    false
                ) as JSONValue;
                defineProperty(nestedInstance as Record<string, unknown>, key, {
                    value: typed,
                    configurable: true,
                    writable: true,
                    enumerable: true,
                });
                continue;
            }
            throw new IllegalStateError(`Missing required property "${fullPath}" for ${root.name}.${fieldName}.${key}`);
        }
        // Winning-key read for nested relaxed hits too.
        const typed = getValueAs(
            environment,
            resolved.key,
            targetFor(nestedInstance, key, nestedMeta),
            true
        ) as JSONValue;
        defineProperty(nestedInstance as Record<string, unknown>, key, {
            value: typed,
            configurable: true,
            writable: true,
            enumerable: true,
        });
    }
}
