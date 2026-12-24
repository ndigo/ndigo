/**
 * Synchronous and asynchronous repository contracts.
 */
import { Constructable } from '@ndigo/core';
import { EntityManager } from './entity-manager';
import { getEntityMetadata } from './metadata';
import { runEntityHooks } from './entity-hooks';
import { parseDerivedQuery } from './derived-query-repository';
import { Page, PageRequest, pageFromAll, sortComparator } from './page';
import { isNullish, matchesScalar, validateQueryPredicates } from './query-predicate';
import type { JSONScalar } from './json-scalar';

/**
 * Options controlling relation loading for find operations.
 * Names must match declared relation fields.
 *
 * @example
 * ```ts
 * const value = {} as RelationFetchOptions;
 * ```
 */
export interface RelationFetchOptions {
    /** Relations to load eagerly and assign onto each returned entity. */
    relations?: string[];
}

/**
 * Defines the basic contract for a repository, providing common data access operations for entities.
 * @typeParam T - The type of the entity.
 * @typeParam ID - The type of the entity's primary identifier.
 *
 * @example
 * ```ts
 * const repo: Repository<User, number> = new InMemoryRepository(User, entityManager);
 * const user = repo.findById(1);
 * ```
 */
export interface Repository<T extends object, ID> {
    /**
     * Saves a given entity. If the entity already exists, it will be updated; otherwise, it will be created.
     * @param entity - The entity to save.
     * @returns The saved entity.
     */
    save(entity: T): T;
    /**
     * Retrieves an entity by its ID.
     * @param id - The ID of the entity to retrieve.
     * @param options - Optional relation loading (eager fetch).
     * @returns The entity with the given ID or `undefined` if not found.
     */
    findById(id: ID, options?: RelationFetchOptions): T | undefined;
    /**
     * Retrieves all entities.
     * @param options - Optional relation loading (eager fetch).
     * @returns An array containing all entities.
     */
    findAll(options?: RelationFetchOptions): T[];
    /**
     * Loads a declared relation of an entity lazily and assigns it onto the
     * entity's field.
     * @param entity - The entity whose relation is loaded.
     * @param relationName - The declared relation field name.
     * @returns The loaded relation value (entity, array, or undefined/[] when
     *   nothing relates).
     */
    loadRelation(entity: T, relationName: string): unknown;
    /**
     * Retrieves one page of entities, filtered, sorted, and sliced per the
     * request. Sort and predicate properties must name declared entity fields
     * (predicates target declared columns; JSON operators need `json` columns,
     * scalar operators non-`json` ones); anything else fails loud.
     * @param request - The page index (1-based), size, optional predicates, and sort orders.
     * @returns The requested page with totals over matching rows. Pages beyond the last are empty.
     */
    findPage(request: PageRequest): Page<T>;
    /**
     * Deletes an entity by its ID.
     * @param id - The ID of the entity to delete.
     * @returns `true` if the entity was found and deleted, `false` otherwise.
     */
    deleteById(id: ID): boolean;
    /**
     * Returns the number of entities available.
     * @returns The total number of entities.
     */
    count(): number;
    /**
     * Checks if an entity with the given ID exists.
     * @param id - The ID of the entity to check.
     * @returns `true` if an entity with the given ID exists, `false` otherwise.
     */
    existsById(id: ID): boolean;
}

/**
 * Promise-based counterpart to {@link Repository} for backend-neutral async consumers.
 * Missing entities resolve to `undefined`; operation failures reject the promise.
 *
 * @example
 * ```ts
 * const repo: AsyncRepository<User, number> = new InMemoryRepository(User, entityManager);
 * const user = await repo.findById(1);
 * ```
 */
export interface AsyncRepository<T extends object, ID> {
    /** Persists an entity. @param entity - The entity to save. */
    save(entity: T): Promise<T>;
    /** Finds an entity by id. @param id - The entity id. @param options - Optional relation loading. */
    findById(id: ID, options?: RelationFetchOptions): Promise<T | undefined>;
    /** Returns all entities. @param options - Optional relation loading. */
    findAll(options?: RelationFetchOptions): Promise<T[]>;
    /** Loads one relation onto an entity. @param entity - The entity. @param relationName - The relation field. */
    loadRelation(entity: T, relationName: string): Promise<unknown>;
    /** Returns one page of filtered results. @param request - The page request with optional predicates. */
    findPage(request: PageRequest): Promise<Page<T>>;
    /** Deletes an entity by id. @param id - The entity id. */
    deleteById(id: ID): Promise<boolean>;
    /** Counts all entities. @returns The entity count. */
    count(): Promise<number>;
    /** Whether an entity exists. @param id - The entity id. */
    existsById(id: ID): Promise<boolean>;
}

