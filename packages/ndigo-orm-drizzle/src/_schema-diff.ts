/**
 * The per-table diff of a committed schema projection against the current
 * one: columns, foreign keys, and indexes, rendered into the migration
 * delta's accumulator channels.
 */
import { renderIndexStatement } from './_schema-ddl';
import type { ColumnProjection, ForeignKeyProjection, TableProjection } from './schema-snapshot';

/**
 * Diffs one existing table's columns, foreign keys, and indexes into the
 * accumulating delta channels.
 *
 * @param prev - The committed table projection.
 * @param table - The current table projection.
 * @param statements - The migration body accumulator.
 * @param summary - The human summary accumulator.
 * @param unsupported - The inexpressible-change accumulator.
 * @param drops - The destructive-statement accumulator.
 */
export function diffExistingTable(
    prev: TableProjection,
    table: TableProjection,
    statements: string[],
    summary: string[],
    unsupported: string[],
    drops: string[]
): void {
    const beforeColumns = new Map(prev.columns.map((column) => [column.name, column] as const));
    const prevForeignKeys = new Map(prev.foreignKeys.map((foreignKey) => [keyOf(foreignKey), foreignKey] as const));
    const currentForeignKeyKeys = new Set(table.foreignKeys.map(keyOf));

    // Foreign keys the current projection adds, keyed by local column so a
    // newly added join column can carry its REFERENCES clause in one
    // statement.
    const addedForeignKeys = new Map<string, ForeignKeyProjection>();
    for (const foreignKey of table.foreignKeys) {
        const key = keyOf(foreignKey);
        const prevForeignKey = prevForeignKeys.get(key);
        if (prevForeignKey === undefined) {
            addedForeignKeys.set(key, foreignKey);
        } else if (
            prevForeignKey.referencesTable !== foreignKey.referencesTable ||
            prevForeignKey.referencesColumns.join(',') !== foreignKey.referencesColumns.join(',')
        ) {
            unsupported.push(
                `foreign key (${foreignKey.columns.map((name) => `"${name}"`).join(', ')}) on "${table.name}" ` +
                    `changed target (${prevForeignKey.referencesTable} → ${foreignKey.referencesTable}) — ` +
                    'hand-write this migration'
            );
        }
    }
    for (const [key, prevForeignKey] of prevForeignKeys) {
        if (!currentForeignKeyKeys.has(key)) {
            unsupported.push(
                `foreign key (${prevForeignKey.columns.map((name) => `"${name}"`).join(', ')}) on "${table.name}" ` +
                    'was removed — SQLite cannot drop a constraint; requires a table rebuild'
            );
        }
    }

    for (const column of table.columns) {
        const prevColumn = beforeColumns.get(column.name);
        if (prevColumn === undefined) {
            if (column.primaryKey) {
                unsupported.push(
                    `added primary-key column "${column.name}" on "${table.name}" requires a table rebuild`
                );
                continue;
            }
            if (column.unique) {
                // SQLite forbids a UNIQUE constraint on an added column.
                unsupported.push(`added UNIQUE column "${column.name}" on "${table.name}" requires a table rebuild`);
                continue;
            }
            if (!column.nullable) {
                // SQLite forbids adding a NOT NULL column without a DEFAULT;
                // the backfill value is an operator decision.
                unsupported.push(
                    `added NOT NULL column "${column.name}" on "${table.name}" needs a DEFAULT value — ` +
                        'use the two-step migration (add nullable, backfill, rebuild NOT NULL) or hand-write ' +
                        'this migration'
                );
                continue;
            }
            const foreignKey = addedForeignKeys.get(column.name);
            if (foreignKey !== undefined) {
                addedForeignKeys.delete(column.name);
            }
            const references = foreignKey === undefined ? '' : ` REFERENCES ${renderReferences(foreignKey)}`;
            statements.push(`ALTER TABLE "${table.name}" ADD COLUMN ${renderColumn(column)}${references}`);
            summary.push(`add column "${column.name}" to "${table.name}"`);
        } else if (
            prevColumn.type !== column.type ||
            prevColumn.nullable !== column.nullable ||
            prevColumn.primaryKey !== column.primaryKey ||
            prevColumn.generated !== column.generated ||
            prevColumn.unique !== column.unique
        ) {
            const tighteningNotNull = prevColumn.nullable && !column.nullable;
            unsupported.push(
                `column "${column.name}" on "${table.name}" changed ` +
                    `(${prevColumn.type}/${prevColumn.nullable}/${prevColumn.primaryKey}/${prevColumn.generated}/${prevColumn.unique} → ` +
                    `${column.type}/${column.nullable}/${column.primaryKey}/${column.generated}/${column.unique}) — ` +
                    (tighteningNotNull
                        ? 'SQLite cannot tighten nullability in place; use the two-step migration (add nullable, ' +
                          'backfill, rebuild NOT NULL) or hand-write the table-rebuild migration'
                        : 'hand-write this migration')
            );
        }
    }

    // A foreign key whose join column already existed cannot ride an
    // ADD COLUMN — SQLite cannot add a constraint to an existing column.
    for (const foreignKey of addedForeignKeys.values()) {
        unsupported.push(
            `added foreign key (${foreignKey.columns.map((name) => `"${name}"`).join(', ')}) on "${table.name}" ` +
                'requires a table rebuild'
        );
    }

    const beforeIndexes = new Map(prev.indexes.map((index) => [index.name, index] as const));
    for (const index of table.indexes) {
        const prevIndex = beforeIndexes.get(index.name);
        if (prevIndex === undefined) {
            statements.push(renderIndexStatement(table.name, index));
            summary.push(`create index "${index.name}" on "${table.name}"`);
        } else if (prevIndex.columns.join(',') !== index.columns.join(',')) {
            statements.push(`DROP INDEX IF EXISTS "${index.name}"`);
            statements.push(renderIndexStatement(table.name, index));
            summary.push(`recreate index "${index.name}" on "${table.name}"`);
        }
    }
    const currentIndexNames = new Set(table.indexes.map((index) => index.name));
    for (const index of prev.indexes) {
        if (!currentIndexNames.has(index.name)) {
            statements.push(`DROP INDEX IF EXISTS "${index.name}"`);
            summary.push(`drop index "${index.name}"`);
        }
    }

    const currentNames = new Set(table.columns.map((column) => column.name));
    // SQLite refuses DROP COLUMN for a PK/UNIQUE column, an indexed column, or
    // one a foreign key references; emitting it would produce a migration that
    // fails at apply time instead of an unsupported report.
    const indexedColumns = new Set(prev.indexes.flatMap((index) => index.columns));
    const foreignKeyColumns = new Set(prev.foreignKeys.flatMap((foreignKey) => foreignKey.columns));
    for (const prevColumn of prev.columns) {
        if (!currentNames.has(prevColumn.name)) {
            if (
                prevColumn.primaryKey ||
                prevColumn.unique ||
                indexedColumns.has(prevColumn.name) ||
                foreignKeyColumns.has(prevColumn.name)
            ) {
                unsupported.push(
                    `dropped column "${prevColumn.name}" on "${table.name}" is a primary key, unique, ` +
                        'indexed, or foreign-key column and requires a table rebuild'
                );
                continue;
            }
            const statement = `ALTER TABLE "${table.name}" DROP COLUMN "${prevColumn.name}"`;
            statements.push(statement);
            drops.push(statement);
            summary.push(`drop column "${prevColumn.name}" from "${table.name}"`);
        }
    }
}

