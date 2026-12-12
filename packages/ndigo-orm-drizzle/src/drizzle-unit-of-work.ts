/**
 * Unit of work for the Drizzle-backed persistence layer.
 */
import { EntityState, type TransactionManager } from '@ndigo/orm';
import { DrizzleEntityManager } from './drizzle-entity-manager';

/**
 * Tracks new, dirty, and removed entities and flushes them to a Drizzle store
 * as a single async batch.
 *
 * @example
 * ```ts
 * import { entity, primaryColumn } from '@ndigo/orm';
 * import { DrizzleDataSource, DrizzleEntityManager, DrizzleUnitOfWork } from '@ndigo/orm-drizzle';
 *
 * @entity('notes')
 * class Note {
 *     @primaryColumn() id!: number;
 * }
 *
 * const dataSource = new DrizzleDataSource();
 * await dataSource.init([Note]);
 * const em = new DrizzleEntityManager(dataSource);
 * const unitOfWork = new DrizzleUnitOfWork(em);
 * unitOfWork.registerNew(Object.assign(new Note(), { id: 1 }));
 * await unitOfWork.flush();
 * console.log(await em.count(Note)); // 1
 * ```
 */
export class DrizzleUnitOfWork {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DrizzleUnitOfWork".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DrizzleUnitOfWork]"
     */
    get [Symbol.toStringTag](): string {
        return 'DrizzleUnitOfWork';
    }

    readonly #entityManager: DrizzleEntityManager;
    readonly #transactionManager: TransactionManager | undefined;
    #newEntities: Set<object>;
    #dirtyEntities: Set<object>;
    #removedEntities: Set<object>;

    /**
     * Creates a unit of work over the given entity manager.
     *
     * @param entityManager - The Drizzle entity manager used to persist.
     * @param transactionManager - Optional boundary; when given, `flush()`
     *   runs atomically inside it.
     */
    constructor(entityManager: DrizzleEntityManager, transactionManager?: TransactionManager) {
        this.#entityManager = entityManager;
        this.#transactionManager = transactionManager;
        this.#newEntities = new Set<object>();
        this.#dirtyEntities = new Set<object>();
        this.#removedEntities = new Set<object>();
    }

    /**
     * Registers a new entity to be persisted on the next flush.
     * Clears any prior removed/dirty registrations for the same entity.
     *
     * @param entity - The new entity.
     */
    registerNew<T extends object>(entity: T): void {
        this.#removedEntities.delete(entity);
        this.#dirtyEntities.delete(entity);
        this.#newEntities.add(entity);
    }

    /**
     * Registers an existing entity whose state has changed. A new or removed
     * entity is not also marked dirty.
     *
     * @param entity - The changed entity.
     */
    registerDirty<T extends object>(entity: T): void {
        if (this.#newEntities.has(entity) || this.#removedEntities.has(entity)) {
            return;
        }
        this.#dirtyEntities.add(entity);
    }

    /**
     * Registers an entity to be removed on the next flush.
     * Clears any prior new/dirty registrations for the same entity.
     *
     * @param entity - The entity to remove.
     */
    registerRemoved<T extends object>(entity: T): void {
        this.#newEntities.delete(entity);
        this.#dirtyEntities.delete(entity);
        this.#removedEntities.add(entity);
    }

    /**
     * Gets the current tracked state of an entity.
     *
     * @param entity - The entity to inspect.
     * @returns `'new'`, `'managed'` (dirty), `'removed'`, or `undefined` when
     *   the entity is not tracked.
     */
    getState<T extends object>(entity: T): EntityState | undefined {
        if (this.#removedEntities.has(entity)) return 'removed';
        if (this.#newEntities.has(entity)) return 'new';
        if (this.#dirtyEntities.has(entity)) return 'managed';
        return undefined;
    }

    /**
     * Persists all registered changes through the Drizzle entity manager:
     * new and dirty entities are upserted, removed entities are deleted.
     *
     * @returns A promise that resolves once all writes have completed.
     */
    async flush(): Promise<void> {
        // Sequential in registration order: concurrent inserts let an FK
        // child reach the database before its parent and interleaved failures
        // leave a half-applied batch. With a transaction manager the whole
        // flush is one boundary; registrations are cleared only on success.
        const apply = async (): Promise<void> => {
            for (const entity of this.#newEntities) {
                // oxlint-disable-next-line no-await-in-loop -- registration order is the FK-safe order.
                await this.#entityManager.persist(entity);
            }
            for (const entity of this.#dirtyEntities) {
                // oxlint-disable-next-line no-await-in-loop -- one write at a time keeps failures attributable.
                await this.#entityManager.persist(entity);
            }
            for (const entity of this.#removedEntities) {
                // oxlint-disable-next-line no-await-in-loop -- one write at a time keeps failures attributable.
                await this.#entityManager.remove(entity);
            }
        };

        if (this.#transactionManager) {
            await this.#transactionManager.run(apply);
        } else {
            await apply();
        }
        this.clear();
    }

    /**
     * Clears all registered entities without persisting.
     */
    clear(): void {
        this.#newEntities.clear();
        this.#dirtyEntities.clear();
        this.#removedEntities.clear();
    }
}