/**
 * Adapts a synchronous repository to {@link AsyncRepository} without changing its
 * behavior. Calls retain the repository receiver, and synchronous exceptions
 * become promise rejections. Async repositories cannot be adapted back to sync.
 *
 * @param repository - The synchronous repository to adapt.
 * @returns Its promise-based counterpart.
 *
 * @example
 * ```ts
 * toAsyncRepository();
 * ```
 */
export function toAsyncRepository<T extends object, ID>(repository: Repository<T, ID>): AsyncRepository<T, ID> {
    return {
        async save(entity) {
            return repository.save(entity);
        },
        async findById(id, options) {
            return repository.findById(id, options);
        },
        async findAll(options) {
            return repository.findAll(options);
        },
        async loadRelation(entity, relationName) {
            return repository.loadRelation(entity, relationName);
        },
        async findPage(request) {
            return repository.findPage(request);
        },
        async deleteById(id) {
            return repository.deleteById(id);
        },
        async count() {
            return repository.count();
        },
        async existsById(id) {
            return repository.existsById(id);
        },
    };
}

/**
 * An abstract base class for implementing the `Repository` interface.
 * Provides common functionality for interacting with an `EntityManager`.
 * @typeParam T - The type of the entity.
 * @typeParam ID - The type of the entity's primary identifier.
 *
 * @example
 * ```ts
 * import { AbstractRepository, InMemoryDataSource, InMemoryEntityManager, entity, primaryColumn } from '@ndigo/orm';
 *
 * @entity('users')
 * class User {
 *     @primaryColumn() id!: number;
 * }
 * class UserRepository extends AbstractRepository<User, number> {
 *     constructor(entityManager: InMemoryEntityManager) {
 *         super(User, entityManager);
 *     }
 * }
 *
 * const repository = new UserRepository(new InMemoryEntityManager(new InMemoryDataSource()));
 * repository.save(Object.assign(new User(), { id: 1 }));
 * console.log(repository.existsById(1)); // true
 * ```
 */
