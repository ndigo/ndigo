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
 * - `in` / `notIn` test membership in a non-empty list (NULL rows never match, like SQL);
 * - `contains` / `like` match text with SQL `LIKE` semantics (see {@link QueryPredicate}).
 *
 * @example
 * const operator: ScalarPredicateOperator = 'isNull';
 */
export type ScalarPredicateOperator = 'eq' | 'ne' | 'isNull' | 'isNotNull' | 'in' | 'notIn' | 'contains' | 'like';

/**
 * Logical operators that combine nested predicates.
 *
 * @example
 * const operator: CompositePredicateOperator = 'or';
 */
export type CompositePredicateOperator = 'and' | 'or';

/**
 * A leaf condition. Exported for helpers that walk predicate trees (the union
 * {@link QueryPredicate} also contains composites).
 *
 * @example
 * ```ts
 * const leaf: LeafQueryPredicate = { property: 'title', operator: 'contains', value: 'outage' };
 * ```
 */
export type LeafQueryPredicate = Exclude<
    QueryPredicate,
    { operator: CompositePredicateOperator; predicates: QueryPredicate[] }
>;

/**
 * A typed filter for a declared column in `PageRequest.where`, or a logical
 * composition of filters.
 *
 * - `jsonArrayContains` targets a `type: 'json'` column and matches rows whose
 *   JSON array contains a member equal to `value` with JSON scalar type identity
 *   (string, finite number, boolean, or null). Malformed or non-array JSON
 *   values do not match.
 * - scalar operators target any non-JSON column: `eq`/`ne` with one JSON scalar
 *   (`null` means `IS NULL`/`IS NOT NULL`), `isNull`/`isNotNull` with no value,
 *   `in`/`notIn` with a non-empty list of non-null scalars, and `contains`/`like`
 *   with a string. They run in SQL before ordering, slicing, and totals.
 * - `contains` matches a literal substring anywhere in the text; `like` takes an
 *   SQL LIKE pattern (`%` any sequence, `_` one character, `\` escapes the next
 *   character). Both follow SQLite's default `LIKE`: **case-insensitive for
 *   ASCII letters only** and never matching `NULL`. Registering the predicate
 *   array combines its entries with AND; use `{ operator: 'or', predicates: [...] }`
 *   (or `'and'`) to group nested conditions.
 *
 * @example
 * ```ts
 * const byTag: QueryPredicate = { property: 'tags', operator: 'jsonArrayContains', value: 'incident' };
 * const active: QueryPredicate = { property: 'archivedAt', operator: 'isNull' };
 * const open: QueryPredicate = { property: 'status', operator: 'in', value: ['open', 'triaged'] };
 * const search: QueryPredicate = {
 *     operator: 'or',
 *     predicates: [
 *         { property: 'title', operator: 'contains', value: 'outage' },
 *         { property: 'owner', operator: 'contains', value: 'outage' },
 *     ],
 * };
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
      }
    | {
          /** Declared entity field backed by a non-JSON column. */
          property: string;
          /**
           * Text match: `contains` is a literal substring; `like` is an SQL LIKE
           * pattern (`%`, `_`, `\` escape). Both are ASCII case-insensitive
           * (SQLite's default LIKE) and never match NULL.
           */
          operator: 'contains' | 'like';
          /** Substring or LIKE pattern. */
          value: string;
      }
    | {
          /** Combines `predicates` with AND (parenthesized in SQL). */
          operator: 'and';
          /** Nested predicates; must be non-empty. */
          predicates: QueryPredicate[];
      }
    | {
          /** Combines `predicates` with OR (parenthesized in SQL). */
          operator: 'or';
          /** Nested predicates; must be non-empty. */
          predicates: QueryPredicate[];
      };

/** Every supported predicate operator, for diagnostics. */
const SUPPORTED_OPERATORS = 'jsonArrayContains, eq, ne, isNull, isNotNull, in, notIn, contains, like, and, or';

/** Deepest composite nesting accepted (guards against runaway recursion). */
const MAX_PREDICATE_DEPTH = 16;

/**
 * Validates `where` predicates against the entity's declared columns: every
 * target must be a declared column, JSON operators must target `json` columns
 * and scalar operators non-`json` columns, operators must be supported,
 * operands must match the operator, and composite predicates must carry a
 * non-empty nested list. Callers run this before interpolating predicate SQL
 * or evaluating predicates in memory.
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
 * validateQueryPredicates(
 *     [{ operator: 'or', predicates: [
 *         { property: 'title', operator: 'contains', value: 'outage' },
 *         { property: 'owner', operator: 'contains', value: 'outage' },
 *     ] }],
 *     columns
 * );
 * ```
 */
