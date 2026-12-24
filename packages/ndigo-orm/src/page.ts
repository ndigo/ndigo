/**
 * Pagination and sorting contracts for repositories: 1-based page requests,
 * multi-key sort orders, and stable page
 * math shared by every backend.
 */
import { FrameworkError, chainComparisons, compareBy, naturalComparison, type comparison } from '@ndigo/core';
import { collectPredicateProperties, matchesQueryPredicates, type QueryPredicate } from './query-predicate';

/**
 * SortDirection.
 *
 * @example
 * ```ts
 * type _Alias = SortDirection;
 * ```
 */
export type SortDirection = 'asc' | 'desc';

/** A single sort clause: an entity field name plus a direction (default `asc`). *
 * @example
 * ```ts
 * const sort: SortOrder = { property: 'name', direction: 'asc' };
 * ```
 */
export interface SortOrder {
    /** The entity field to sort by. */
    property: string;
    /** Sort direction; defaults to `asc`. */
    direction?: SortDirection;
}

/** A page request: 1-based page index, positive size, optional filters and multi-key sort. *
 * @example
 * ```ts
 * const req: PageRequest = { page: 1, size: 10 };
 * ```
 */
export interface PageRequest {
    /** 1-based page index. */
    page: number;
    /** Positive page size, capped by {@link DEFAULT_MAX_PAGE_SIZE} unless the caller raises the bound. */
    size: number;
    /** Multi-key sort clauses. */
    sort?: SortOrder[];
    /**
     * Typed predicates combined with AND before ordering, slicing, and totals
     * are computed, so a match anywhere in the table is returned even beyond
     * the first page of an unfiltered scan. JSON columns use `jsonArrayContains`;
     * non-JSON columns support scalar operators (`eq`, `ne`, `isNull`,
     * `isNotNull`, `in`, `notIn`, `contains`, `like`) — e.g. an `isNull`
     * predicate on `archivedAt` keeps archived rows out of the page in SQL.
     * `{ operator: 'or' | 'and', predicates: [...] }` groups nested predicates
     * (e.g. a text search across several columns).
     */
    where?: QueryPredicate[];
}

/**
 * The default upper bound for a page size: 1000 rows.
 *
 * A request-derived page size is untrusted input; an unbounded `LIMIT`
 * materializes that many rows in memory. Backends pass a different bound as
 * the third argument when they need one.
 *
 * @example
 * ```ts
 * console.log(DEFAULT_MAX_PAGE_SIZE); // 1000
 * ```
 */
export const DEFAULT_MAX_PAGE_SIZE = 1000;

/** A page of results with its totals. Pages beyond the last one yield empty content. *
 * @example
 * ```ts
 * const page: Page<User> = { content: [user], totalElements: 1, totalPages: 1, number: 0, size: 10 };
 * ```
 */
export interface Page<T> {
    /** The page content. */
    content: T[];
    /** The 1-based page index. */
    page: number;
    /** The page size. */
    size: number;
    /** Total matching elements. */
    totalElements: number;
    /** Total page count. */
    totalPages: number;
}

/**
 * Validates a page request: positive integer page/size, a bounded size,
 * legal sort directions, and sort properties restricted to an allowlist
 * (entity column field names) so backends can interpolate them safely into
 * SQL.
 *
 * @param request - The request to validate.
 * @param allowedProperties - The entity field names sort properties may name.
 * @param maxSize - The largest accepted page size; defaults to
 *   {@link DEFAULT_MAX_PAGE_SIZE}.
 *
 * @example
 * ```ts
 * validatePageRequest({ page: 1, size: 20, sort: [{ property: 'name' }] }, new Set(['name']));
 * ```
 */