export abstract class AbstractRepository<T extends object, ID> implements Repository<T, ID> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractRepository".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractRepository]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractRepository';
    }

    readonly #entityClass: Constructable<T>;
    readonly #entityManager: EntityManager;

    /**
     * Creates an instance of `AbstractRepository`.
     * @param entityClass - The constructor of the entity class this repository manages.
     * @param entityManager - The `EntityManager` to use for data operations.
     */
    constructor(entityClass: Constructable<T>, entityManager: EntityManager) {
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
     * Saves a given entity by persisting it through the `EntityManager`.
     * @param entity - The entity to save.
     * @returns The saved entity.
     */
    save(entity: T): T {
        this.#entityManager.persist(entity);
        return entity;
    }

    /**
     * Retrieves an entity by its ID using the `EntityManager`.
     * @param id - The ID of the entity to retrieve.
     * @param options - Optional relation loading (eager fetch).
     * @returns The entity with the given ID or `undefined` if not found.
     */
    findById(id: ID, options: RelationFetchOptions = {}): T | undefined {
        const entity = this.#entityManager.find(this.#entityClass, id);
        if (entity === undefined) {
            return undefined;
        }
        const loaded = this.#fetchRelationsBatched([entity], options);
        return loaded[0];
    }

    /**
     * Retrieves all entities of the managed type using the `EntityManager`.
     * @param options - Optional relation loading (eager fetch).
     * @returns All entities of the managed type.
     */
    findAll(options: RelationFetchOptions = {}): T[] {
        const entities = this.#entityManager.findAll(this.#entityClass);
        return this.#fetchRelationsBatched(entities, options);
    }

    /**
     * Loads one relation onto an entity.
     *
     * @param entity - The entity to update.
     * @param relationName - The relation field to load.
     * @returns The loaded relation value.
     */
    loadRelation(entity: T, relationName: string): unknown {
        const value = this.#entityManager.fetchRelation(entity, relationName);
        (entity as Record<string, unknown>)[relationName] = value;
        return value;
    }

    /**
     * Loads the requested relations onto a batch of entities.
     *
     * Inverse (one-to-many) relations are batched: one grouped pass over the
     * target store replaces the per-parent scan `fetchRelation` performs, so
     * loading N parents costs one full-store walk instead of N. For a batch,
     * that turns the O(parents × children) scan into O(children). Singular
     * (many-to-one) relations fall back to `fetchRelation` per entity — each
     * is already a single primary-key lookup, so batching cannot improve them.
     *
     * @param entities - The entities to populate.
     * @param options - The relation names to load.
     * @returns The populated entities.
     */
    #fetchRelationsBatched(entities: T[], options: RelationFetchOptions): T[] {
        const relationNames = options.relations ?? [];
        if (relationNames.length === 0 || entities.length === 0) {
            for (const entity of entities) this.#fetchRelations(entity, options);
            return entities;
        }

        const metadata = getEntityMetadata(this.#entityClass);
        for (const relationName of relationNames) {
            const relation = metadata.relations.find((candidate) => candidate.fieldName === relationName);
            const batchable =
                relation !== undefined && relation.kind === 'one-to-many' && relation.inverseJoinColumn !== undefined;
            if (!batchable) {
                for (const entity of entities) {
                    (entity as Record<string, unknown>)[relationName] = this.#entityManager.fetchRelation(
                        entity,
                        relationName
                    );
                }
                continue;
            }

            // Batched inverse load: group children by FK once, then assign per
            // parent. The relation was validated at declaration time — a
            // batched load refuses an undeclared column by construction (the
            // target metadata is resolved through the same relation
            // declaration), so this walk is safe over a store `fetchRelation`
            // would also have walked.
            const inverseJoinColumn = relation.inverseJoinColumn as string;
            const targetClass = relation.targetEntity();
            const targetMetadata = getEntityMetadata(targetClass);
            if (!this.#entityManager.hasStoreFor(targetMetadata.entityName)) {
                for (const entity of entities) {
                    (entity as Record<string, unknown>)[relationName] = [];
                }
                continue;
            }

            const primaryColumn = metadata.primaryColumn;
            // Key by the raw value (Map identity), exactly like the per-entity
            // path's `===` and the store's own Map: coercing with String made
            // `1` match `'1'` here but not there, and collapsed object ids to
            // '[object Object]'.
            const grouped = new Map<unknown, object[]>();
            for (const row of this.#entityManager.storeRows(targetMetadata.entityName)) {
                const foreignKey = (row as Record<string, unknown>)[inverseJoinColumn];
                if (foreignKey === undefined || foreignKey === null) {
                    continue;
                }
                const bucket = grouped.get(foreignKey);
                if (bucket === undefined) {
                    grouped.set(foreignKey, [row]);
                } else {
                    bucket.push(row);
                }
            }

            for (const entity of entities) {
                const pk = (entity as Record<string, unknown>)[primaryColumn];
                const children = pk === undefined || pk === null ? [] : (grouped.get(pk) ?? []);
                for (const child of children) {
                    runEntityHooks(child, 'postLoad');
                }
                (entity as Record<string, unknown>)[relationName] = children;
            }
        }
        return entities;
    }

    /**
     * Loads the requested relations onto one entity (per-entity path; kept for
     * single-row loads where batching cannot help).
     *
     * @param entity - The entity to populate.
     * @param options - The relation names to load.
     * @returns The populated entity.
     */
    #fetchRelations(entity: T, options: RelationFetchOptions): T {
        for (const relationName of options.relations ?? []) {
            (entity as Record<string, unknown>)[relationName] = this.#entityManager.fetchRelation(entity, relationName);
        }
        return entity;
    }

    /**
     * Retrieves one page of entities, filtered, sorted, and sliced per the
     * request. Sort and predicate properties must name declared entity fields
     * (predicates target declared columns; JSON operators need `json` columns,
     * scalar operators non-`json` ones); anything else fails loud.
     * @param request - The page index (1-based), size, optional predicates, and optional sort orders.
     * @returns The requested page with totals over matching rows. Pages beyond the last are empty.
     */
    findPage(request: PageRequest): Page<T> {
        const meta = getEntityMetadata(this.#entityClass);
        validateQueryPredicates(request.where, meta.columns);
        const allowed = new Set(meta.columns.map((column) => column.fieldName));
        return pageFromAll(this.findAll(), request, allowed);
    }

    /**
     * Deletes an entity by its ID. It first finds the entity and then removes it via the `EntityManager`.
     * @param id - The ID of the entity to delete.
     * @returns `true` if the entity was found and deleted, `false` otherwise.
     */
    deleteById(id: ID): boolean {
        const entity = this.findById(id);

        if (!entity) {
            return false;
        }

        this.#entityManager.remove(entity);
        return true;
    }

    /**
     * Returns the number of entities available by fetching all and counting them.
     * @returns The total number of entities.
     */
    count(): number {
        return this.findAll().length;
    }

    /**
     * Checks if an entity with the given ID exists by attempting to find it.
     * @param id - The ID of the entity to check.
     * @returns `true` if an entity with the given ID exists, `false` otherwise.
     */
    existsById(id: ID): boolean {
        return this.findById(id) !== undefined;
    }
}

