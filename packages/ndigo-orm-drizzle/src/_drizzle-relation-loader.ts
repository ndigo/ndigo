/**
 * Relation loading for the Drizzle entity manager: single-entity relation
 * fetch and batched eager loading over chunked `IN (…)` queries per relation.
 */
import { Constructable, FrameworkError } from '@ndigo/core';
import { getEntityMetadata, isEntity } from '@ndigo/orm';
import type { EntityMetadata } from '@ndigo/orm';
import { mapRowToEntity } from './_drizzle-entity-mapper';
import { DrizzleEntityQueries } from './_drizzle-entity-queries';

/**
 * Loads declared entity relations through the shared query layer.
 *
 * The public manager owns one loader; batching keys and mapping reuse the
 * same query layer so a relation load sees the same client and column
 * decoding as a direct read.
 */
export class DrizzleRelationLoader {
    readonly #queries: DrizzleEntityQueries;

    /**
     * Creates the relation loader.
     *
     * @param queries - Reads used to resolve owning-side keys and
     *   inverse-side rows.
     */
    constructor(queries: DrizzleEntityQueries) {
        this.#queries = queries;
    }

    /**
     * Loads one declared relation of an entity: the related entity for the
     * owning side (many-to-one, one-to-one) or the related entities for the
     * inverse side (one-to-many, one-to-one). Does not mutate the entity.
     *
     * @throws When the relation, its join column, or the
     *   target class is not declared, or for many-to-many relations
     *   (join-table semantics not implemented).
     *
     * @param entity - The entity whose relation is loaded.
     * @param relationName - The declared relation field name.
     * @returns The loaded relation value.
     */
    async fetchRelation(entity: object, relationName: string): Promise<unknown> {
        const entityClass = entity.constructor as Constructable<object>;
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const relation = meta.relations.find((candidate) => candidate.fieldName === relationName);

        if (!relation) {
            throw new FrameworkError(`Entity '${meta.entityName}' declares no relation '${relationName}'.`);
        }
        if (relation.kind === 'many-to-many') {
            throw new FrameworkError(
                `Relation '${relationName}' is many-to-many; join-table fetch is not implemented.`
            );
        }

        const targetClass = relation.targetEntity();
        if (!isEntity(targetClass)) {
            throw new FrameworkError(
                `Relation '${relationName}' target '${targetClass.name}' is not decorated with @entity.`
            );
        }
        const targetMeta = getEntityMetadata(targetClass);
        const record = entity as Record<string, unknown>;

        if (relation.joinColumn !== undefined) {
            const fkField = relation.joinColumn;
            assertDeclaredColumn(meta, fkField, relationName);
            const fk = record[fkField];
            return fk === undefined || fk === null ? undefined : this.#queries.find(targetClass, fk);
        }

        if (relation.inverseJoinColumn !== undefined) {
            const fkField = relation.inverseJoinColumn;
            assertDeclaredColumn(targetMeta, fkField, relationName);
            const pk = record[meta.primaryColumn];
            if (pk === undefined || pk === null) {
                return [];
            }

            const targetColumnNameByField = new Map(
                targetMeta.columns.map((column) => [column.fieldName, column.columnName])
            );
            return this.#queries.findAllWhere(targetClass, [
                { columnName: targetColumnNameByField.get(fkField) as string, value: pk },
            ]);
        }

        throw new FrameworkError(`Relation '${relationName}' declares neither joinColumn nor inverseJoinColumn.`);
    }

    /**
     * Eagerly loads declared relations for a batch of entities of the same
     * class, issuing chunked queries per relation over all distinct join keys
     * rather than one query per entity. Each entity's relation field is
     * assigned the loaded value, mirroring {@link fetchRelation} semantics.
     *
     * @param entities - Entities of one class; an empty batch is a no-op.
     * @param relationNames - Declared relation field names to load.
     * @throws When a relation, its join column, or the
     *   target class is not declared, or for many-to-many relations.
     */
    async fetchRelations(entities: object[], relationNames: string[]): Promise<void> {
        if (entities.length === 0 || relationNames.length === 0) return;

        const entityClass = entities[0].constructor as Constructable<object>;
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        for (const relationName of relationNames) {
            // oxlint-disable-next-line no-await-in-loop -- one batched query per relation, in caller order, so counts stay deterministic.
            await this.#fetchRelationBatch(entities, meta, relationName);
        }
    }

    async #fetchRelationBatch(entities: object[], meta: EntityMetadata, relationName: string): Promise<void> {
        const relation = meta.relations.find((candidate) => candidate.fieldName === relationName);

        if (!relation) {
            throw new FrameworkError(`Entity '${meta.entityName}' declares no relation '${relationName}'.`);
        }
        if (relation.kind === 'many-to-many') {
            throw new FrameworkError(
                `Relation '${relationName}' is many-to-many; join-table fetch is not implemented.`
            );
        }

        const targetClass = relation.targetEntity();
        if (!isEntity(targetClass)) {
            throw new FrameworkError(
                `Relation '${relationName}' target '${targetClass.name}' is not decorated with @entity.`
            );
        }
        const targetMeta = getEntityMetadata(targetClass);
        const records = entities as Array<Record<string, unknown>>;

        if (relation.joinColumn !== undefined) {
            const fkField = relation.joinColumn;
            assertDeclaredColumn(meta, fkField, relationName);
            const targetPkColumn = targetMeta.columns.find((column) => column.fieldName === targetMeta.primaryColumn);
            const keys = distinctKeys(records, fkField);
            if (keys.size === 0 || targetPkColumn === undefined) {
                for (const record of records) record[relationName] = undefined;
                return;
            }

            const rows = await this.#queries.selectByColumnIn(targetMeta.entityName, targetPkColumn.columnName, [
                ...keys.values(),
            ]);
            const byId = new Map<string, object>();
            for (const row of rows) {
                byId.set(relationKey(row[targetPkColumn.columnName]), mapRowToEntity(targetClass, row));
            }

            for (const record of records) {
                const fk = record[fkField];
                record[relationName] = fk === undefined || fk === null ? undefined : byId.get(relationKey(fk));
            }
            return;
        }

        if (relation.inverseJoinColumn !== undefined) {
            const fkField = relation.inverseJoinColumn;
            assertDeclaredColumn(targetMeta, fkField, relationName);
            const fkColumn = targetMeta.columns.find((column) => column.fieldName === fkField);
            const keys = distinctKeys(records, meta.primaryColumn);
            for (const record of records) record[relationName] = [];
            if (keys.size === 0 || fkColumn === undefined) return;

            const rows = await this.#queries.selectByColumnIn(targetMeta.entityName, fkColumn.columnName, [
                ...keys.values(),
            ]);
            const grouped = new Map<string, object[]>();
            for (const row of rows) {
                const key = relationKey(row[fkColumn.columnName]);
                const mapped = mapRowToEntity(targetClass, row);
                const bucket = grouped.get(key);
                if (bucket === undefined) {
                    grouped.set(key, [mapped]);
                } else {
                    bucket.push(mapped);
                }
            }

            for (const record of records) {
                const pk = record[meta.primaryColumn];
                record[relationName] = pk === undefined || pk === null ? [] : (grouped.get(relationKey(pk)) ?? []);
            }
            return;
        }

        throw new FrameworkError(`Relation '${relationName}' declares neither joinColumn nor inverseJoinColumn.`);
    }
}