/**
 * The FK identity within a table: its local column list. Two projections
 * with the same local columns are the same FK; the target comparison happens
 * separately so a retarget reports as a change.
 *
 * @param foreignKey - The FK projection.
 * @returns The local-column identity key.
 */
function keyOf(foreignKey: ForeignKeyProjection): string {
    return foreignKey.columns.join(',');
}

/**
 * Renders the `REFERENCES` fragment of an FK projection (the inline form an
 * `ADD COLUMN` statement carries).
 *
 * @param foreignKey - The FK projection.
 * @returns The `REFERENCES "table" ("column")` fragment.
 */
function renderReferences(foreignKey: ForeignKeyProjection): string {
    const target = foreignKey.referencesColumns.map((name) => `"${name}"`).join(', ');
    return `"${foreignKey.referencesTable}" (${target})`;
}

/**
 * The `CREATE TABLE` column fragment, mirroring `createTableStatements`.
 * Included columns are never primary keys (those go through
 * `diffProjections` as unsupported), so PKs do not appear here.
 *
 * @param column - The column projection.
 * @returns The `"name" TYPE NULL|NOT NULL` fragment.
 */
function renderColumn(column: ColumnProjection): string {
    return `"${column.name}" ${column.type} ${column.nullable ? 'NULL' : 'NOT NULL'}`;
}
