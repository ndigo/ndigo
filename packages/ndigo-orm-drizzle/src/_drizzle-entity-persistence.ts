/**
 * Write operations for the Drizzle entity manager: insert or update, remove,
 * and delete-by-id — each validating against the entity's derived schema,
 * running entity hooks, and mapping `@ndigo/orm` entity metadata onto SQL
 * executed by the data source's client.
 */
import type { Client, InValue } from '@libsql/client';
import { Constructable, FrameworkError } from '@ndigo/core';
import { getEntityMetadata, isEntity, runEntityHooks, validateEntity } from '@ndigo/orm';
import { encodeColumnValue } from './_drizzle-column-codec';
import { DrizzleEntityQueries } from './_drizzle-entity-queries';
import { DrizzleDataSource } from './drizzle-data-source';

/**
 * Executes the entity manager's write operations against one data source
 * connection.
 *
 * The public manager owns one write layer and delegates persist/remove/delete
 * here; the existence probe before an update goes through the shared query
 * layer so hooks see the same row state as a direct read.
 */
export class DrizzleEntityPersistence {
    readonly #client: Client;
    readonly #queries: DrizzleEntityQueries;

    /**
     * Creates the write layer.
     *
     * @param dataSource - The data source whose client executes the SQL.
     * @param queries - Read layer used for the pre-update existence probe.
     */
    constructor(dataSource: DrizzleDataSource, queries: DrizzleEntityQueries) {
        this.#client = dataSource.client;
        this.#queries = queries;
    }

    /**
     * Persists (inserts or updates) the entity.
     *
     * @param entity - The entity to persist.
     * @returns A promise that resolves once persisted.
     */
    async persist<T extends object>(entity: T): Promise<void> {
        const entityClass = entity.constructor as Constructable<T>;
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const record = entity as Record<string, unknown>;
        const tableName = meta.entityName;
        const pkColumn = meta.columns.find((c) => c.fieldName === meta.primaryColumn);
        const pkValue = pkColumn ? record[pkColumn.fieldName] : undefined;
        const hasEntityHooks = meta.entityHooks.length > 0;
        const exists =
            hasEntityHooks && pkColumn !== undefined && pkValue !== undefined && pkValue !== null
                ? await this.#queries.existsById(entityClass, pkValue)
                : false;

        // Lifecycle hooks run first (e.g. @prePersist fills createdAt), then
        // validation — matching the in-memory manager's order.
        runEntityHooks(entity, exists ? 'preUpdate' : 'prePersist');

        // Validate against the Zod schema derived from @column metadata.
        validateEntity(entityClass, entity);

        const colNames: string[] = [];
        const values: unknown[] = [];

        for (const col of meta.columns) {
            const value = record[col.fieldName];
            if (value === undefined && meta.generatedColumns.includes(col.fieldName)) {
                continue;
            }
            colNames.push(`"${col.columnName}"`);
            values.push(encodeColumnValue(col.type, value));
        }

        if (colNames.length === 0) return;

        const placeholders = colNames.map(() => '?').join(', ');
        let insertSql = `INSERT INTO "${tableName}" (${colNames.join(', ')}) VALUES (${placeholders})`;

        // A defined primary key makes the INSERT an upsert: the excluded row's
        // values overwrite the conflicting row. Conflicts on other
        // unique columns still raise their own error, which is no longer
        // masked by a fallback UPDATE.
        if (pkColumn !== undefined && pkValue !== undefined && pkValue !== null) {
            const setClauses = colNames.map((name) => `${name} = excluded.${name}`).join(', ');
            insertSql += ` ON CONFLICT("${pkColumn.columnName}") DO UPDATE SET ${setClauses}`;
        }

        const result = await this.#client.execute(insertSql, values as InValue[]);

        // Read back generated primary key for AUTOINCREMENT columns
        if (meta.generatedColumns.includes(meta.primaryColumn)) {
            const assigned = record[meta.primaryColumn];
            if (assigned === undefined && result.lastInsertRowid !== undefined && result.lastInsertRowid !== null) {
                record[meta.primaryColumn] = Number(result.lastInsertRowid);
            }
        }
    }

    /**
     * Removes an entity row.
     *
     * @param entity - The entity to remove.
     * @returns A promise that resolves once removed.
     */
    async remove<T extends object>(entity: T): Promise<void> {
        const entityClass = entity.constructor as Constructable<T>;
        if (!isEntity(entityClass)) return;

        const meta = getEntityMetadata(entityClass);
        const pkColumn = meta.columns.find((c) => c.fieldName === meta.primaryColumn);
        if (!pkColumn) return;

        const pkValue = (entity as Record<string, unknown>)[meta.primaryColumn];
        if (pkValue === undefined || pkValue === null) return;

        const sql = `DELETE FROM "${meta.entityName}" WHERE "${pkColumn.columnName}" = ?`;
        await this.#client.execute(sql, [pkValue] as InValue[]);

        // Match the in-memory manager: @postRemove fires after the delete.
        runEntityHooks(entity, 'postRemove');
    }

    /**
     * Deletes a row by primary identifier in a single `DELETE` statement,
     * reporting whether a row matched.
     *
     * @param entityClass - The entity class to delete from.
     * @param id - The primary identifier value.
     * @returns `true` when a row was deleted, `false` otherwise.
     */
    async deleteById<T extends object>(entityClass: Constructable<T>, id: unknown): Promise<boolean> {
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const pkColumn = meta.columns.find((c) => c.fieldName === meta.primaryColumn);
        if (!pkColumn) return false;

        const result = await this.#client.execute(
            `DELETE FROM "${meta.entityName}" WHERE "${pkColumn.columnName}" = ?`,
            [id] as InValue[]
        );
        return Number(result.rowsAffected) > 0;
    }
}
