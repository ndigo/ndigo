/**
 * Public API of `@ndigo/orm` — entities, repositories, and pagination.
 *
 * Provides `@entity`, `@column`, and repository interfaces for data access,
 * plus pagination and query helpers.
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
 * const users = new InMemoryRepository(User, em);
 * users.save(Object.assign(new User(), { id: 1, name: 'Ada' }));
 * console.log(users.findById(1)?.name); // 'Ada'
 * ```
 */
// Types and interfaces
export type {
    ColumnOptions,
    ColumnDefinition,
    EntityMetadata,
    IndexDefinition,
    EntityIndexDefinition,
    RelationKind,
    RelationDefinition,
    EntityHookEvent,
    EntityHookDefinition,
} from './metadata';
export type { DataSource, EntityCloneHook, DataSourceAware } from './data-source';
export { ENTITY_CLONE, AsDataSourceAware, likeDataSourceAware } from './data-source';
export type { EntityManager } from './entity-manager';
export type { EntityState, UnitOfWork } from './unit-of-work';
export type { TransactionManager } from './transaction-manager';
export type { Repository, AsyncRepository } from './repository';

// Database adapter abstraction
export type { NdigoDatabaseAdapter, MigrationStatus } from './db-adapter';
export { runDbCommand } from './db-adapter';

// Decorators
export {
    entity,
    column,
    primaryColumn,
    generatedColumn,
    index,
    derived,
    oneToMany,
    manyToOne,
    manyToMany,
    oneToOne,
    prePersist,
    postLoad,
    preUpdate,
    postRemove,
} from './decorators';
export type { RelationOptions } from './decorators';

// Annotations (Ndigo metadata-based)
export { transactional, transactionalMethod, TransactionalMethodInterceptor } from './annotations';

// Metadata utilities
export { getEntityMetadata, isEntity } from './metadata';
export { columnTypeFamily } from './column-type';
export type { ColumnTypeFamily } from './column-type';
export { runEntityHooks } from './entity-hooks';

// Zod schema derivation
export {
    schemaForEntity,
    schemaForColumn,
    baseSchemaForType,
    insertSchemaForEntity,
    validateEntity,
} from './entity-schema';
export type { EntitySchema, EntitySchemaShape } from './entity-schema';

// Implementations
export { InMemoryDataSource } from './data-source';
export { InMemoryEntityManager } from './entity-manager';
export { InMemoryUnitOfWork } from './unit-of-work';
export { InMemoryTransactionManager } from './transaction-manager';
export {
    AbstractRepository,
    InMemoryRepository,
    InMemoryDerivedQueryRepository,
    toAsyncRepository,
} from './repository';
export type { RelationFetchOptions } from './repository';
export { parseDerivedQuery } from './derived-query-repository';
export type { DerivedQuery, DerivedQueryResult } from './derived-query-repository';

// Pagination & sorting (ORM completion plan, Wave 2)
export type { Page, PageRequest, SortDirection, SortOrder } from './page';
export type { JSONScalar } from './json-scalar';
export type {
    CompositePredicateOperator,
    LeafQueryPredicate,
    QueryPredicate,
    ScalarPredicateOperator,
} from './query-predicate';
export { containsPattern, escapeLikePattern, validateQueryPredicates } from './query-predicate';

// Context tokens
export * from './context-tokens';
export { DEFAULT_MAX_PAGE_SIZE, pageFromAll, sortComparator, validatePageRequest } from './page';
