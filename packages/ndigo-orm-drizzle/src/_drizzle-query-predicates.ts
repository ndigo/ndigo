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
import type { JSONScalar, QueryPredicate } from '@ndigo/orm';
import { encodeColumnValue } from './_drizzle-column-codec';

/**
 * Builds an SQL `WHERE` fragment and its bind parameters for validated
 * predicates, combined with AND.
 *
 * JSON array predicates test array members (malformed or non-array values are
 * treated as non-matching instead of raising `malformed JSON`); scalar
 * predicates render plain SQL (`=`, `<>`, `IS NULL`, `IS NOT NULL`, `IN`,
 * `NOT IN`) with operands encoded like column writes (dates as ISO text).
 * `eq`/`ne` with a `null` operand render `IS NULL`/`IS NOT NULL` because SQL
 * `= NULL` never matches.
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

    const clauses: string[] = [];
    const params: InValue[] = [];
    predicates.forEach((predicate, index) => {
        const column = columnByField.get(predicate.property) as ColumnDefinition;
        const columnName = `"${column.columnName}"`;
        switch (predicate.operator) {
            case 'jsonArrayContains': {
                const alias = `"e${index}"`;
                const member = memberCondition(alias, predicate.value);
                params.push(...member.params);
                clauses.push(
                    `CASE WHEN json_valid(${columnName}) THEN ` +
                        `CASE WHEN json_type(${columnName}) = 'array' THEN ` +
                        `EXISTS (SELECT 1 FROM json_each(${columnName}) AS ${alias} WHERE ${member.sql}) ` +
                        `ELSE 0 END ELSE 0 END`
                );
                return;
            }
            case 'isNull':
                clauses.push(`${columnName} IS NULL`);
                return;
            case 'isNotNull':
                clauses.push(`${columnName} IS NOT NULL`);
                return;
            case 'eq':
                if (predicate.value === null) {
                    clauses.push(`${columnName} IS NULL`);
                    return;
                }
                clauses.push(`${columnName} = ?`);
                params.push(encodeColumnValue(column.type, predicate.value) as InValue);
                return;
            case 'ne':
                if (predicate.value === null) {
                    clauses.push(`${columnName} IS NOT NULL`);
                    return;
                }
                clauses.push(`${columnName} <> ?`);
                params.push(encodeColumnValue(column.type, predicate.value) as InValue);
                return;
            case 'in':
            case 'notIn': {
                const placeholders = predicate.value.map(() => '?').join(', ');
                clauses.push(`${columnName} ${predicate.operator === 'in' ? 'IN' : 'NOT IN'} (${placeholders})`);
                for (const value of predicate.value) {
                    params.push(encodeColumnValue(column.type, value) as InValue);
                }
                return;
            }
        }
    });

    return { sql: ` WHERE ${clauses.join(' AND ')}`, params };
}

/** Builds the `json_each` member predicate with JSON scalar type identity. */
function memberCondition(alias: string, value: JSONScalar): { sql: string; params: InValue[] } {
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