/**
 * Asserts that a relation's join field is a declared `@column` of the given
 * entity, keeping an undeclared identifier out of the SQL path.
 */
function assertDeclaredColumn(meta: EntityMetadata, fieldName: string, relationName: string): void {
    const declared = meta.columns.some((column) => column.fieldName === fieldName);
    if (!declared) {
        throw new FrameworkError(
            `Relation '${relationName}' join column '${fieldName}' is not a declared @column of '${meta.entityName}'.`
        );
    }
}

/**
 * Canonical key for matching relation join values in JS the way SQLite
 * compares them with numeric affinity: `1`, `1.0` and `'1'` collapse to `'1'`
 * (a numeric FK stored in a TEXT-affinity column reads back as `'1.0'`),
 * while non-numeric strings (`'note-1'`) stay themselves.
 */
function relationKey(value: unknown): string {
    if (typeof value === 'string') {
        const numeric = Number(value);
        return value.trim() !== '' && !Number.isNaN(numeric) ? String(numeric) : value;
    }
    if (typeof value === 'boolean') return value ? '1' : '0';
    return String(value);
}

/**
 * Collects the distinct, non-null values of `field` across `records`, keyed by
 * {@link relationKey}. Used to batch relation lookups into one `IN (…)` query
 * while still matching SQLite's affinity rules in JS.
 */
function distinctKeys(records: Array<Record<string, unknown>>, field: string): Map<string, unknown> {
    const keys = new Map<string, unknown>();
    for (const record of records) {
        const value = record[field];
        if (value === undefined || value === null) continue;
        const key = relationKey(value);
        if (!keys.has(key)) {
            keys.set(key, value);
        }
    }
    return keys;
}
