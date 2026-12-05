/**
 * Value resolution and conversion for `@configurationProperties` binding.
 */
import type { Constructable, JSONValue } from '@ndigo/core';
import { REDACTED_VALUE, isSecretMarkerLike, PROPERTY_KEY, relaxedKeyCandidates, toLookupKey } from '@ndigo/context';
import type { ApplicationContext, PropertyDeclaration } from '@ndigo/context';

/**
 * A field's resolved environment key plus its value. Relaxed binding can
 * match a spelled variant, so the typed re-read MUST use the winning key —
 * not the exact path the decorator declared.
 */
export interface ResolvedProperty {
    /** The resolver key that matched, or the exact declared key when absent. */
    key: string;
    /** The resolved value, or `undefined` when nothing matched. */
    value: JSONValue | undefined;
}

/**
 * Resolves the property key for a field under a class prefix.
 *
 * Exact keypath first (the default contract). With `{ relaxed: true }`, the
 * key's camelCase, kebab-case, and snake_case spellings are also tried so a
 * camelCase field finds a kebab/snake env key AND a kebab/snake field finds a
 * camelCase env key — symmetric normalization. The returned `key` is
 * the spelling that actually matched, so typed reads convert the right value.
 */
export function valueAt(
    environment: { getProperty(key: string): JSONValue | undefined },
    prefix: string | undefined,
    fieldPath: string,
    relaxed: boolean
): ResolvedProperty {
    const base = prefix ? `${prefix}.${fieldPath}` : fieldPath;
    const candidates = relaxed ? relaxedKeyCandidates(base) : [toLookupKey(base)];
    for (const lookup of candidates) {
        const value = environment.getProperty(lookup);
        if (value !== undefined) return { key: lookup, value };
    }
    return { key: toLookupKey(base), value: undefined };
}

/**
 * The value recorded in `ConfigurationPropertiesResult.bindings` for a bound
 * key: the resolved value normally, or `REDACTED_VALUE` when the key's RAW
 * source value is a `{cipher:…}` secret marker — in which case the resolved
 * value is decrypted plaintext and must never reach the map. `getRawProperty`
 * reads the pre-decryption source value, so the marker is detectable without
 * any decryptor seam.
 *
 * LIMITATION: a marker reached indirectly through a `${placeholder}` is not
 * detected (the raw source holds the placeholder, not the marker), so such a
 * value is recorded as resolved. Documented, not silently ignored.
 */
export function bindingValue(
    environment: {
        getProperty(key: string): JSONValue | undefined;
        getRawProperty(key: string): JSONValue | undefined;
    },
    key: string,
    resolved: JSONValue | undefined
): JSONValue | undefined {
    if (resolved === undefined) return resolved;
    return isSecretMarkerLike(environment.getRawProperty(key)) ? REDACTED_VALUE : resolved;
}

/**
 * Resolves the conversion target name for a field: the `@property(path, Type)`
 * declared type first, else inference from the instance's current value.
 */
export function targetFor(instance: unknown, key: string, meta: Record<string, unknown>): string {
    const declaration = meta[`${PROPERTY_KEY}${key}`] as PropertyDeclaration | undefined;
    const declared = declaration?.type as Constructable<number | boolean | Date | string> | string | undefined;
    if (typeof declared === 'string') return declared;
    if (typeof declared === 'function') return declared.name.toLowerCase();
    // No declared type: infer from the field's current value (initialized by
    // `new ctor()`; `undefined`/absent → String). Previously recursed forever.
    // T is an unconstrained generic property bag — key access needs the cast.
    const bag = instance as Record<string, unknown>;
    return inferTarget(bag[key]);
}

/**
 * Infers the conversion target from the field's current value
 * (`new ctor()` initializes fields; `undefined`/absent → String).
 */
function inferTarget(value: unknown): string {
    if (typeof value === 'number') return 'number';
    if (typeof value === 'boolean') return 'boolean';
    if (value instanceof Date) return 'date';
    return 'string';
}

/**
 * The per-field conversion target for a primitive name (`number`/`boolean`/
 * `date`/`string`), as a constructor the conversion service can key on.
 */
type ConversionTarget = NumberConstructor | BooleanConstructor | DateConstructor | StringConstructor;

function converterFor(target: string): ConversionTarget {
    switch (target) {
        case 'number':
            return Number;
        case 'boolean':
            return Boolean;
        case 'date':
            return Date;
        default:
            return String;
    }
}

/**
 * Typed read through the environment with the per-field conversion target.
 * Each branch is a separate concrete call so the generic infers a concrete
 * value type (a union target would collapse the inference).
 */
export function getValueAs(
    environment: NonNullable<ApplicationContext['environment']>,
    path: string,
    target: string,
    required: boolean
): unknown {
    const field = converterFor(target);
    if (typeof field === 'function' && field.name === 'Number') {
        return required ? environment.getRequiredPropertyAs(path, Number) : environment.getPropertyAs(path, Number);
    }
    if (typeof field === 'function' && field.name === 'Boolean') {
        return required ? environment.getRequiredPropertyAs(path, Boolean) : environment.getPropertyAs(path, Boolean);
    }
    if (typeof field === 'function' && field.name === 'Date') {
        return required ? environment.getRequiredPropertyAs(path, Date) : environment.getPropertyAs(path, Date);
    }
    return required ? environment.getRequiredPropertyAs(path, String) : environment.getPropertyAs(path, String);
}

/**
 * Converts a raw string through the environment's ConversionService for the
 * given target name. Uses the resolver's native default-value path when the
 * property is absent (`getPropertyAs(key, type, default)` already converts
 * the fallback, P1).
 */
export function convertRaw(
    environment: NonNullable<ApplicationContext['environment']>,
    path: string,
    target: string,
    raw: string,
    required: boolean
): unknown {
    const converter = converterFor(target);
    const name = (converter as { name?: string }).name;
    if (name === 'Number') {
        return required
            ? environment.getRequiredPropertyAs(path, Number)
            : environment.getPropertyAs(path, Number, Number(raw));
    }
    if (name === 'Boolean') {
        return required
            ? environment.getRequiredPropertyAs(path, Boolean)
            : environment.getPropertyAs(path, Boolean, Boolean(raw));
    }
    if (name === 'Date') {
        return required
            ? environment.getRequiredPropertyAs(path, Date)
            : environment.getPropertyAs(path, Date, new Date(raw));
    }
    return required ? environment.getRequiredPropertyAs(path, String) : environment.getPropertyAs(path, String, raw);
}
