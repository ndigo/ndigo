/**
 * Zod schema derivation for `@ndigo/orm` entities.
 */
import { z } from 'zod';
import { Constructable, FrameworkError } from '@ndigo/core';
import { columnTypeFamily } from './column-type';
import { type ColumnDefinition, getEntityMetadata } from './metadata';

/**
 * Base Zod type for a declared SQL column type. Unknown/untyped columns pass
 * through unvalidated (`z.unknown`).
 *
 * @param type - The declared column `type` (e.g. `'varchar'`, `'int'`).
 * @returns The base Zod schema, or `z.unknown` when no mapping applies.
 *
 * @example
 * ```ts
 * baseSchemaForType('int'); // z.number()
 * ```
 */
export function baseSchemaForType(type: string): z.ZodType {
    switch (columnTypeFamily(type)) {
        case 'integer':
            return z.number();
        case 'boolean':
            return z.boolean();
        case 'text':
            return z.string();
        default:
            // json, blob, real and unrecognized types pass through unvalidated.
            return z.unknown();
    }
}

/**
 * Builds the Zod schema for a single column: the column's declared `schema`
 * if present, else the base mapping for its `type`, else a passthrough;
 * `nullable: true` allows `null`.
 *
 * @param column - The column definition from entity metadata.
 * @returns The column's Zod schema.
 *
 * @example
 * ```ts
 * schemaForColumn();
 * ```
 */
export function schemaForColumn(column: ColumnDefinition): z.ZodType {
    let schema = column.schema ?? (column.type ? baseSchemaForType(column.type) : z.unknown());
    if (column.nullable === true) {
        schema = schema.nullable();
    }
    return schema;
}

/**
 * The typed shape of an entity-derived schema: one Zod schema per entity
 * property name. Preserving the entity's keys (instead of erasing to
 * `Record<string, z.ZodType>`) lets `.pick()`, `.partial()`, and `.extend()`
 * compose typed request contracts without casts.
 *
 * @typeParam T - The entity instance type.
 *
 * @example
 * ```ts
 * class Note { id!: number; title!: string; }
 * type Shape = EntitySchemaShape<Note>; // { id: z.ZodType<number>; title: z.ZodType<string> }
 * ```
 */
export type EntitySchemaShape<T extends object> = {
    [K in Extract<keyof T, string>]-?: z.ZodType<T[K]>;
};

/**
 * A Zod object schema derived from an entity class, with the entity's
 * property keys preserved at the type level.
 *
 * @typeParam T - The entity instance type.
 *
 * @example
 * ```ts
 * class Note { id!: number; title!: string; }
 * type Schema = EntitySchema<Note>;
 * ```
 */
export type EntitySchema<T extends object> = z.ZodObject<EntitySchemaShape<T>>;

/**
 * Derived full-entity schemas, one per entity class. Metadata is fixed at
 * decoration time and Zod schemas are immutable, so the cached instance can be
 * shared across every call and request.
 */
const entitySchemaCache = new WeakMap<Constructable, z.ZodObject<Record<string, z.ZodType>>>();

/**
 * Derived insert schemas, one per entity class (a distinct shape from the full
 * entity schema).
 */
const insertSchemaCache = new WeakMap<Constructable, z.ZodObject<Record<string, z.ZodType>>>();

/**
 * Derives a Zod object schema for an entity class from its `@column` metadata.
 *
 * The schema is cached per entity class and shared across calls: treat the
 * returned instance as immutable.
 *
 * @param entityClass - The entity constructor (must be decorated with `@entity`).
 * @returns A Zod object schema keyed by field name.
 *
 * @example
 * ```ts
 * const schema = schemaForEntity(User);
 * const parsed = schema.parse({ id: 1, name: 'Ada' });
 * ```
 */
export function schemaForEntity<T extends object>(entityClass: Constructable<T>): EntitySchema<T> {
    const cached = entitySchemaCache.get(entityClass);
    if (cached) {
        return cached as unknown as EntitySchema<T>;
    }
    const metadata = getEntityMetadata(entityClass);
    const shape: Record<string, z.ZodType> = {};
    for (const column of metadata.columns) {
        shape[column.fieldName] = schemaForColumn(column);
    }
    const schema = z.object(shape);
    entitySchemaCache.set(entityClass, schema);
    return schema as unknown as EntitySchema<T>;
}

/**
 * Derives a Zod **insert** schema for an entity: the writable shape for a new
 * row. Identical to {@link schemaForEntity} except that the primary key and
 * any `@generatedColumn()` columns are omitted — the database owns them, so a
 * client-created payload must not carry (or be required to carry) them.
 *
 * Use this for request-body validation of create endpoints:
 *
 * ```ts
 * @postMapping('/')
 * @parameters({ note: validatedBody(insertSchemaForEntity(Note)) })
 * create(note: z.infer<ReturnType<typeof insertSchemaForEntity<Note>>>) { … }
 * ```
 *
 * The schema is cached per entity class and shared across calls: treat the
 * returned instance as immutable.
 *
 * @param entityClass - The entity constructor (must be decorated with `@entity`).
 * @returns A Zod object schema over the writable columns.
 *
 * @example
 * ```ts
 * const schema = insertSchemaForEntity(User);
 * const parsed = schema.parse({ name: 'Ada' });
 * ```
 */
export function insertSchemaForEntity<T extends object>(entityClass: Constructable<T>): EntitySchema<T> {
    const cached = insertSchemaCache.get(entityClass);
    if (cached) {
        return cached as unknown as EntitySchema<T>;
    }
    const metadata = getEntityMetadata(entityClass);
    const shape: Record<string, z.ZodType> = {};
    for (const column of metadata.columns) {
        if (column.fieldName === metadata.primaryColumn || metadata.generatedColumns.includes(column.fieldName)) {
            continue;
        }
        let schema = schemaForColumn(column);
        // Insert semantics: a column the client is not obligated to supply —
        // nullable (an explicit "no value" is allowed, so absence is too) or
        // untyped (no constraint declared) — is optional in the writable
        // shape. Server-managed columns (e.g. filled by a @prePersist hook)
        // declare themselves with nullable: true.
        if (column.nullable === true || (!column.type && !column.schema)) {
            schema = schema.optional();
        }
        shape[column.fieldName] = schema;
    }
    const insertSchema = z.object(shape);
    insertSchemaCache.set(entityClass, insertSchema);
    return insertSchema as unknown as EntitySchema<T>;
}

/**
 * Validates an entity instance against its derived schema.
 *
 * @param entityClass - The entity constructor.
 * @param entity - The entity instance to validate.
 * @throws When any column fails validation, listing the
 *   offending field paths.
 *
 * @example
 * ```ts
 * validateEntity(User, user); // throws on invalid columns
 * ```
 */
export function validateEntity<T extends object>(entityClass: Constructable<T>, entity: T): void {
    const result = schemaForEntity(entityClass).safeParse(entity);
    if (result.success) {
        return;
    }
    const fields = result.error.issues.map((issue) => issue.path.join('.') || 'unknown');
    throw new FrameworkError(`Entity validation failed for fields: ${fields.join(', ')}`);
}
