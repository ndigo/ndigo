/**
 * DDL fragment rendering for schema projections: table creation, foreign
 * keys, and indexes.
 */
import type { ForeignKeyProjection, IndexProjection, TableProjection } from './schema-snapshot';

/**
 * Renders a table's `CREATE TABLE` statement from its projection — the single
 * source of truth for metadata → DDL (fresh-DB auto-init and baseline
 * migrations both consume it through `createTableStatements`). UNIQUE rides
 * the column fragment (never on primary keys — they are implicitly unique),
 * and owning-side FKs append inline `FOREIGN KEY` fragments.
 *
 * @param table - The table projection.
 * @returns The `CREATE TABLE IF NOT EXISTS` statement.
 */
export function renderCreateTable(table: TableProjection): string {
    const lines = table.columns.map((column) => {
        const parts: string[] = [`"${column.name}"`, column.type];
        if (column.primaryKey) {
            parts.push('PRIMARY KEY');
            if (column.generated && column.type === 'INTEGER') {
                parts.push('AUTOINCREMENT');
            }
        }
        if (!column.primaryKey) {
            // createTableStatements leaves the nullability off primary keys.
            parts.push(column.nullable ? 'NULL' : 'NOT NULL');
        }
        if (column.unique && !column.primaryKey) {
            parts.push('UNIQUE');
        }
        return parts.join(' ');
    });
    for (const foreignKey of table.foreignKeys) {
        lines.push(renderForeignKey(foreignKey));
    }
    return `CREATE TABLE IF NOT EXISTS "${table.name}" (\n  ${lines.join(',\n  ')}\n)`;
}

/**
 * Renders the inline `FOREIGN KEY` fragment for one FK projection.
 *
 * @param foreignKey - The FK projection.
 * @returns The `FOREIGN KEY (…) REFERENCES … (…)` fragment.
 */
export function renderForeignKey(foreignKey: ForeignKeyProjection): string {
    const local = foreignKey.columns.map((name) => `"${name}"`).join(', ');
    const target = foreignKey.referencesColumns.map((name) => `"${name}"`).join(', ');
    return `FOREIGN KEY (${local}) REFERENCES "${foreignKey.referencesTable}" (${target})`;
}

/**
 * Renders a single-column `CREATE INDEX` statement from one index projection.
 *
 * @param tableName - The owning table.
 * @param index - The index projection.
 * @returns The `CREATE INDEX IF NOT EXISTS` statement.
 */
export function renderIndexStatement(tableName: string, index: IndexProjection): string {
    const columns = index.columns.map((name) => `"${name}"`).join(', ');
    return `CREATE INDEX IF NOT EXISTS "${index.name}" ON "${tableName}" (${columns})`;
}
