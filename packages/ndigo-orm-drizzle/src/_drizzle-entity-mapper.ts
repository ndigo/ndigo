/**
 * SQL row → entity mapping for the Drizzle entity manager.
 */
import { Constructable } from '@ndigo/core';
import { getEntityMetadata, runEntityHooks } from '@ndigo/orm';
import { decodeColumnValue } from './_drizzle-column-codec';

/**
 * Maps one SQL row to a fresh entity instance, decoding each cell per its
 * declared column type (DA-2) so a load→modify→save cycle sees booleans
 * and json values in the shape the entity's Zod schema validates.
 *
 * Every loaded row is a load: `@postLoad` fires here, matching the in-memory
 * manager's find/findAll/fetchRelation behavior.
 *
 * @param entityClass - The entity class to instantiate.
 * @param row - The raw SQL row, keyed by column name.
 * @returns The freshly constructed entity.
 */
export function mapRowToEntity<T extends object>(entityClass: Constructable<T>, row: Record<string, unknown>): T {
    const meta = getEntityMetadata(entityClass);
    const entity = new entityClass() as Record<string, unknown>;

    for (const col of meta.columns) {
        entity[col.fieldName] = decodeColumnValue(col.type, row[col.columnName]);
    }

    runEntityHooks(entity, 'postLoad');

    return entity as T;
}