/**
 * Base repository with in-memory derived-query support.
 *
 * Concrete repositories declare derived methods and delegate to {@link derive}:
 *
 * @example
 * ```ts
 * import { InMemoryDataSource, InMemoryDerivedQueryRepository, InMemoryEntityManager, column, entity, primaryColumn } from '@ndigo/orm';
 *
 * @entity()
 * class User {
 *     @primaryColumn() id!: number;
 *     @column() email!: string;
 * }
 * class UserRepository extends InMemoryDerivedQueryRepository<User, number> {
 *     findByEmail(email: string): User[] {
 *         return this.derive('findByEmail', [email]);
 *     }
 * }
 * const repository = new UserRepository(User, new InMemoryEntityManager(new InMemoryDataSource()));
 * repository.save(Object.assign(new User(), { id: 1, email: 'ada@example.com' }));
 * console.log(repository.findByEmail('ada@example.com').length); // 1
 * ```
 *
 * @typeParam T - The type of the entity.
 * @typeParam ID - The type of the entity's primary identifier.
 */
export class InMemoryDerivedQueryRepository<T extends object, ID> extends AbstractRepository<T, ID> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "InMemoryDerivedQueryRepository".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InMemoryDerivedQueryRepository]"
     */
    get [Symbol.toStringTag](): string {
        return 'InMemoryDerivedQueryRepository';
    }

    /**
     * Evaluates a derived-query method name against `this.findAll()`.
     *
     * @param methodName - The method name that was called.
     * @param args - The method arguments (query values).
     * @returns Matching entities.
     * @throws When the method name is not a supported derived query.
     */
    derive(methodName: string, args: unknown[]): T[] {
        const columns = getEntityMetadata(this.getEntityClass()).columns;
        const query = parseDerivedQuery(methodName, columns);
        if (!query) {
            throw new TypeError(`Unsupported derived query method: ${methodName}`);
        }

        const matched = this.findAll().filter((entity) =>
            query.filters.every(({ property, valueIndex }) => {
                const actual = (entity as Record<string, unknown>)[property];
                const expected = args[valueIndex];
                // A null/undefined query value means SQL IS NULL, matching the SQL backend.
                return expected === undefined || expected === null
                    ? isNullish(actual)
                    : matchesScalar(actual, expected as JSONScalar);
            })
        );

        const ordered = query.orderBy === undefined ? matched : [...matched].sort(sortComparator(query.orderBy));
        return query.limit === undefined ? ordered : ordered.slice(0, query.limit);
    }
}

/**
 * An in-memory implementation of a repository, extending `AbstractRepository`.
 * It uses an `InMemoryEntityManager` for data operations, and supports derived
 * queries via {@link InMemoryDerivedQueryRepository.derive}.
 * @typeParam T - The type of the entity.
 * @typeParam ID - The type of the entity's primary identifier.
 *
 * @example
 * ```ts
 * import { InMemoryDataSource, InMemoryEntityManager, InMemoryRepository, column, entity, primaryColumn } from '@ndigo/orm';
 *
 * @entity('users')
 * class User {
 *     @primaryColumn() id!: number;
 *     @column() name!: string;
 * }
 *
 * const em = new InMemoryEntityManager(new InMemoryDataSource());
 * const repository = new InMemoryRepository(User, em);
 * repository.save(Object.assign(new User(), { id: 1, name: 'Ada' }));
 * console.log(repository.findById(1)?.name); // 'Ada'
 * ```
 */
export class InMemoryRepository<T extends object, ID> extends InMemoryDerivedQueryRepository<T, ID> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "InMemoryRepository".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InMemoryRepository]"
     */
    get [Symbol.toStringTag](): string {
        return 'InMemoryRepository';
    }

    /**
     * Creates an instance of `InMemoryRepository`.
     * @param entityClass - The constructor of the entity class this repository manages.
     * @param entityManager - The `EntityManager` to use for data operations.
     */
    constructor(entityClass: Constructable<T>, entityManager: EntityManager) {
        super(entityClass, entityManager);
    }
}