export function validateQueryPredicates(where: QueryPredicate[] | undefined, columns: ColumnDefinition[]): void {
    if (where === undefined) return;
    if (!Array.isArray(where)) {
        throw new FrameworkError('PageRequest: where must be an array of query predicates');
    }
    const columnByField = new Map(columns.map((column) => [column.fieldName, column]));
    where.forEach((predicate, index) => validatePredicate(predicate, `where[${index}]`, columnByField, 0));
}

/** Validates one predicate (leaf or composite) and its nested predicates. */
function validatePredicate(
    predicate: unknown,
    where: string,
    columnByField: Map<string, ColumnDefinition>,
    depth: number
): void {
    if (depth > MAX_PREDICATE_DEPTH) {
        throw new FrameworkError(`PageRequest: ${where} nests more than ${MAX_PREDICATE_DEPTH} predicate levels`);
    }
    if (predicate === null || typeof predicate !== 'object' || Array.isArray(predicate)) {
        throw new FrameworkError(`PageRequest: ${where} must be a query predicate object`);
    }
    const operator: unknown = (predicate as { operator?: unknown }).operator;
    if (typeof operator !== 'string' || !isSupportedOperator(operator)) {
        throw new FrameworkError(
            `PageRequest: ${where} has unsupported operator "${String(operator)}" — supported: ${SUPPORTED_OPERATORS}`
        );
    }

    if (operator === 'and' || operator === 'or') {
        const nested = (predicate as { predicates?: unknown }).predicates;
        if (!Array.isArray(nested) || nested.length === 0) {
            throw new FrameworkError(
                `PageRequest: ${where} operator "${operator}" requires a non-empty predicates array`
            );
        }
        nested.forEach((child, index) =>
            validatePredicate(child, `${where}.predicates[${index}]`, columnByField, depth + 1)
        );
        return;
    }

    const property: unknown = (predicate as { property?: unknown }).property;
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
                `PageRequest: ${where} value must be a JSON scalar (string, finite number, boolean, or null)`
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
            throw new FrameworkError(`PageRequest: ${where} operator "${operator}" must not carry a value`);
        }
        return;
    }

    if (operator === 'contains' || operator === 'like') {
        if (typeof value !== 'string') {
            throw new FrameworkError(`PageRequest: ${where} operator "${operator}" requires a string value`);
        }
        return;
    }

    if (operator === 'eq' || operator === 'ne') {
        if (!isJSONScalar(value)) {
            throw new FrameworkError(
                `PageRequest: ${where} value must be a JSON scalar (string, finite number, boolean, or null)`
            );
        }
        return;
    }

    // in / notIn
    if (!Array.isArray(value) || value.length === 0) {
        throw new FrameworkError(`PageRequest: ${where} operator "${operator}" requires a non-empty array of values`);
    }
    if (!value.every((member) => member !== null && isJSONScalar(member))) {
        throw new FrameworkError(
            `PageRequest: ${where} operator "${operator}" accepts only non-null JSON scalars — use isNull/isNotNull for NULL`
        );
    }
}

/**
 * Collects the entity field names targeted by the leaf predicates in `where`,
 * descending into composite predicates.
 *
 * @param where - Predicates from a page request.
 * @returns Every referenced column field name, in traversal order.
 *
 * @example
 * ```ts
 * collectPredicateProperties([
 *     { operator: 'or', predicates: [
 *         { property: 'title', operator: 'contains', value: 'x' },
 *         { property: 'owner', operator: 'contains', value: 'x' },
 *     ] },
 * ]);
 * // ['title', 'owner']
 * ```
 */
export function collectPredicateProperties(where: readonly QueryPredicate[]): string[] {
    const properties: string[] = [];
    const visit = (predicate: QueryPredicate): void => {
        if (predicate.operator === 'and' || predicate.operator === 'or') {
            predicate.predicates.forEach(visit);
            return;
        }
        properties.push(predicate.property);
    };
    where.forEach(visit);
    return properties;
}

/**
 * Evaluates validated predicates against an in-memory entity, matching the
 * SQL backend's semantics. Top-level predicates combine with AND; nested
 * `and`/`or` composites evaluate recursively.
 *
 * @param entity - The entity fields to test.
 * @param where - Validated predicates from a page request.
 * @returns `true` when every top-level predicate matches.
 *
 * @example
 * ```ts
 * matchesQueryPredicates({ tags: ['incident', 'urgent'] }, [{ property: 'tags', operator: 'jsonArrayContains', value: 'urgent' }]);
 * matchesQueryPredicates({ archivedAt: null }, [{ property: 'archivedAt', operator: 'isNull' }]);
 * matchesQueryPredicates({ title: 'Database outage' }, [{ property: 'title', operator: 'contains', value: 'outage' }]);
 * ```
 */
