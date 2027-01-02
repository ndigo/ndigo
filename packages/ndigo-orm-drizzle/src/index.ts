/**
 * Public API of `@ndigo/orm-drizzle` — Drizzle adapters and LibSQL stores.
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
 * const dataSource = new DrizzleDataSource(); // defaults to an in-memory libSQL database
 * await dataSource.init([Note]);
 * const notes = new DrizzleRepository(Note, new DrizzleEntityManager(dataSource));
 * await notes.save(Object.assign(new Note(), { id: 1, title: 'Release' }));
 * console.log(await notes.count()); // 1
 * ```
 */
export { DrizzleDataSource, createTableStatements } from './drizzle-data-source';
export type { DrizzleDataSourceInit } from './drizzle-data-source';
export { loadMigrations, nextMigrationVersion, migrateOnBoot } from './migration-loader';
export type { MigrateOnBootOptions } from './migration-loader';
export { DrizzleMigrator } from './drizzle-migrator';
export type {
    Migration,
    MigrationContext,
    MigrationState,
    MigrationStatus,
    MigrateOptions,
    MigrationPlan,
    MigrationPlanEntry,
    MigrationLeaseStatus,
} from './drizzle-migrator';
export { projectEntities, diffProjections, renderMigrationFile, renderSnapshot, readSnapshot } from './schema-snapshot';
export type {
    SchemaSnapshot,
    TableProjection,
    ColumnProjection,
    ForeignKeyProjection,
    IndexProjection,
    ProjectionDelta,
    SQLiteStorageType,
} from './schema-snapshot';
export { LibSQLQueueMessageStore } from './libsql-queue-message-store';
export type { LibSQLQueueMessageStoreInit } from './libsql-queue-message-store';
export { LibSQLJobStore } from './libsql-job-store';
export type { LibSQLJobStoreInit } from './libsql-job-store';
export { LibSQLOutboxStore } from './libsql-outbox-store';
export type { LibSQLOutboxStoreInit } from './libsql-outbox-store';
export { LibSQLSessionStore } from './libsql-session-store';
export type { LibSQLSessionStoreInit } from './libsql-session-store';
export { ndigoSessionsStatements } from './libsql-session-store';
export type { LibSQLConnectionOptions } from './libsql-connection-options';
export { LibSQLLockDriver, ndigoLocksStatements } from './libsql-lock-driver';
export type { LibSQLLockDriverInit } from './libsql-lock-driver';
export { LibSQLRateLimiter, ndigoRateLimitsStatements } from './libsql-rate-limiter';
export type { LibSQLRateLimiterInit, RateLimitSweepResult } from './libsql-rate-limiter';
export {
    LibSQLOIDCRefreshTokenVault,
    LibSQLPendingAuthorizationStore,
    LibSQLRefreshTokenStore,
    ndigoOidcStatements,
} from './libsql-oidc-stores';
export type { LibSQLOIDCStoreInit } from './libsql-oidc-stores';
export { DEFAULT_SQLITE_BUSY_RETRY, isSqliteBusyError, withSqliteBusyRetry } from './sqlite-busy';
export type { SqliteBusyRetryOptions, ResolvedSqliteBusyRetry } from './sqlite-busy';
export { DrizzleEntityManager } from './drizzle-entity-manager';
export { DrizzleTransactionManager } from './drizzle-transaction-manager';
export { DrizzleUnitOfWork } from './drizzle-unit-of-work';
export { DrizzleRepository } from './drizzle-repository';
export { DrizzleDerivedQueryRepository } from './drizzle-derived-query-repository';
export { drizzleTableForEntity, insertSchemaForEntity, selectSchemaForEntity } from './drizzle-zod';
export { createDrizzleAdapter } from './drizzle-adapter';
export type { DrizzleAdapterInit } from './drizzle-adapter';
