/**
 * Repository for the Drizzle-backed persistence layer.
 */
import { Constructable } from '@ndigo/core';
import type { AsyncRepository, PageRequest, Page, RelationFetchOptions } from '@ndigo/orm';
import { DrizzleEntityManager } from './drizzle-entity-manager';

/**
 * Async repository over a {@link DrizzleEntityManager} for one entity type.
 *
 * @typeParam T - The entity type.
 * @typeParam ID - The entity's primary identifier type.
 *
 * @example
 * ```ts
 * import { column, entity, primaryColumn } from '@ndigo/orm';
 * import { DrizzleDataSource, DrizzleEntityManager, DrizzleRepository } from '@ndigo/orm-drizzle';
 *
 * @entity('notes')
 * class Note {
 *     @primaryColumn() id!: number;
 *     @column() title!: string;
 * }
 *
 * const dataSource = new DrizzleDataSource();
 * await dataSource.init([Note]);
 * const repository = new DrizzleRepository(Note, new DrizzleEntityManager(dataSource));
 * await repository.save(Object.assign(new Note(), { id: 1, title: 'Release' }));
 * console.log((await repository.findById(1))?.title); // 'Release'
 * ```
 */
export class DrizzleRepository<T extends object, ID> implements AsyncRepository<T, ID> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DrizzleRepository".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DrizzleRepository]"
     */
    get [Symbol.toStringTag](): string {
        return 'DrizzleRepository';
    }

    readonly #entityClass: Constructable<T>;
    readonly #entityManager: DrizzleEntityManager;

    /**
     * Creates a repository for an entity class.
     *
     * @param entityClass - The entity class this repository manages.
     * @param entityManager - The Drizzle entity manager used for data access.
     */
    constructor(entityClass: Constructable<T>, entityManager: DrizzleEntityManager) {
        this.#entityClass = entityClass;
        this.#entityManager = entityManager;
    }

    /**
     * The entity class this repository manages.
     *
     * @returns The entity constructor.
     */
    protected getEntityClass(): Constructable<T> {
        return this.#entityClass;
    }

    /**
     * The entity manager used for data access (subclass extension point).
     *
     * @returns The Drizzle entity manager.
     */
    protected getEntityManager(): DrizzleEntityManager {
        return this.#entityManager;
    }

    /**
     * Persists (inserts or updates) the entity.
     *
     * @param entity - The entity to save.
     * @returns The saved entity.
     */
    async save(entity: T): Promise<T> {
        await this.#entityManager.persist(entity);
        return entity;
    }

    /**
     * Retrieves an entity by its primary identifier.
     *
     * @param id - The entity's primary identifier.
     * @param options - Optional relation loading (eager fetch).
     * @returns The entity, or `undefined` when not found.
     */
    async findById(id: ID, options: RelationFetchOptions = {}): Promise<T | undefined> {
        const entity = await this.#entityManager.find(this.#entityClass, id);
        if (entity === undefined) return undefined;
        await this.#entityManager.fetchRelations([entity], options.relations ?? []);
        return entity;
    }

    /**
     * Retrieves all entities of the managed type.
     *
     * @param options - Optional relation loading (eager fetch).
     * @returns All entities.
     */
    async findAll(options: RelationFetchOptions = {}): Promise<T[]> {
        const all = await this.#entityManager.findAll(this.#entityClass);
        // One batched query per relation for the whole result set
        // instead of one query per entity.
        await this.#entityManager.fetchRelations(all, options.relations ?? []);
        return all;
    }

    /**
     * Loads a declared relation of an entity lazily and assigns it onto the
     * entity's field.
     *
     * @param entity - The entity whose relation is loaded.
     * @param relationName - The declared relation field name.
     * @returns The loaded relation value (entity, array, or undefined/[] when
     *   nothing relates).
     */
    async loadRelation(entity: T, relationName: string): Promise<unknown> {
        const value = await this.#entityManager.fetchRelation(entity, relationName);
        (entity as Record<string, unknown>)[relationName] = value;
        return value;
    }

    /**
     * Executes a raw parameterized SQL statement and maps each row onto the entity type.
     *
     * The escape hatch for queries the predicate model cannot express (custom joins, aggregates):
     * no totals, ordering, or limit wrapping is applied, and parameters bind positionally.
     * Use {@link findPage} for paged reads with `totalElements`/`totalPages`.
     *
     * @param sql - The SQL text (positional `?` placeholders).
     * @param params - Bind parameters, in placeholder order.
     * @returns The mapped entities.
     */
    query(sql: string, params: readonly unknown[] = []): Promise<T[]> {
        return this.#entityManager.query(this.#entityClass, sql, params);
    }

    /**
     * Retrieves one page of entities; filtering, ordering, slicing, and totals
     * happen in SQL. `where` predicates target declared columns (JSON operators
     * on `json` columns, scalar operators on any other column) and apply before
     * pagination, so matches beyond the first page are returned.
     *
     * @param request - The page index (1-based), size, optional predicates, and optional sort orders.
     * @returns The requested page with totals over matching rows.
     */
    findPage(request: PageRequest): Promise<Page<T>> {
        return this.#entityManager.findPage(this.#entityClass, request);
    }

    /**
     * Deletes an entity by its primary identifier.
     *
     * @param id - The entity's primary identifier.
     * @returns `true` when the entity was found and deleted, `false` otherwise.
     */
    async deleteById(id: ID): Promise<boolean> {
        return this.#entityManager.deleteById(this.#entityClass, id);
    }

    /**
     * Returns the number of entities of the managed type.
     *
     * @returns The entity count.
     */
    async count(): Promise<number> {
        return this.#entityManager.count(this.#entityClass);
    }

    /**
     * Checks whether an entity with the given primary identifier exists.
     *
     * @param id - The entity's primary identifier.
     * @returns Whether the entity exists.
     */
    async existsById(id: ID): Promise<boolean> {
        return this.#entityManager.existsById(this.#entityClass, id);
    }
}
