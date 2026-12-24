/**
 * Entity metadata recorded by the ORM decorators.
 */
import type { z } from 'zod';
import { Constructable, FrameworkError } from '@ndigo/core';
import {
    columnsSpec,
    derivedFieldsSpec,
    entityHooksSpec,
    entitySpec,
    generatedColumnsSpec,
    indexesSpec,
    primarySpec,
    relationsSpec,
} from './_constants';

/**
 * The four relation shapes the decorators declare: `one-to-many`,
 * `many-to-one`, `many-to-many`, `one-to-one`.
 *
 * @example
 * ```ts
 * type _Alias = RelationKind;
 * ```
 */
export type RelationKind = 'one-to-many' | 'many-to-one' | 'many-to-many' | 'one-to-one';

/**
 * Metadata recorded for one `@relation` field: the relation kind, the owning
 * field, the lazily-resolved target entity, and the join columns for either
 * side of the relation.
 *
 * @example
 * ```ts
 * const value = {} as RelationDefinition;
 * ```
 */
export interface RelationDefinition {
    /** The relation shape. */
    kind: RelationKind;
    /** The field that holds the relation. */
    fieldName: string;
    /** Lazily resolves the target entity class. */
    targetEntity: () => Constructable<object>;
    /**
     * Owning side (many-to-one, one-to-one): the `@column` field on THIS
     * entity that holds the target entity's primary key.
     */
    joinColumn?: string;
    /**
     * Inverse side (one-to-many, one-to-one): the `@column` field on the
     * TARGET entity that holds this entity's primary key.
     */
    inverseJoinColumn?: string;
}

/**
 * The entity hook moments a hook can be attached to: `prePersist`,
 * `postLoad`, `preUpdate`, `postRemove`.
 *
 * @example
 * ```ts
 * type _Alias = EntityHookEvent;
 * ```
 */
export type EntityHookEvent = 'prePersist' | 'postLoad' | 'preUpdate' | 'postRemove';

/**
 * One registered entity hook: the event it fires on and the method the
 * manager invokes when that event occurs.
 *
 * @example
 * ```ts
 * const value = {} as EntityHookDefinition;
 * ```
 */
export interface EntityHookDefinition {
    /** The entity hook event. */
    event: EntityHookEvent;
    /** The method invoked for the event. */
    methodName: string;
}

/**
 * Options for defining a column in an entity.
 *
 * @example
 * ```ts
 * const value = {} as ColumnOptions;
 * ```
 */
export interface ColumnOptions {
    /** Column name override. */
    name?: string;
    /** Column type override. */
    type?: string;
    /** Whether the column allows nulls. */
    nullable?: boolean;
    /**
     * Whether the column carries a UNIQUE constraint. DDL-only: the migration
     * projector (`@ndigo/orm-drizzle`) emits it, queries and persistence are
     * unaffected. Changing it after the column exists needs a table rebuild
     * (reported as unsupported by the generator).
     */
    unique?: boolean;
    /**
     * Optional Zod schema validating this column's value. When set, the
     * entity's derived schema (see `schemaForEntity`) validates the field
     * with this type instead of an untyped passthrough.
     */
    schema?: z.ZodType;
}

/**
 * Defines a column's properties within an entity.
 *
 * @example
 * ```ts
 * const value = {} as ColumnDefinition;
 * ```
 */
export interface ColumnDefinition {
    /** The entity field name. */
    fieldName: string;
    /** The database column name. */
    columnName: string;
    /** The column type. */
    type?: string;
    /** Whether nulls are allowed. */
    nullable?: boolean;
    /** Whether the column carries a UNIQUE constraint (DDL-only, see `ColumnOptions.unique`). */
    unique?: boolean;
    /** Optional Zod schema for the column. */
    schema?: z.ZodType;
}

/**
 * One index recorded by the `@index` field decorator, as authored: the field
 * it decorates and the optional explicit index name (the projector defaults
 * it to `<table>_<column>_idx` at metadata resolution).
 *
 * @example
 * ```ts
 * const value = {} as IndexDefinition;
 * ```
 */
export interface IndexDefinition {
    /** The entity field the decorator marks. */
    fieldName: string;
    /** The explicit index name override. */
    name?: string;
}

/**
 * One index as `EntityMetadata` resolves it: the validated index name and the
 * column it covers (single-column indexes in the current predicate;
 * `columns` stays a single entry so a composite growth needs no shape change).
 *
 * @example
 * ```ts
 * const value = {} as EntityIndexDefinition;
 * ```
 */
export interface EntityIndexDefinition {
    /** The validated index name (explicit or the `<table>_<column>_idx` default). */
    name: string;
    /** The covered column name. */
    columnName: string;
}

/**
 * Represents the metadata for an entity: name, columns, primary key,
 * generated columns, relations, hooks, and resolved indexes.
 *
 * @example
 * ```ts
 * const value = {} as EntityMetadata;
 * ```
 */
export interface EntityMetadata {
    /** The entity name. */
    entityName: string;
    /** Column definitions. */
    columns: ColumnDefinition[];
    /** The primary-key field name. */
    primaryColumn: string;
    /** Generated column names. */
    generatedColumns: string[];
    /** Relation definitions. */
    relations: RelationDefinition[];
    /** Entity hooks. */
    entityHooks: EntityHookDefinition[];
    /** Resolved `@index` definitions, in declaration order. */
    indexes: EntityIndexDefinition[];
    /**
     * Derived (`@derived()` getter) field names: serialized into JSON but
     * never persisted as columns.
     */
    derivedFields: string[];
}

