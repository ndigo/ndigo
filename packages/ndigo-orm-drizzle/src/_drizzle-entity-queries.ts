/**
 * Read queries for the Drizzle entity manager: by-id and full reads, paged
 * reads, conditional reads, counts, existence probes, and batched `IN (…)`
 * selects — each mapping `@ndigo/orm` entity metadata onto SQL executed by
 * the data source's client.
 */
import type { Client, InValue } from '@libsql/client';
import { Constructable, FrameworkError } from '@ndigo/core';
import { getEntityMetadata, isEntity, validateQueryPredicates } from '@ndigo/orm';
import type { EntityMetadata } from '@ndigo/orm';
import { DEFAULT_MAX_PAGE_SIZE, Page, PageRequest, SortOrder, validatePageRequest } from '@ndigo/orm';
import { queryPredicateWhere } from './_drizzle-query-predicates';
import { mapRowToEntity } from './_drizzle-entity-mapper';
import { DrizzleDataSource } from './drizzle-data-source';

/**
 * Maximum bind values per `IN (…)` statement.
 *
 * SQLite's historical `SQLITE_MAX_VARIABLE_NUMBER` default is 999 and some
 * libSQL builds keep a low limit, so a large eager-load batch can otherwise
 * fail with "too many SQL variables". 500 leaves headroom for any additional
 * parameters and keeps the statement text moderate.
 */
export const IN_LIST_CHUNK_SIZE = 500;

/**
 * Executes the entity manager's read queries against one data source
 * connection.
 *
 * The public manager owns one query layer and delegates every read here; the
 * write layer and relation loader read through the same layer so all paths
 * share one client and mapping path.
 */
export class DrizzleEntityQueries {
    readonly #client: Client;

    /**
     * Creates the query layer.
     *
     * @param dataSource - The data source whose client executes the SQL.
     */
    constructor(dataSource: DrizzleDataSource) {
        this.#client = dataSource.client;
    }

    /**
     * Finds an entity by its primary identifier.
     *
     * @param entityClass - The entity class.
     * @param id - The primary identifier.
     * @returns The entity, or `undefined` when absent.
     */
    async find<T extends object>(entityClass: Constructable<T>, id: unknown): Promise<T | undefined> {
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const pkColumn = meta.columns.find((c) => c.fieldName === meta.primaryColumn);
        if (!pkColumn) return undefined;

        const sql = `SELECT * FROM "${meta.entityName}" WHERE "${pkColumn.columnName}" = ?`;
        const result = await this.#client.execute(sql, [id] as InValue[]);

        if (!result.rows || result.rows.length === 0) return undefined;
        return mapRowToEntity(entityClass, result.rows[0] as Record<string, unknown>);
    }

    /**
     * Returns all entities of a class.
     *
     * @param entityClass - The entity class.
     * @returns All entities.
     */
    async findAll<T extends object>(entityClass: Constructable<T>): Promise<T[]> {
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const result = await this.#client.execute(`SELECT * FROM "${meta.entityName}"`);

        return (result.rows as Record<string, unknown>[]).map((row) => mapRowToEntity(entityClass, row));
    }

    /**
     * Executes a raw parameterized SQL statement and maps each row onto the entity class
     * (column names decode through the same mapper every read uses: dates to `Date`, json columns parsed).
     *
     * This is the escape hatch for queries the predicate model cannot express
     * (custom joins, aggregates). It returns the mapped rows only — no totals, ordering, or limit
     * wrapping; use `findPage` for paged reads with `totalElements`/`totalPages`.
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
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }
        const result = await this.#client.execute(sql, params as InValue[]);
        return (result.rows as Record<string, unknown>[]).map((row) => mapRowToEntity(entityClass, row));
    }

    /**
     * Retrieves one page of entities with SQL-side filtering, ordering, and
     * slicing. Sort and predicate properties must name declared entity fields
     * (JSON operators need `json` columns, scalar operators — including `contains`/`like` — non-`json` ones),
     * validated before any SQL runs;
     * column and direction fragments are allowlisted and quoted, so the
     * request can never inject SQL. Predicates apply before ORDER BY/LIMIT and
     * the COUNT query, so totals and matches cover the whole table.
     *
     * @param entityClass - The entity class to page.
     * @param request - The page index (1-based), size, predicates, and sort orders.
     * @returns The requested page with totals over matching rows.
     */
    async findPage<T extends object>(entityClass: Constructable<T>, request: PageRequest): Promise<Page<T>> {
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);

