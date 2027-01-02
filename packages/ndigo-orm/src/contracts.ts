/**
 * Browser-safe query contracts: shared filter schemas, pagination limits, and
 * sort validation with no ORM/entity imports.
 *
 * Import this subpath (`@ndigo/orm/contracts`) from browser code and from the
 * server so both validate the same search/query shape; the built module depends
 * only on Zod, never on decorators, metadata, repositories, or data sources.
 */
import { z } from 'zod';

/** Default page size used when a contract does not configure one. */
export const DEFAULT_QUERY_PAGE_SIZE = 20;

/** Default maximum accepted page size when a contract does not configure one. */
export const DEFAULT_QUERY_MAX_PAGE_SIZE = 1000;

/** Sort directions accepted by a query contract's `sort` parameter. */
export const QUERY_SORT_DIRECTIONS = ['asc', 'desc'] as const;

/**
 * A sort direction accepted by a query contract.
 *
 * @example
 * ```ts
 * const direction: QuerySortDirection = 'desc';
 * ```
 */
export type QuerySortDirection = (typeof QUERY_SORT_DIRECTIONS)[number];

/**
 * A normalized sort clause, structurally compatible with the ORM's `SortOrder`.
 *
 * @example
 * ```ts
 * const sort: QuerySortOrder = { property: 'updatedAt', direction: 'desc' };
 * ```
 */
export interface QuerySortOrder {
    /** Entity field name to sort by. */
    property: string;
    /** Sort direction; omitted defaults to `asc` at the repository. */
    direction?: QuerySortDirection;
}

/**
 * Options for {@link defineQueryContract}.
 *
 * @typeParam F - The filter schema shape; keys become query parameters.
 *
 * @example
 * ```ts
 * const init: QueryContractInit<{ status: z.ZodOptional<z.ZodString> }> = {
 *     filters: { status: z.string().optional() },
 *     sortFields: ['updatedAt'],
 *     maxPageSize: 100,
 * };
 * ```
 */
export interface QueryContractInit<F extends z.ZodRawShape = z.ZodRawShape> {
    /**
     * Filter parameter schemas. Each key is a query parameter; optional keys
     * are omitted from the result when absent. `page`, `size`, and `sort` are
     * reserved for pagination and sorting.
     */
    filters?: F;
    /**
     * Fields allowed in the comma-separated `sort` parameter (`field` or
     * `field:asc|desc`). Omitted or empty rejects any `sort` value.
     */
    sortFields?: readonly string[];
    /** Sort clauses applied when the query omits `sort`. */
    defaultSort?: readonly QuerySortOrder[];
    /** Default `size` when omitted. Defaults to 20 (clamped to `maxPageSize`). */
    defaultPageSize?: number;
    /** Maximum accepted `size`. Defaults to 1000. */
    maxPageSize?: number;
}

/**
 * The parsed shape produced by a query contract's schema/parse method: a
 * `PageRequest`-compatible `{ page, size, sort }` plus validated `filters`.
 *
 * @typeParam F - The filter schema shape.
 *
 * @example
 * ```ts
 * const result = { page: 1, size: 20, sort: [], filters: {} } as QueryContractResult<{}>;
 * ```
 */
export interface QueryContractResult<F extends z.ZodRawShape = z.ZodRawShape> {
    /** 1-based page index (defaults to 1). */
    page: number;
    /** Validated page size (defaults to `defaultPageSize`, bounded by `maxPageSize`). */
    size: number;
    /** Validated sort clauses (defaults to the contract's `defaultSort`). */
    sort: QuerySortOrder[];
    /** Validated filter parameters. */
    filters: z.output<z.ZodObject<F>>;
}

/**
 * A shared, browser-safe query contract returned by {@link defineQueryContract}.
 *
 * @typeParam F - The filter schema shape.
 *
 * @example
 * ```ts
 * import { defineQueryContract } from '@ndigo/orm/contracts';
 * import { z } from 'zod';
 *
 * const contract = defineQueryContract({ filters: { q: z.string().optional() }, sortFields: ['updatedAt'] });
 * const result = contract.parse({ page: '2', size: '10', sort: 'updatedAt:desc', q: 'outage' });
 * ```
 */
export interface QueryContract<F extends z.ZodRawShape = z.ZodRawShape> {
    /** Zod schema for the full query object, including filters, `page`, `size`, and `sort`. */
    readonly schema: z.ZodType<QueryContractResult<F>>;
    /** The configured maximum accepted `size`. */
    readonly maxPageSize: number;
    /** The configured default `size`. */
    readonly defaultPageSize: number;
    /** The fields allowed in the `sort` parameter. */
    readonly sortFields: readonly string[];
    /** The sort clauses applied when `sort` is omitted. */
    readonly defaultSort: readonly QuerySortOrder[];
    /**
     * Parses and normalizes a query object (URL query record or JSON object).
     *
     * @param input - The raw query object; missing/null input yields defaults.
     * @returns The normalized page request and validated filters.
     * @throws `ZodError` when the query fails validation.
     */
    parse(input: unknown): QueryContractResult<F>;
}

const RESERVED_KEYS = new Set(['page', 'size', 'sort']);