export function validatePageRequest(
    request: PageRequest,
    allowedProperties: Set<string>,
    maxSize: number = DEFAULT_MAX_PAGE_SIZE
): void {
    if (!Number.isInteger(request.page) || request.page < 1) {
        throw new FrameworkError(`PageRequest: page must be a positive integer, got ${request.page}`);
    }
    if (!Number.isInteger(request.size) || request.size < 1) {
        throw new FrameworkError(`PageRequest: size must be a positive integer, got ${request.size}`);
    }
    if (request.size > maxSize) {
        throw new FrameworkError(`PageRequest: size must be at most ${maxSize}, got ${request.size}`);
    }
    for (const sort of request.sort ?? []) {
        const direction = sort.direction ?? 'asc';
        if (direction !== 'asc' && direction !== 'desc') {
            throw new FrameworkError(`PageRequest: sort direction must be 'asc' or 'desc', got ${direction}`);
        }
        if (!allowedProperties.has(sort.property)) {
            throw new FrameworkError(`PageRequest: unknown sort property "${sort.property}"`);
        }
    }
}

/**
 * Filters, sorts, and slices a full result set into a page (in-memory
 * backends). Predicates apply before ordering and slicing; multi-key sort is
 * stable per clause, ties keep their input order.
 *
 * @param all - The full result set.
 * @param request - The page request, including optional predicates.
 * @param allowedProperties - The entity field names sort and predicate properties may name.
 * @returns The requested page and totals over the matching rows.
 *
 * @example
 * ```ts
 * const page = pageFromAll(users, { page: 1, size: 10 }, new Set(['name']));
 * console.log(page.content, page.totalPages);
 * ```
 */
export function pageFromAll<T>(all: T[], request: PageRequest, allowedProperties: Set<string>): Page<T> {
    validatePageRequest(request, allowedProperties);

    for (const property of collectPredicateProperties(request.where ?? [])) {
        if (!allowedProperties.has(property)) {
            throw new FrameworkError(`PageRequest: unknown predicate property "${property}"`);
        }
    }

    const predicates = request.where;
    const matching =
        predicates === undefined || predicates.length === 0
            ? all
            : all.filter((entity) => matchesQueryPredicates(entity as Record<string, unknown>, predicates));
    const sorted = [...matching].sort(sortComparator(request.sort ?? []));
    const from = (request.page - 1) * request.size;

    return {
        content: sorted.slice(from, from + request.size),
        page: request.page,
        size: request.size,
        totalElements: matching.length,
        totalPages: Math.ceil(matching.length / request.size),
    };
}

/**
 * Builds a multi-key comparator for the given sort clauses. Clauses apply
 * in order; ties keep their input order. Used by `pageFromAll` and the
 * derived-query repositories.
 *
 * @param sort - The sort clauses.
 * @returns The comparator.
 *
 * @example
 * ```ts
 * const cmp = sortComparator([{ property: 'name', direction: 'asc' }]);
 * users.sort(cmp);
 * ```
 */
export function sortComparator<T>(sort: SortOrder[]): (left: T, right: T) => number {
    return chainComparisons(
        ...sort.map((clause) =>
            compareBy(
                (value: T) => (value as Record<string, unknown>)[clause.property],
                (clause.direction ?? 'asc') === 'asc' ? nullsFirst : nullsLast
            )
        )
    );
}

/**
 * Ranks nullish values: `null` (0), `undefined` (1), present (2). The pair's
 * order stays fixed in both directions, which keeps the comparison
 * antisymmetric — the strict weak ordering `Array.prototype.sort` requires.
 */
const nullishRank = (value: unknown): number => (value === null ? 0 : value === undefined ? 1 : 2);

/** Orders `null`, then `undefined`, then every present value by natural ordering. */
const nullsFirst: comparison<unknown> = (left, right) => {
    if (left === right) {
        return 0;
    }
    const leftRank = nullishRank(left),
        rightRank = nullishRank(right);
    if (leftRank !== rightRank) {
        return leftRank - rightRank;
    }
    return naturalComparison(left, right);
};

/** Present values first, nullish last — still `null` before `undefined`. */
const nullsLast: comparison<unknown> = (left, right) => {
    if (left === right) {
        return 0;
    }
    const leftRank = nullishRank(left),
        rightRank = nullishRank(right),
        leftNullish = leftRank < 2,
        rightNullish = rightRank < 2;
    if (leftNullish !== rightNullish) {
        return leftNullish ? 1 : -1;
    }
    if (leftNullish) {
        return leftRank - rightRank;
    }
    return -naturalComparison(left, right);
};
