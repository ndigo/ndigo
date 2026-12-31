/**
 * Drizzle/libSQL data source and table bootstrap.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Client } from '@libsql/client';
import { createLibSQLClient } from './_libsql-client';
import type { LibSQLConnectionOptions } from './libsql-connection-options';
import type { Destroyable } from '@ndigo/factory';
import { drizzle as createDrizzle, LibSQLDatabase } from 'drizzle-orm/libsql';
import { Constructable } from '@ndigo/core';
import { diffProjections, projectEntities } from './schema-snapshot';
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
 * const value = {} as DrizzleDataSourceInit;
 * ```
 */
export interface DrizzleDataSourceInit extends LibSQLConnectionOptions {
    /**
     * A pre-built libSQL client to wrap instead of creating one (borrowed by
     * default; set `ownsClient` to transfer ownership). `url`/`authToken`/
     * `timeout`/`concurrency` are ignored when a client is provided except
     * that `url` feeds the `url` getter when supplied.
     */
    client?: Client;
    /** Transfer ownership of an injected client; defaults to false. */
    ownsClient?: boolean;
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
export class DrizzleDataSource implements Destroyable {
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
    readonly #ownsClient: boolean;
    #initialized = false;
    #destroyed = false;
    /** Entity classes whose tables this source has provisioned. */
    readonly #provisioned = new Set<Constructable>();

    constructor(init: DrizzleDataSourceInit = {}) {
        this.#url = init.url ?? ':memory:';
        this.#ownsClient = init.client === undefined || init.ownsClient === true;
        let base: Client;
        if (init.client !== undefined) {
            base = init.client;
        } else {
            ensureFileDirectory(this.#url);
            base = createLibSQLClient(init);
        }
        // The raw client is pooled (`@libsql/client` 0.18 gives every statement
        // its own connection), so everything built on it — the Drizzle database
        // and every store handed `client` — goes through the scoped wrapper that
        // routes statements into an open transaction.
        this.#client = new TransactionScopedClient(base);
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
     * Container teardown: closes the pooled libSQL client (and the file handle
     * behind a `file:` URL) when the client is owned; a borrowed client (an
     * injected `client` without `ownsClient`) stays open. Idempotent, so a
     * graceful shutdown and a scope exit can both call it.
     */
    async destroy(): Promise<void> {
        if (this.#destroyed) {
            return;
        }
        this.#destroyed = true;
        if (this.#ownsClient) {
            this.#client.close();
        }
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
        if (entities.length === 0) return;

        // Provision only entities not seen before: a later init([OtherEntity])
        // must still create its table (the first call used to seal the source).
        const pending = entities.filter((entity) => !this.#provisioned.has(entity));
        if (pending.length === 0) {
            this.#initialized = true;
            return;
        }

        // DDL runs sequentially on one connection; parallel table creation can
        // race on shared catalog locks.
        for (const sql of createTableStatements(pending)) {
            // oxlint-disable-next-line no-await-in-loop -- DDL runs sequentially on one connection; parallel table creation can race on shared catalog locks.
            await this.#client.execute(sql);
        }

        for (const entity of pending) {
            this.#provisioned.add(entity);
        }
        this.#initialized = true;
    }
}

/**
 * Generates the schema DDL for the given entities — the fresh-DB path
 * ({@link DrizzleDataSource.init} auto-init) and baseline migrations share
 * one implementation with the migration projector: the statements are
 * exactly `diffProjections(null, projectEntities(entities)).statements`, so
 * a fresh database and the first migration build byte-identical schemas.
 *
 * Per table: the `CREATE TABLE IF NOT EXISTS` (columns with storage types,
 * PK/generated + autoincrement, nullability, UNIQUE; inline
 * `FOREIGN KEY (…) REFERENCES …` fragments for owning-side relations whose
 * target is in the same entity list) followed by the entity's
 * `CREATE INDEX IF NOT EXISTS` statements.
 *
 * A primary key derives its storage class from the declared column type; an
 * undeclared generated key stays `INTEGER` (auto-increment) and an
 * undeclared caller-assigned key is `NUMERIC`, so both string and numeric
 * keys round-trip. `AUTOINCREMENT` is only emitted for generated `INTEGER`
 * keys. Non-PK `@generatedColumn` columns are emitted nullable, because
 * `persist()` skips them while undefined.
 *
 * @param entities - The entity classes declared with `@ndigo/orm` decorators.
 * @returns One create statement per entity with declared columns plus its
 *   index statements; entities with no columns contribute nothing.
 *
 * @example
 * ```ts
 * createTableStatements();
 * ```
 */
export function createTableStatements(entities: Constructable[]): string[] {
    return diffProjections(null, projectEntities(entities)).statements;
}
