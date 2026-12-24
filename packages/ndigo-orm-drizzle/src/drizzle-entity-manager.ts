/**
 * Drizzle-backed entity persistence and relation loading.
 */
import { Constructable } from '@ndigo/core';
import { Page, PageRequest, SortOrder } from '@ndigo/orm';
import { DrizzleEntityPersistence } from './_drizzle-entity-persistence';
import { DrizzleEntityQueries } from './_drizzle-entity-queries';
import { DrizzleRelationLoader } from './_drizzle-relation-loader';
import { DrizzleDataSource } from './drizzle-data-source';

/**
 * Drizzle-backed entity manager: maps `@ndigo/orm` entity metadata onto SQL
 * through the data source's Drizzle database, validating every write against
 * the entity's derived schema and running entity hooks around
 * persist/find/remove.
 *
 * @example
 * ```ts
 * import { column, entity, primaryColumn } from '@ndigo/orm';
 * import { DrizzleDataSource, DrizzleEntityManager } from '@ndigo/orm-drizzle';
 *
 * @entity('notes')
 * class Note {
 *     @primaryColumn() id!: number;
 *     @column() title!: string;
 * }
 *
 * const dataSource = new DrizzleDataSource();
 * await dataSource.init([Note]);
 * const em = new DrizzleEntityManager(dataSource);
 * await em.persist(Object.assign(new Note(), { id: 1, title: 'Release' }));
 * console.log((await em.find(Note, 1))?.title); // 'Release'
 * ```
 */
export class DrizzleEntityManager {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DrizzleEntityManager".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DrizzleEntityManager]"
     */
    get [Symbol.toStringTag](): string {
        return 'DrizzleEntityManager';
    }

    readonly #persistence: DrizzleEntityPersistence;
    readonly #queries: DrizzleEntityQueries;
    readonly #relations: DrizzleRelationLoader;

    constructor(dataSource: DrizzleDataSource) {
        this.#queries = new DrizzleEntityQueries(dataSource);
        this.#persistence = new DrizzleEntityPersistence(dataSource, this.#queries);
        this.#relations = new DrizzleRelationLoader(this.#queries);
    }

    /**
     * Persists (inserts or updates) the entity.
     *
     * @param entity - The entity to persist.
     * @returns A promise that resolves once persisted.
     */
    async persist<T extends object>(entity: T): Promise<void> {
        return this.#persistence.persist(entity);
    }

    /**
     * Finds an entity by its primary identifier.
     *
     * @param entityClass - The entity class.
     * @param id - The primary identifier.
     * @returns The entity, or `undefined` when absent.
     */
    async find<T extends object>(entityClass: Constructable<T>, id: unknown): Promise<T | undefined> {
        return this.#queries.find(entityClass, id);
    }

    /**
     * Returns all entities of a class.
     *
     * @param entityClass - The entity class.
     * @returns All entities.
     */
    async findAll<T extends object>(entityClass: Constructable<T>): Promise<T[]> {
        return this.#queries.findAll(entityClass);
    }

    /**
     * Executes a raw parameterized SQL statement and maps each row onto the entity class.
     *
     * @param entityClass - The entity class each row maps to.
     * @param sql - The SQL text (positional `?` placeholders).
     * @param params - Bind parameters, in placeholder order.
     * @returns The mapped entities.
     */
    async query<T extends object>(
        entityClass: Constructable<T>,
        sql: string,
        params: readonly unknown[] = []
    ): Promise<T[]> {
        return this.#queries.query(entityClass, sql, params);
    }

    /**
     * Retrieves one page of entities with SQL-side filtering, ordering, and
     * slicing. Sort properties must name declared entity fields and predicates
     * must target `json` columns (validated before any SQL runs); column and
     * direction fragments are allowlisted and quoted, so the request can never
     * inject SQL.
     *
     * @param entityClass - The entity class to page.
     * @param request - The page index (1-based), size, predicates, and sort orders.
     * @returns The requested page with totals over matching rows.
     */
    async findPage<T extends object>(entityClass: Constructable<T>, request: PageRequest): Promise<Page<T>> {
        return this.#queries.findPage(entityClass, request);
    }

    /**
     * Finds rows matching equality conditions, with optional ordering and
     * limit — the building block for derived-query repositories. Sort
     * properties must name declared entity fields (validated before any SQL
     * runs); unlike `findPage`, no total counts are computed.
     *
     * @param entityClass - The entity class to query.
     * @param conditions - Equality conditions as column/value pairs.
     * @param options - Optional ordering and limit.
     * @returns The matching entities.
     */
    async findAllWhere<T extends object>(
        entityClass: Constructable<T>,
        conditions: Array<{ columnName: string; value: unknown }>,
        options: { orderBy?: SortOrder[]; limit?: number } = {}
    ): Promise<T[]> {
        return this.#queries.findAllWhere(entityClass, conditions, options);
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
        return this.#relations.fetchRelation(entity, relationName);
    }

    /**
     * Eagerly loads declared relations for a batch of entities of the same
     * class, issuing one query per relation over all distinct join keys rather
     * than one query per entity. Each entity's relation field is
     * assigned the loaded value, mirroring {@link fetchRelation} semantics.
     *
     * @param entities - Entities of one class; an empty batch is a no-op.
     * @param relationNames - Declared relation field names to load.
     * @throws When a relation, its join column, or the
     *   target class is not declared, or for many-to-many relations.
     */
    async fetchRelations(entities: object[], relationNames: string[]): Promise<void> {
        return this.#relations.fetchRelations(entities, relationNames);
    }

    /**
     * Removes an entity row.
     *
     * @param entity - The entity to remove.
     * @returns A promise that resolves once removed.
     */
    async remove<T extends object>(entity: T): Promise<void> {
        return this.#persistence.remove(entity);
    }

    /**
     * Returns the number of rows of an entity type, counted in SQL (DA-7)
     * instead of materializing every row.
     *
     * @param entityClass - The entity class to count.
     */
    async count<T extends object>(entityClass: Constructable<T>): Promise<number> {
        return this.#queries.count(entityClass);
    }

    /**
     * Checks whether a row with the given primary identifier exists using an
     * SQL probe (`SELECT 1 … LIMIT 1`) rather than loading the entity.
     *
     * @param entityClass - The entity class to probe.
     * @param id - The primary identifier value.
     */
    async existsById<T extends object>(entityClass: Constructable<T>, id: unknown): Promise<boolean> {
        return this.#queries.existsById(entityClass, id);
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
        return this.#persistence.deleteById(entityClass, id);
    }
}
