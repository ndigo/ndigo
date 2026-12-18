/**
 * SQL generation for typed JSON-column predicates against libSQL/SQLite.
 *
 * Predicates are validated by `validateQueryPredicates` before reaching this
 * module: target columns are declared `json` columns and operands are JSON
 * scalars, so identifiers are quoted allowlisted columns and operands bind as
 * parameters.
 */
import type { InValue } from '@libsql/client';
import type { JSONScalar, QueryPredicate } from '@ndigo/orm';

/**
 * Builds an SQL `WHERE` fragment and its bind parameters for validated JSON
 * array-member predicates, combined with AND. Malformed or non-array column
 * values are treated as non-matching instead of raising `malformed JSON`.
 *
 * @param predicates - Validated predicates from a page request.
 * @param columnNameByField - Map of entity field names to declared SQL column names.
 * @returns The `WHERE` fragment (leading space, or empty) and bind parameters.
 */
export function jsonPredicateWhere(
    predicates: QueryPredicate[],
    columnNameByField: Map<string, string>
): { sql: string; params: InValue[] } {
    if (predicates.length === 0) {
        return { sql: '', params: [] };
    }

    const clauses: string[] = [];
    const params: InValue[] = [];
    predicates.forEach((predicate, index) => {
        const columnName = columnNameByField.get(predicate.property) as string;
        const column = `"${columnName}"`;
        const alias = `"e${index}"`;
        const member = memberCondition(alias, predicate.value);
        params.push(...member.params);
        clauses.push(
            `CASE WHEN json_valid(${column}) THEN ` +
                `CASE WHEN json_type(${column}) = 'array' THEN ` +
                `EXISTS (SELECT 1 FROM json_each(${column}) AS ${alias} WHERE ${member.sql}) ` +
                `ELSE 0 END ELSE 0 END`
        );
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