/**
 * Defines a client-safe search/query contract: filter schema, pagination
 * defaults/limits, sort allowlist/parsing, and a combined Zod schema. Use the
 * same contract module on the server (for example with `validatedQuery` and
 * `findPage`) and in the browser to keep enums, limits, and validation messages
 * in one source of truth without importing ORM entities.
 *
 * @param init - Filter schemas, sort allowlist/defaults, and pagination limits.
 * @returns The query contract with its schema and parsed metadata.
 * @throws `TypeError` for a filter conflicting with reserved keys or an invalid sort allowlist.
 * @throws `RangeError` for non-positive/non-integer pagination limits or a default size above the maximum.
 *
 * @example
 * ```ts
 * import { defineQueryContract } from '@ndigo/orm/contracts';
 * import { z } from 'zod';
 *
 * const INCIDENT_STATUSES = ['open', 'triaged', 'resolved'] as const;
 * const contract = defineQueryContract({
 *     filters: { status: z.enum(INCIDENT_STATUSES).optional(), q: z.string().max(120).optional() },
 *     sortFields: ['updatedAt', 'createdAt'],
 *     defaultSort: [{ property: 'updatedAt', direction: 'desc' }],
 *     maxPageSize: 100,
 * });
 *
 * const query = contract.parse({ status: 'open', page: '2', sort: 'createdAt:asc' });
 * console.log(query.page, query.size, query.filters.status, query.sort);
 * ```
 */
export function defineQueryContract<F extends z.ZodRawShape = z.ZodRawShape>(
    init: QueryContractInit<F> = {}
): QueryContract<F> {
    const filtersShape = init.filters ?? ({} as F);
    for (const key of Object.keys(filtersShape)) {
        if (RESERVED_KEYS.has(key)) {
            throw new TypeError(`defineQueryContract: filter "${key}" conflicts with a reserved query parameter`);
        }
    }

    const maxPageSize = init.maxPageSize ?? DEFAULT_QUERY_MAX_PAGE_SIZE;
    if (!Number.isInteger(maxPageSize) || maxPageSize < 1) {
        throw new RangeError(`defineQueryContract: maxPageSize must be a positive integer, got ${maxPageSize}`);
    }
    const defaultPageSize = init.defaultPageSize ?? Math.min(DEFAULT_QUERY_PAGE_SIZE, maxPageSize);
    if (!Number.isInteger(defaultPageSize) || defaultPageSize < 1 || defaultPageSize > maxPageSize) {
        throw new RangeError(
            `defineQueryContract: defaultPageSize must be an integer from 1 through ${maxPageSize}, got ${defaultPageSize}`
        );
    }

    const sortFields = [...new Set(init.sortFields ?? [])];
    for (const field of sortFields) {
        if (typeof field !== 'string' || field.length === 0) {
            throw new TypeError('defineQueryContract: sortFields entries must be non-empty strings');
        }
    }
    const allowedSortFields = new Set(sortFields);
    const defaultSort: QuerySortOrder[] = (init.defaultSort ?? []).map((clause) => {
        if (!allowedSortFields.has(clause.property)) {
            throw new TypeError(`defineQueryContract: defaultSort property "${clause.property}" is not in sortFields`);
        }
        if (clause.direction !== undefined && clause.direction !== 'asc' && clause.direction !== 'desc') {
            throw new TypeError(
                `defineQueryContract: defaultSort direction must be 'asc' or 'desc', got ${String(clause.direction)}`
            );
        }
        return clause.direction === undefined
            ? { property: clause.property }
            : { property: clause.property, direction: clause.direction };
    });

    const sortSchema = z
        .union([z.string(), z.array(z.string())])
        .optional()
        .transform((raw, ctx) => {
            if (raw === undefined) {
                return defaultSort.map((clause) => ({ ...clause }));
            }
            const entries = (Array.isArray(raw) ? raw : [raw])
                .flatMap((value) => value.split(','))
                .map((value) => value.trim())
                .filter((value) => value.length > 0);
            if (entries.length === 0) {
                return defaultSort.map((clause) => ({ ...clause }));
            }
            const parsed: QuerySortOrder[] = [];
            for (const entry of entries) {
                const parts = entry.split(':').map((part) => part.trim());
                const property = parts[0] ?? '';
                if (parts.length > 2 || property.length === 0) {
                    ctx.addIssue({
                        code: 'custom',
                        message: `Invalid sort entry "${entry}" — expected "field" or "field:asc|desc"`,
                    });
                    continue;
                }
                if (!allowedSortFields.has(property)) {
                    ctx.addIssue({
                        code: 'custom',
                        message:
                            sortFields.length === 0
                                ? `Unknown sort field "${property}" — sorting is not enabled`
                                : `Unknown sort field "${property}" — expected one of ${sortFields.join(', ')}`,
                    });
                    continue;
                }
                const direction = parts[1];
                if (direction !== undefined && direction !== 'asc' && direction !== 'desc') {
                    ctx.addIssue({
                        code: 'custom',
                        message: `Invalid sort direction "${direction}" — expected "asc" or "desc"`,
                    });
                    continue;
                }
                parsed.push(direction === undefined ? { property } : { property, direction });
            }
            return parsed;
        });

    const rawSchema = z.object({
        ...filtersShape,
        page: z.coerce.number().int().min(1).default(1),
        size: z.coerce.number().int().min(1).max(maxPageSize).default(defaultPageSize),
        sort: sortSchema,
    });

    const schema = z.preprocess(
        (value) => (value === undefined || value === null ? {} : value),
        rawSchema.transform((value): QueryContractResult<F> => {
            // Generic spread loses Zod's precise output map on the shape.
            const { page, size, sort, ...filters } = value as Record<string, unknown>;
            return {
                page: page as number,
                size: size as number,
                sort: sort as QuerySortOrder[],
                filters: filters as z.output<z.ZodObject<F>>,
            };
        })
    ) as z.ZodType<QueryContractResult<F>>;

    return {
        schema,
        maxPageSize,
        defaultPageSize,
        sortFields,
        defaultSort,
        parse(input: unknown): QueryContractResult<F> {
            return schema.parse(input);
        },
    };
}
