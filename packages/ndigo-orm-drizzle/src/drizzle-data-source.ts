/**
 * Drizzle/libSQL data source and table bootstrap.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createClient, Client } from '@libsql/client';
import { drizzle as createDrizzle, LibSQLDatabase } from 'drizzle-orm/libsql';
import { Constructable } from '@ndigo/core';
import { getEntityMetadata, isEntity } from '@ndigo/orm';
import { primaryKeyStorageType, sqliteTypeForColumnType } from './_column-types';
import { TransactionScopedClient } from './_transaction-scoped-client';

export type { LibSQLDatabase } from 'drizzle-orm/libsql';

/**
 * Creates the parent directory of a local `file:` database before libSQL opens
 * it. The client constructor opens the connection immediately, so a consumer
 * with `file:./data/app.db` cannot rely on a later `beforeStart` hook to create
 * the directory.
 *
 * @param url - The libSQL connection URL.
 */
function ensureFileDirectory(url: string): void {
    if (!url.startsWith('file:')) return;
    const path = url.slice('file:'.length).split('?')[0];
    const absolute = path.startsWith('/') ? path : resolve(process.cwd(), path);
    mkdirSync(dirname(absolute), { recursive: true });
}

/**
 * Options for configuring the Drizzle data source.
 *
 * @example
 * ```ts
 * const value = {} as DrizzleDataSourceOptions;
 * ```
 */
export interface DrizzleDataSourceOptions {
    /** libSQL connection URL; defaults to `:memory:`. */
    url?: string;
    /** Optional libSQL auth token. */
    authToken?: string;
}

/**
 * Drizzle-backed data source that maps `@ndigo/orm` entity metadata to SQL tables.
 *
 * @example
 * ```ts
 * import { entity, primaryColumn } from '@ndigo/orm';
 * import { DrizzleDataSource } from '@ndigo/orm-drizzle';
 *
 * @entity('users')
 * class User {
 *     @primaryColumn() id!: number;
 * }
 *
 * const dataSource = new DrizzleDataSource(); // defaults to an in-memory libSQL database
 * await dataSource.init([User]);
 * console.log(dataSource.initialized); // true
 * ```
 */
export class DrizzleDataSource {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DrizzleDataSource".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DrizzleDataSource]"
     */
    get [Symbol.toStringTag](): string {
        return 'DrizzleDataSource';
    }

    readonly #client: Client;
    readonly #db: LibSQLDatabase;
    readonly #url: string;
    #initialized = false;

    constructor(options: DrizzleDataSourceOptions = {}) {
        this.#url = options.url ?? ':memory:';
        ensureFileDirectory(this.#url);
        // The raw client is pooled (`@libsql/client` 0.18 gives every statement
        // its own connection), so everything built on it — the Drizzle database
        // and every store handed `client` — goes through the scoped wrapper that
        // routes statements into an open transaction.
        this.#client = new TransactionScopedClient(createClient({ url: this.#url, authToken: options.authToken }));
        this.#db = createDrizzle(this.#client);
    }

    /** The Drizzle database. */
    get db(): LibSQLDatabase {
        return this.#db;
    }

    /** The underlying scoped libSQL client. */
    get client(): Client {
        return this.#client;
    }

    /** The configured connection URL. */
    get url(): string {
        return this.#url;
    }

    /** Whether the schema has been initialized. */
    get initialized(): boolean {
        return this.#initialized;
    }

    /**
     * Creates the tables for the given entities (idempotent).
     *
     * The container calls `init()` with no arguments when the source is an
     * `@entry` (`Initializable`). That lifecycle call is a no-op: it must not
     * provision zero tables or mark the source initialized, so a later
     * `init([Entity])` from `beforeStart` still creates the schema.
     *
     * @param entities - The entity classes to provision; omitted by the container lifecycle.
     * @returns A promise that resolves once the tables exist.
     */
    async init(entities: Constructable[] = []): Promise<void> {
        if (this.#initialized) return;
        if (entities.length === 0) return;

        // DDL runs sequentially on one connection; parallel table creation can
        // race on shared catalog locks.
        for (const sql of createTableStatements(entities)) {
            // oxlint-disable-next-line no-await-in-loop -- DDL runs sequentially on one connection; parallel table creation can race on shared catalog locks.
            await this.#client.execute(sql);
        }

        this.#initialized = true;
    }
}

/**
 * Generates the `CREATE TABLE IF NOT EXISTS` statements for the given
 * entities' metadata — the single source of truth for metadata → DDL, shared
 * by {@link DrizzleDataSource.init} (fresh-DB auto-init) and baseline
 * migrations.
 *
 * Column storage types follow the shared metadata → SQLite mapping:
 * `int*` → `INTEGER`, `real`/`float`/`double` → `REAL`, `blob` → `BLOB`,
 * everything else → `TEXT`. A primary key derives its storage class from the
 * declared column type; an undeclared generated key stays `INTEGER`
 * (auto-increment) and an undeclared caller-assigned key is `NUMERIC`, so
 * both string and numeric keys round-trip. `AUTOINCREMENT` is only emitted
 * for generated `INTEGER` keys. Non-PK `@generatedColumn` columns are emitted
 * nullable, because `persist()` skips them while undefined.
 *
 * @param entities - The entity classes declared with `@ndigo/orm` decorators.
 * @returns One statement per entity with declared columns; entities with no
 *   columns contribute nothing.
 *
 * @example
 * ```ts
 * createTableStatements();
 * ```
 */
export function createTableStatements(entities: Constructable[]): string[] {
    const statements: string[] = [];

    for (const entityClass of entities) {
        if (!isEntity(entityClass)) continue;

        const meta = getEntityMetadata(entityClass);
        const tableName = meta.entityName;
        const columns: string[] = [];

        for (const col of meta.columns) {
            const parts: string[] = [`"${col.columnName}"`];
            const isPk = col.fieldName === meta.primaryColumn;
            const isGenerated = meta.generatedColumns.includes(col.fieldName);

            // Primary keys resolve their storage class separately: declared
            // type first, then the generated/caller-assigned defaults.
            const sqlType = isPk ? primaryKeyStorageType(col.type, isGenerated) : sqliteTypeForColumnType(col.type);

            parts.push(sqlType);

            if (isPk) {
                parts.push('PRIMARY KEY');
                if (isGenerated && sqlType === 'INTEGER') {
                    parts.push('AUTOINCREMENT');
                }
            }

            if (col.nullable === true || (!isPk && isGenerated)) {
                // Non-PK `@generatedColumn` columns are nullable: `persist()` skips
                // them while undefined, so NOT NULL would reject the insert
                //
                parts.push('NULL');
            } else if (!isPk) {
                parts.push('NOT NULL');
            }

            columns.push(parts.join(' '));
        }

        if (columns.length > 0) {
            statements.push(`CREATE TABLE IF NOT EXISTS "${tableName}" (\n  ${columns.join(',\n  ')}\n)`);
        }
    }

    return statements;
}
