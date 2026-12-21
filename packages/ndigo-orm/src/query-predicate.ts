/**
 * Typed predicates that keep repository filtering in the query layer.
 */
import { FrameworkError } from '@ndigo/core';
import { columnTypeFamily } from './column-type';
import type { JSONScalar } from './json-scalar';
import type { ColumnDefinition } from './metadata';

/**
 * A typed filter for a declared JSON column in `PageRequest.where`.
 *
 * `jsonArrayContains` matches rows whose column is a JSON array containing a
 * member equal to `value` with the same JSON scalar type (string, finite
 * number, boolean, or null). Malformed or non-array JSON values do not match.
 *
 * Scalar equality (a foreign key, a status) is not a `where` operator: use a
 * repository derived query (e.g. `derive('findByIncidentIdOrderByIdAsc', …)`)
 * to keep the filter, ordering, and limit in SQL.
 *
 * @example
 * ```ts
 * const predicate: QueryPredicate = {
 *     property: 'tags',
 *     operator: 'jsonArrayContains',
 *     value: 'incident',
 * };
 * ```
 */
export interface QueryPredicate {
    /** Declared entity field backed by a `type: 'json'` column. */
    property: string;
    /** Predicate operator; `jsonArrayContains` is the supported operator. */
    operator: 'jsonArrayContains';
    /** JSON scalar matched against array members with JSON type equality. */
    value: JSONScalar;
}

/**
 * Validates `where` predicates against the entity's declared columns: every
 * target must be a `json` column, operators must be supported, and values
 * must be JSON scalars. Callers run this before interpolating predicate SQL
 * or evaluating predicates in memory.
 *
 * @param where - Predicates from a page request; `undefined` means no filter.
 * @param columns - The entity's declared columns.
 * @throws FrameworkError when a predicate is malformed, targets a missing or
 *   non-JSON column, uses an unsupported operator, or carries a non-scalar value.
 *
 * @example
 * ```ts
 * validateQueryPredicates([{ property: 'tags', operator: 'jsonArrayContains', value: 'theme' }], columns);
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
        if (operator !== 'jsonArrayContains') {
            throw new FrameworkError(`PageRequest: where[${index}] has unsupported operator "${String(operator)}"`);
        }
        const property: unknown = predicate.property;
        if (typeof property !== 'string' || !columnByField.has(property)) {
            throw new FrameworkError(`PageRequest: unknown predicate property "${String(property)}"`);
        }
        const column = columnByField.get(property) as ColumnDefinition;
        if (columnTypeFamily(column.type) !== 'json') {
            throw new FrameworkError(`PageRequest: property "${property}" is not a json column`);
        }
        const value: unknown = predicate.value;
        if (!isJSONScalar(value)) {
            throw new FrameworkError(
                `PageRequest: where[${index}] value must be a JSON scalar (string, finite number, boolean, or null)`
            );
        }
    });
}

/**
 * Evaluates validated predicates against an in-memory entity, matching the
 * SQL backend's JSON array-member semantics. Predicates combine with AND.
 *
 * @param entity - The entity fields to test.
 * @param where - Validated predicates from a page request.
 * @returns `true` when every predicate matches.
 *
 * @example
 * ```ts
 * matchesQueryPredicates({ tags: ['incident', 'urgent'] }, [{ property: 'tags', operator: 'jsonArrayContains', value: 'urgent' }]);
 * ```
 */
export function matchesQueryPredicates(entity: Record<string, unknown>, where: QueryPredicate[]): boolean {
    return where.every((predicate) => {
        const value = entity[predicate.property];
        if (!Array.isArray(value)) return false;
        return value.some((member) => matchesJSONScalar(member, predicate.value));
    });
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