export function matchesQueryPredicates(entity: Record<string, unknown>, where: QueryPredicate[]): boolean {
    return where.every((predicate) => matchesEntityPredicate(entity, predicate));
}

/** Evaluates one predicate (leaf or composite) against the entity fields. */
function matchesEntityPredicate(entity: Record<string, unknown>, predicate: QueryPredicate): boolean {
    if (predicate.operator === 'and') {
        return predicate.predicates.every((child) => matchesEntityPredicate(entity, child));
    }
    if (predicate.operator === 'or') {
        return predicate.predicates.some((child) => matchesEntityPredicate(entity, child));
    }
    return matchesLeafPredicate(entity[predicate.property], predicate);
}

/** Evaluates one leaf predicate against a column value. */
function matchesLeafPredicate(actual: unknown, predicate: LeafQueryPredicate): boolean {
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
        case 'contains': {
            const text = textOf(actual);
            return text !== null && asciiLower(text).includes(asciiLower(predicate.value));
        }
        case 'like': {
            const text = textOf(actual);
            return text !== null && matchesLikePattern(text, predicate.value);
        }
    }
}

/**
 * Escapes a literal string for use inside an SQL `LIKE` pattern: `\`, `%`, and
 * `_` are prefixed with `\` (use the pattern with `LIKE ? ESCAPE '\'`).
 *
 * @param value - The literal text.
 * @returns The escaped pattern fragment.
 *
 * @example
 * escapeLikePattern('50%_off'); // '50\\%\\_off'
 */
export function escapeLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Builds the SQL `LIKE` pattern for a substring search: the escaped value
 * wrapped in `%`.
 *
 * @param value - The literal substring.
 * @returns The `%value%` pattern.
 *
 * @example
 * containsPattern('outage'); // '%outage%'
 */
export function containsPattern(value: string): string {
    return `%${escapeLikePattern(value)}%`;
}

/**
 * Matches text against an SQL `LIKE` pattern with `\` as the escape character,
 * mirroring SQLite's default `LIKE`: `%` matches any sequence, `_` matches one
 * character, and ASCII letters compare case-insensitively.
 *
 * @param text - The column text.
 * @param pattern - The LIKE pattern.
 * @returns `true` when the whole text matches the pattern.
 *
 * @example
 * matchesLikePattern('Database outage', '%outage%'); // true
 * matchesLikePattern('Database outage', 'Data_ase%'); // true
 * matchesLikePattern('50% off', '%50\\%%'); // true
 */
function matchesLikePattern(text: string, pattern: string): boolean {
    const loweredPattern = asciiLower(pattern);
    let source = '';
    for (let index = 0; index < loweredPattern.length; index++) {
        const character = loweredPattern[index];
        if (character === '\\') {
            index += 1;
            const escaped = loweredPattern[index];
            source += escaped === undefined ? '\\\\' : escapeRegExp(escaped);
        } else if (character === '%') {
            source += '.*';
        } else if (character === '_') {
            source += '.';
        } else {
            source += escapeRegExp(character as string);
        }
    }
    return new RegExp(`^${source}$`, 's').test(asciiLower(text));
}

/** Escapes a single character for use inside a RegExp source. */
function escapeRegExp(character: string): string {
    return /[.*+?^${}()|[\]\\]/.test(character) ? `\\${character}` : character;
}

/**
 * ASCII-only lower-casing, matching SQLite's `LIKE` case folding.
 *
 * @param value - The text to fold.
 * @returns The text with ASCII A-Z lowered.
 */
function asciiLower(value: string): string {
    return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

/** The text a LIKE-style predicate compares: dates as ISO text, others via String. */
function textOf(value: unknown): string | null {
    if (value === null || value === undefined) {
        return null;
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    return String(value);
}

/**
 * Whether a value is SQL NULL: `null` or an absent (`undefined`) field.
 *
 * @param value - The value to test.
 * @returns `true` for `null` and `undefined`.
 *
 * @example
 * ```ts
 * isNullish(null); // true
 * isNullish(0); // false
 * ```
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
 *
 * @example
 * ```ts
 * matchesScalar(new Date('2026-01-01T00:00:00.000Z'), '2026-01-01T00:00:00.000Z'); // true
 * matchesScalar(null, null); // true
 * ```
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
        operator === 'notIn' ||
        operator === 'contains' ||
        operator === 'like' ||
        operator === 'and' ||
        operator === 'or'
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
