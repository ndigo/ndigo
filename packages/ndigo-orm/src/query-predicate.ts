/**
 * Typed predicates that keep repository filtering in the query layer.
 */
import { FrameworkError } from '@ndigo/core';
import { columnTypeFamily } from './column-type';
import type { JSONScalar } from './json-scalar';
import type { ColumnDefinition } from './metadata';

/**
 * Operators that test one scalar (non-JSON) column.
 *
 * - `eq` / `ne` compare to one value; `null` means SQL `IS NULL` / `IS NOT NULL`;
 * - `isNull` / `isNotNull` test presence (no operand);
 * - `in` / `notIn` test membership in a non-empty list (NULL rows never match, like SQL).
 *
 * @example
 * const operator: ScalarPredicateOperator = 'isNull';
 */
export type ScalarPredicateOperator = 'eq' | 'ne' | 'isNull' | 'isNotNull' | 'in' | 'notIn';

/**
 * A typed filter for a declared column in `PageRequest.where`.
 *
 * - `jsonArrayContains` targets a `type: 'json'` column and matches rows whose
 *   JSON array contains a member equal to `value` with JSON scalar type identity
 *   (string, finite number, boolean, or null). Malformed or non-array JSON
 *   values do not match.
 * - scalar operators target any non-JSON column: `eq`/`ne` with one JSON scalar
 *   (`null` means `IS NULL`/`IS NOT NULL`), `isNull`/`isNotNull` with no value,
 *   and `in`/`notIn` with a non-empty list of non-null scalars. They run in SQL
 *   before ordering, slicing, and totals, so an `isNull` predicate on
 *   `archivedAt` hides archived rows without loading them.
 *
 * @example
 * ```ts
 * const byTag: QueryPredicate = { property: 'tags', operator: 'jsonArrayContains', value: 'incident' };
 * const active: QueryPredicate = { property: 'archivedAt', operator: 'isNull' };
 * const open: QueryPredicate = { property: 'status', operator: 'in', value: ['open', 'triaged'] };
 * ```
 */
export type QueryPredicate =
    | {
          /** Declared entity field backed by a `type: 'json'` column. */
          property: string;
          /** Matches rows whose JSON array contains `value`. */
          operator: 'jsonArrayContains';
          /** JSON scalar matched against array members with JSON type equality. */
          value: JSONScalar;
      }
    | {
          /** Declared entity field backed by a column. */
          property: string;
          /** Matches rows whose column is SQL `NULL`. */
          operator: 'isNull';
      }
    | {
          /** Declared entity field backed by a column. */
          property: string;
          /** Matches rows whose column is not SQL `NULL`. */
          operator: 'isNotNull';
      }
    | {
          /** Declared entity field backed by a non-JSON column. */
          property: string;
          /** Equality (`null` means `IS NULL`). */
          operator: 'eq' | 'ne';
          /** Scalar to compare with; `null` means SQL `NULL`. */
          value: JSONScalar;
      }
    | {
          /** Declared entity field backed by a non-JSON column. */
          property: string;
          /** Membership in a non-empty list of non-null scalars. */
          operator: 'in' | 'notIn';
          /** Values to test membership in. */
          value: JSONScalar[];
      };

/** Every supported predicate operator, for diagnostics. */
const SUPPORTED_OPERATORS = 'jsonArrayContains, eq, ne, isNull, isNotNull, in, notIn';

/**
 * Validates `where` predicates against the entity's declared columns: every
 * target must be a declared column, JSON operators must target `json` columns
 * and scalar operators non-`json` columns, operators must be supported, and
 * operands must match the operator. Callers run this before interpolating
 * predicate SQL or evaluating predicates in memory.
 *
 * @param where - Predicates from a page request; `undefined` means no filter.
 * @param columns - The entity's declared columns.
 * @throws FrameworkError when a predicate is malformed, targets a missing
 *   column or the wrong column family, uses an unsupported operator, or
 *   carries an invalid operand.
 *
 * @example
 * ```ts
 * validateQueryPredicates([{ property: 'tags', operator: 'jsonArrayContains', value: 'theme' }], columns);
 * validateQueryPredicates([{ property: 'archivedAt', operator: 'isNull' }], columns);
 * ```
 */