/**
 * Checks if a given class is an entity.
 * @param target - The class constructor to check.
 * @returns `true` if the class is an entity, `false` otherwise.
 *
 * @example
 * ```ts
 * if (isEntity(User)) {}
 * ```
 */
export function isEntity(target: Constructable): boolean {
    return entitySpec.has(target);
}

/**
 * The shape a SQL identifier (entity table name or column name) may take:
 * letters, digits, and underscores, starting with a letter or underscore.
 *
 * Identifiers are interpolated into quoted SQL by the persistence backends
 * (`"name"`), so a name carrying a quote, semicolon, or NUL must never reach
 * SQL generation — a malformed `@entity('users"; …')` is a developer error
 * that must fail loud at metadata resolution, not produce corrupt SQL later.
 */
const sqlIdentifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Validates one SQL identifier resolved from entity metadata.
 *
 * @param name - The identifier as authored in the decorator.
 * @param label - What the identifier is (entity/table, column, …) for the error.
 * @param owner - The entity or field the identifier came from, for the error.
 * @throws When the identifier is empty or carries characters outside the
 *   SQL-identifier alphabet.
 *
 * @example
 * ```ts
 * assertSqlIdentifier('petclinic_vets', 'entity table', 'Vets');
 * ```
 */
function assertSqlIdentifier(name: string, label: string, owner: string): void {
    if (sqlIdentifierPattern.test(name)) {
        return;
    }
    throw new FrameworkError(
        `Entity '${owner}': ${label} "${name}" is not a valid SQL identifier ` +
            '(letters, digits, and underscores starting with a letter or underscore) — ' +
            'identifiers are interpolated into quoted SQL and must never carry quotes or other syntax'
    );
}

/**
 * Derived metadata per entity class. A class's metadata is fixed once its
 * decorators have run, so the object is built once and shared; callers must
 * treat the returned value (including its arrays) as immutable. A subclass is
 * keyed separately, so it never inherits the parent's cached entry.
 */
const entityMetadataCache = new WeakMap<Constructable, EntityMetadata>();

/**
 * Retrieves the entity metadata for a given class.
 *
 * The result is derived once per class and cached; treat it as immutable.
 *
 * @param target - The class constructor for which to retrieve metadata.
 * @returns The entity metadata.
 *
 * @example
 * ```ts
 * const meta = getEntityMetadata(User);
 * console.log(meta.columns.map((c) => c.fieldName));
 * ```
 */
export function getEntityMetadata(target: Constructable): EntityMetadata {
    const cached = entityMetadataCache.get(target);
    if (cached !== undefined) {
        return cached;
    }

    const entityName = entitySpec.of(target)?.name ?? target.name;
    assertSqlIdentifier(entityName, 'entity table name', target.name);

    const columns = columnsSpec.of(target) ?? [];
    const primaryColumn = primarySpec.of(target) ?? '';
    for (const column of columns) {
        assertSqlIdentifier(column.columnName, `column name for field '${column.fieldName}'`, target.name);
    }
    if (primaryColumn !== '') {
        assertSqlIdentifier(primaryColumn, 'primary-key column name', target.name);
    }
    const derivedFields = derivedFieldsSpec.of(target) ?? [];
    for (const fieldName of derivedFields) {
        if (columns.some((column) => column.fieldName === fieldName)) {
            throw new FrameworkError(
                `Entity '${target.name}': derived field '${fieldName}' collides with a declared column — a @derived() getter is not persisted`
            );
        }
    }

    const entityMetadata: EntityMetadata = {
        entityName,
        columns,
        primaryColumn,
        generatedColumns: generatedColumnsSpec.of(target) ?? [],
        relations: relationsSpec.of(target) ?? [],
        entityHooks: entityHooksSpec.of(target) ?? [],
        indexes: resolveIndexes(target, entityName, columns),
        derivedFields,
    };
    entityMetadataCache.set(target, entityMetadata);
    return entityMetadata;
}

/**
 * Resolves the entity's `@index` fields into validated
 * {@link EntityIndexDefinition}s. The name is the explicit override or the
 * `<table>_<column>_idx` default; index names are schema-global in SQLite, so
 * they get the same identifier validation as table and column names. Indexing
 * a field with no `@column` is a developer error that fails loud here rather
 * than emitting DDL that references nothing.
 *
 * @param target - The entity class (for the error owner).
 * @param entityName - The resolved table name.
 * @param columns - The entity's declared columns.
 * @returns The resolved index definitions, in declaration order.
 */
function resolveIndexes(
    target: Constructable,
    entityName: string,
    columns: ColumnDefinition[]
): EntityIndexDefinition[] {
    const raw = indexesSpec.of(target) ?? [];
    const resolved: EntityIndexDefinition[] = [];
    for (const index of raw) {
        const column = columns.find((candidate) => candidate.fieldName === index.fieldName);
        if (column === undefined) {
            throw new FrameworkError(
                `Entity '${target.name}': @index field '${index.fieldName}' is not a declared @column — ` +
                    'index the column itself (place @index on the @column field)'
            );
        }
        const name = index.name ?? `${entityName}_${column.columnName}_idx`;
        assertSqlIdentifier(name, `index name for column '${column.columnName}'`, target.name);
        resolved.push({ name, columnName: column.columnName });
    }
    return resolved;
}
