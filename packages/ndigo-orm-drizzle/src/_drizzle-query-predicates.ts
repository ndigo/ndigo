/**
 * SQL generation for typed column predicates against libSQL/SQLite.
 *
 * Predicates are validated by `validateQueryPredicates` before reaching this
 * module: target columns are declared columns and operands are JSON scalars,
 * so identifiers are quoted allowlisted columns and operands bind as
 * parameters.
 */
import type { InValue } from '@libsql/client';
import type { ColumnDefinition } from '@ndigo/orm';
import type { QueryPredicate } from '@ndigo/orm';
import { containsPattern } from '@ndigo/orm';
import { encodeColumnValue } from './_drizzle-column-codec';

/**
 * Builds an SQL `WHERE` fragment and its bind parameters for validated
 * predicates, combined with AND at the top level; nested `and`/`or` composites
 * become parenthesized groups.
 *
 * JSON array predicates test array members (malformed or non-array values are
 * treated as non-matching instead of raising `malformed JSON`); scalar
 * predicates render plain SQL (`=`, `<>`, `IS NULL`, `IS NOT NULL`, `IN`,
 * `NOT IN`, text `LIKE ? ESCAPE '\'`) with operands encoded like column
 * writes (dates as ISO text). `eq`/`ne` with a `null` operand render
 * `IS NULL`/`IS NOT NULL` because SQL `= NULL` never matches. `contains`
 * escapes the operand and wraps it in `%`; `like` binds the pattern unchanged.
 *
 * @param predicates - Validated predicates from a page request.
 * @param columnByField - Map of entity field names to declared columns.
 * @returns The `WHERE` fragment (leading space, or empty) and bind parameters.
 */
export function queryPredicateWhere(
    predicates: QueryPredicate[],
    columnByField: Map<string, ColumnDefinition>
): { sql: string; params: InValue[] } {
    if (predicates.length === 0) {
        return { sql: '', params: [] };
    }

    const params: InValue[] = [];
    // A counter (not the array index) so nested composites still produce
    // unique `json_each` aliases.
    const aliases = { next: 0 };
    const clauses = predicates.map((predicate) => predicateClause(predicate, columnByField, params, aliases));

    return { sql: ` WHERE ${clauses.join(' AND ')}`, params };
}

/** Renders one predicate (leaf or composite) and appends its bind parameters. */
function predicateClause(
    predicate: QueryPredicate,
    columnByField: Map<string, ColumnDefinition>,
    params: InValue[],
    aliases: { next: number }
): string {
    if (predicate.operator === 'and' || predicate.operator === 'or') {
        const joiner = predicate.operator === 'and' ? ' AND ' : ' OR ';
        const parts = predicate.predicates.map((child) => predicateClause(child, columnByField, params, aliases));
        return `(${parts.join(joiner)})`;
    }

    const column = columnByField.get(predicate.property) as ColumnDefinition;
    const columnName = `"${column.columnName}"`;
    switch (predicate.operator) {
        case 'jsonArrayContains': {
            const alias = `"e${aliases.next++}"`;
            const member = memberCondition(alias, predicate.value);
            params.push(...member.params);
            return (
                `CASE WHEN json_valid(${columnName}) THEN ` +
                `CASE WHEN json_type(${columnName}) = 'array' THEN ` +
                `EXISTS (SELECT 1 FROM json_each(${columnName}) AS ${alias} WHERE ${member.sql}) ` +
                `ELSE 0 END ELSE 0 END`
            );
        }
        case 'isNull':
            return `${columnName} IS NULL`;
        case 'isNotNull':
            return `${columnName} IS NOT NULL`;
        case 'eq':
            if (predicate.value === null) {
                return `${columnName} IS NULL`;
            }
            params.push(encodeColumnValue(column.type, predicate.value) as InValue);
            return `${columnName} = ?`;
        case 'ne':
            if (predicate.value === null) {
                return `${columnName} IS NOT NULL`;
            }
            params.push(encodeColumnValue(column.type, predicate.value) as InValue);
            return `${columnName} <> ?`;
        case 'in':
        case 'notIn': {
            const placeholders = predicate.value.map(() => '?').join(', ');
            for (const value of predicate.value) {
                params.push(encodeColumnValue(column.type, value) as InValue);
            }
            return `${columnName} ${predicate.operator === 'in' ? 'IN' : 'NOT IN'} (${placeholders})`;
        }
        case 'contains':
        case 'like': {
            // `\` is the LIKE escape character, matching `matchesLikePattern`.
            params.push(predicate.operator === 'contains' ? containsPattern(predicate.value) : predicate.value);
            return `${columnName} LIKE ? ESCAPE '\\'`;
        }
    }
}

/** Builds the `json_each` member predicate with JSON scalar type identity. */
function memberCondition(alias: string, value: string | number | boolean | null): { sql: string; params: InValue[] } {
    if (value === null) {
        return { sql: `${alias}."type" = 'null'`, params: [] };
    }
    if (typeof value === 'boolean') {
        return { sql: `${alias}."type" = '${value ? 'true' : 'false'}'`, params: [] };
    }
    if (typeof value === 'number') {
        return { sql: `${alias}."type" IN ('integer', 'real') AND ${alias}."value" = ?`, params: [value] };
    }
    return { sql: `${alias}."type" = 'text' AND ${alias}."value" = ?`, params: [value] };
}
