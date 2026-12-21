/**
 * Decorator metadata keys and readers for configuration classes.
 *
 * The keys predate the annotation primitives and stay stable (boot's binder
 * and `@ndigo/inspect` read them); the handles carry the read/write surface
 * so the decorators and these readers share one definition of each key.
 */
import { annotationHandle, classAnnotation, fieldAnnotation, methodAnnotation } from '@ndigo/core';
import type { JSONObject } from '@ndigo/core';
import type { ContextToken } from '@ndigo/factory';
import type { PropertyDeclaration } from './configuration-metadata.js';

export interface EntryMetadata {
    name: string;
    token?: ContextToken<unknown>;
}

export const { defineProperty, getOwnPropertyDescriptor } = Reflect,
    CONFIG_CONSTRUCTOR = 'config:constructor',
    CONFIG_PROPERTY = 'config:property',
    // Two-segment per the annotation grammar (`<namespace>:<name>`). The
    // previous form, `config:property:source`, read like a member annotation
    // and could not be expressed as a handle.
    CONFIG_PROPERTY_SOURCE = 'config:propertySource',
    CONFIG_DEFAULT_VALUE = 'config:defaultValue',
    CONFIG_NESTED = 'config:nested',
    CONFIG_IMPORTS = 'config:imports',
    CONFIG_ENTRY = 'config:entry';

/**
 * The configuration annotation handles, one per key. Field keys are
 * per-field (`key:field`); `config:propertySource` accumulates an array via
 * `prependMetadata`, so it has no decorator factory.
 */
export const configurationSpec = classAnnotation<true>(CONFIG_CONSTRUCTOR, { advised: false }),
    propertySpec = fieldAnnotation<PropertyDeclaration>(CONFIG_PROPERTY, { advised: false }),
    defaultValueSpec = fieldAnnotation<string>(CONFIG_DEFAULT_VALUE, { advised: false }),
    nestedConfigSpec = fieldAnnotation<true>(CONFIG_NESTED, { advised: false }),
    entrySpec = methodAnnotation<EntryMetadata>(CONFIG_ENTRY, { advised: false }),
    propertySourceSpec = annotationHandle<JSONObject[]>(CONFIG_PROPERTY_SOURCE, { advised: false }),
    importsSpec = annotationHandle<Function[]>(CONFIG_IMPORTS, { advised: false });

// Metadata getter functions — all reads go through the handles, which
// accept a class or an instance and resolve inherited declarations.
export const hasConfigurationMetadata = (target: unknown): boolean => configurationSpec.has(target),
    hasPropertyMetadata = (target: unknown, propertyKey: string | symbol): boolean =>
        propertySpec.has(target, propertyKey),
    hasPropertySourceMetadata = (target: unknown): boolean => propertySourceSpec.has(target),
    hasEntryMetadata = (target: unknown, propertyKey: string | symbol): boolean => entrySpec.has(target, propertyKey),
    getPropertyMetadata = (target: unknown, propertyKey: string | symbol): string | undefined =>
        propertySpec.of(target, propertyKey)?.path,
    getPropertyDeclaration = (target: unknown, propertyKey: string | symbol): PropertyDeclaration | undefined =>
        propertySpec.of(target, propertyKey),
    getPropertySourceMetadata = (target: unknown): JSONObject[] => propertySourceSpec.of(target) ?? [],
    getImportsMetadata = (target: unknown): Function[] => importsSpec.of(target) ?? [],
    getEntryMetadataRecord = (target: unknown, propertyKey: string | symbol): EntryMetadata =>
        entrySpec.of(target, propertyKey) as EntryMetadata;