export function validateQueryPredicates(where: QueryPredicate[] | undefined, columns: ColumnDefinition[]): void {
    if (where === undefined) return;
    if (!Array.isArray(where)) {
        throw new FrameworkError('PageRequest: where must be an array of query predicates');
    }
    const columnByField = new Map(columns.map((column) => [column.fieldName, column]));
    where.forEach((predicate, index) => {
        if (predicate === null || typeof predicate !== 'object' || Array.isArray(predicate)) {
            throw new FrameworkError(`PageRequest: where[${index}] must be a query predicate object`);
        }
        const operator: unknown = predicate.operator;
        if (typeof operator !== 'string' || !isSupportedOperator(operator)) {
            throw new FrameworkError(
                `PageRequest: where[${index}] has unsupported operator "${String(operator)}" — supported: ${SUPPORTED_OPERATORS}`
            );
        }
        const property: unknown = predicate.property;
        if (typeof property !== 'string' || !columnByField.has(property)) {
            throw new FrameworkError(`PageRequest: unknown predicate property "${String(property)}"`);
        }
        const column = columnByField.get(property) as ColumnDefinition;
        const isJSONColumn = columnTypeFamily(column.type) === 'json';
        const value = (predicate as { value?: unknown }).value;

        if (operator === 'jsonArrayContains') {
            if (!isJSONColumn) {
                throw new FrameworkError(`PageRequest: property "${property}" is not a json column`);
            }
            if (!isJSONScalar(value)) {
                throw new FrameworkError(
                    `PageRequest: where[${index}] value must be a JSON scalar (string, finite number, boolean, or null)`
                );
            }
            return;
        }

        if (isJSONColumn) {
            throw new FrameworkError(
                `PageRequest: property "${property}" is a json column — use the "jsonArrayContains" operator for json columns`
            );
        }

        if (operator === 'isNull' || operator === 'isNotNull') {
            if (value !== undefined) {
                throw new FrameworkError(`PageRequest: where[${index}] operator "${operator}" must not carry a value`);
            }
            return;
        }

        if (operator === 'eq' || operator === 'ne') {
            if (!isJSONScalar(value)) {
                throw new FrameworkError(
                    `PageRequest: where[${index}] value must be a JSON scalar (string, finite number, boolean, or null)`
                );
            }
            return;
        }

        // in / notIn
        if (!Array.isArray(value) || value.length === 0) {
            throw new FrameworkError(
                `PageRequest: where[${index}] operator "${operator}" requires a non-empty array of values`
            );
        }
        if (!value.every((member) => member !== null && isJSONScalar(member))) {
            throw new FrameworkError(
                `PageRequest: where[${index}] operator "${operator}" accepts only non-null JSON scalars — use isNull/isNotNull for NULL`
            );
        }
    });
}

/**
 * Evaluates validated predicates against an in-memory entity, matching the
 * SQL backend's semantics. Predicates combine with AND.
 *
 * @param entity - The entity fields to test.
 * @param where - Validated predicates from a page request.
 * @returns `true` when every predicate matches.
 *
 * @example
 * ```ts
 * matchesQueryPredicates({ tags: ['incident', 'urgent'] }, [{ property: 'tags', operator: 'jsonArrayContains', value: 'urgent' }]);
 * matchesQueryPredicates({ archivedAt: null }, [{ property: 'archivedAt', operator: 'isNull' }]);
 * ```
 */
export function matchesQueryPredicates(entity: Record<string, unknown>, where: QueryPredicate[]): boolean {
    return where.every((predicate) => matchesPredicate(entity[predicate.property], predicate));
}

/** Evaluates one predicate against a column value. */
function matchesPredicate(actual: unknown, predicate: QueryPredicate): boolean {
    switch (predicate.operator) {
        case 'jsonArrayContains':
            return Array.isArray(actual) && actual.some((member) => matchesJSONScalar(member, predicate.value));
        case 'isNull':
            return isNullish(actual);
        case 'isNotNull':
            return !isNullish(actual);
        case 'eq':
            return predicate.value === null ? isNullish(actual) : matchesScalar(actual, predicate.value);
        case 'ne':
            return predicate.value === null ? !isNullish(actual) : !matchesScalar(actual, predicate.value);
        case 'in':
            return predicate.value.some((expected) => matchesScalar(actual, expected));
        case 'notIn':
            return !isNullish(actual) && !predicate.value.some((expected) => matchesScalar(actual, expected));
    }
}

/**
 * Whether a value is SQL NULL: `null` or an absent (`undefined`) field.
 *
 * @param value - The value to test.
 * @returns `true` for `null` and `undefined`.
 */
export function isNullish(value: unknown): boolean {
    return value === null || value === undefined;
}

/**
 * Equality between a stored value and a predicate operand, mirroring the SQL
 * backend's encoded columns: a stored `Date` compares equal to its ISO string,
 * `null`/`undefined` are both NULL, everything else is strict equality.
 *
 * @param actual - The stored column value.
 * @param expected - The JSON scalar operand.
 * @returns `true` when the values match.
 */
export function matchesScalar(actual: unknown, expected: JSONScalar): boolean {
    if (expected === null) {
        return isNullish(actual);
    }
    if (actual instanceof Date && typeof expected === 'string') {
        return actual.toISOString() === expected;
    }
    return actual === expected;
}

/** Whether an operator string is one of the supported predicate operators. */
function isSupportedOperator(operator: string): boolean {
    return (
        operator === 'jsonArrayContains' ||
        operator === 'eq' ||
        operator === 'ne' ||
        operator === 'isNull' ||
        operator === 'isNotNull' ||
        operator === 'in' ||
        operator === 'notIn'
    );
}

/** Whether a value is a JSON scalar accepted as a predicate operand. */
function isJSONScalar(value: unknown): value is JSONScalar {
    if (value === null) return true;
    if (typeof value === 'string' || typeof value === 'boolean') return true;
    return typeof value === 'number' && Number.isFinite(value);
}

/** Whether an array member equals the expected scalar with JSON type identity. */
function matchesJSONScalar(member: unknown, expected: JSONScalar): boolean {
    if (expected === null) return member === null;
    if (typeof expected === 'number') return typeof member === 'number' && member === expected;
    if (typeof expected === 'boolean') return typeof member === 'boolean' && member === expected;
    return typeof member === 'string' && member === expected;
}