        const columnNameByField = new Map(meta.columns.map((column) => [column.fieldName, column.columnName]));
        validatePageRequest(request, new Set(columnNameByField.keys()));
        validateQueryPredicates(request.where, meta.columns);
        const columnByField = new Map(meta.columns.map((column) => [column.fieldName, column]));
        const where = queryPredicateWhere(request.where ?? [], columnByField);

        const orderBy = orderByClause(meta, request.sort ?? []);

        const offset = (request.page - 1) * request.size;
        const sql =
            `SELECT * FROM "${meta.entityName}"` +
            where.sql +
            (orderBy.length > 0 ? ` ORDER BY ${orderBy}` : '') +
            ` LIMIT ${request.size} OFFSET ${offset}`;
        const result = await this.#client.execute(sql, where.params);

        const totalResult = await this.#client.execute(
            `SELECT COUNT(*) AS total FROM "${meta.entityName}"${where.sql}`,
            where.params
        );
        // A driver may return COUNT(*) as a bigint; Math.ceil throws on the
        // mixed BigInt/number arithmetic, so convert like count() does.
        const total = Number((totalResult.rows[0] as Record<string, unknown>).total);

        return {
            content: (result.rows as Record<string, unknown>[]).map((row) => mapRowToEntity(entityClass, row)),
            page: request.page,
            size: request.size,
            totalElements: total,
            totalPages: Math.ceil(total / request.size),
        };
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
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        if (options.orderBy !== undefined) {
            const columnNameByField = new Map(meta.columns.map((column) => [column.fieldName, column.columnName]));
            validatePageRequest({ page: 1, size: 1, sort: options.orderBy }, new Set(columnNameByField.keys()));
        }
        // Condition columns are interpolated into SQL — they must be declared
        // entity columns (SEC-3, 2026-09-27 review): the allowlist is the
        // boundary the sort path already uses, and it keeps an arbitrary
        // caller from passing injected identifiers.
        const allowedColumns = new Set(meta.columns.map((column) => column.columnName));
        if (conditions.some((condition) => !allowedColumns.has(condition.columnName))) {
            throw new FrameworkError(
                `findAllWhere: condition column names must be declared entity columns on '${meta.entityName}'`
            );
        }
        if (
            options.limit !== undefined &&
            (!Number.isInteger(options.limit) || options.limit < 0 || options.limit > DEFAULT_MAX_PAGE_SIZE)
        ) {
            throw new FrameworkError(`findAllWhere: limit must be an integer between 0 and ${DEFAULT_MAX_PAGE_SIZE}`);
        }

        // A null condition must render `IS NULL`: SQL `"col" = NULL` never
        // matches, so a derived query `findByArchivedAt(null)` would return
        // nothing. Non-null conditions stay parameterized.
        const where =
            conditions.length === 0
                ? ''
                : ` WHERE ${conditions
                      .map((condition) =>
                          condition.value === null || condition.value === undefined
                              ? `"${condition.columnName}" IS NULL`
                              : `"${condition.columnName}" = ?`
                      )
                      .join(' AND ')}`;
        const orderBy = orderByClause(meta, options.orderBy ?? []);
        const limit = options.limit === undefined ? '' : ` LIMIT ${options.limit}`;
        const sql =
            `SELECT * FROM "${meta.entityName}"` + where + (orderBy.length > 0 ? ` ORDER BY ${orderBy}` : '') + limit;

        const params = conditions
            .filter((condition) => condition.value !== null && condition.value !== undefined)
            .map((condition) => condition.value) as InValue[];
        const result = await this.#client.execute(sql, params);
        return (result.rows as Record<string, unknown>[]).map((row) => mapRowToEntity(entityClass, row));
    }

    /**
     * Returns the number of rows of an entity type, counted in SQL (DA-7)
     * instead of materializing every row.
     *
     * @param entityClass - The entity class to count.
     */
    async count<T extends object>(entityClass: Constructable<T>): Promise<number> {
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const result = await this.#client.execute(`SELECT COUNT(*) AS total FROM "${meta.entityName}"`);
        return Number((result.rows[0] as Record<string, unknown>).total);
    }

    /**
     * Checks whether a row with the given primary identifier exists using an
     * SQL probe (`SELECT 1 … LIMIT 1`) rather than loading the entity.
     *
     * @param entityClass - The entity class to probe.
     * @param id - The primary identifier value.
     */
    async existsById<T extends object>(entityClass: Constructable<T>, id: unknown): Promise<boolean> {
        if (!isEntity(entityClass)) {
            throw new FrameworkError(`Class '${entityClass.name}' is not decorated with @entity.`);
        }

        const meta = getEntityMetadata(entityClass);
        const pkColumn = meta.columns.find((c) => c.fieldName === meta.primaryColumn);
        if (!pkColumn) return false;

        const result = await this.#client.execute(
            `SELECT 1 FROM "${meta.entityName}" WHERE "${pkColumn.columnName}" = ? LIMIT 1`,
            [id] as InValue[]
        );
        return result.rows.length > 0;
    }

    /**
     * Selects every row whose column value is in the given set. Used by the
     * relation loader to batch join-key lookups.
     *
     * Large key sets are queried in chunks of {@link IN_LIST_CHUNK_SIZE} so a
     * batch can never exceed the backend's bind-parameter limit; the rows of
     * every chunk are concatenated in key order.
     *
     * @param table - The quoted entity table name.
     * @param column - The quoted column name.
     * @param values - The join-key values to match.
     * @returns The matching raw rows.
     */
    async selectByColumnIn(table: string, column: string, values: unknown[]): Promise<Array<Record<string, unknown>>> {
        if (values.length === 0) {
            return [];
        }
        if (values.length <= IN_LIST_CHUNK_SIZE) {
            return this.#selectIn(table, column, values);
        }

        const rows: Array<Record<string, unknown>> = [];
        for (let offset = 0; offset < values.length; offset += IN_LIST_CHUNK_SIZE) {
            // oxlint-disable-next-line no-await-in-loop -- chunks run in order on one shared connection; concatenation keeps a stable row order.
            rows.push(...(await this.#selectIn(table, column, values.slice(offset, offset + IN_LIST_CHUNK_SIZE))));
        }
        return rows;
    }

    /** Executes one `IN (…)` select for at most {@link IN_LIST_CHUNK_SIZE} values. */
    async #selectIn(table: string, column: string, values: unknown[]): Promise<Array<Record<string, unknown>>> {
        const placeholders = values.map(() => '?').join(', ');
        const result = await this.#client.execute(
            `SELECT * FROM "${table}" WHERE "${column}" IN (${placeholders})`,
            values as InValue[]
        );
        return result.rows as Array<Record<string, unknown>>;
    }
}

/**
 * Builds an `ORDER BY` fragment from validated sort clauses. Callers
 * validate sort properties against the entity's declared columns before
 * calling; column and direction fragments are quoted/allowlisted here, so
 * clauses can never inject SQL.
 */
function orderByClause(meta: EntityMetadata, sort: SortOrder[]): string {
    const columnNameByField = new Map(meta.columns.map((column) => [column.fieldName, column.columnName]));

    return sort
        .map((clause) => {
            const columnName = columnNameByField.get(clause.property) as string;
            const direction = (clause.direction ?? 'asc').toUpperCase();
            return `"${columnName}" ${direction}`;
        })
        .join(', ');
}
