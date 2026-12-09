/**
 * Committed schema snapshot + generation.
 *
 * `projectEntities` renders entity metadata into a normalized, committed
 * projection (`db/schema.json`): columns (storage types, PK/generated,
 * nullability, UNIQUE), the foreign keys owning relations imply (a
 * `many-to-one`/`one-to-one` `joinColumn` referencing the target's primary
 * key, only when the target table is part of the same projection run), and
 * the `@index` definitions. `diffProjections` compares a committed projection
 * against the current one and renders the SQL delta for a versioned
 * migration.
 *
 * The predicate is the fidelity ceiling. Predicate 2 expresses what SQLite
 * can evolve in place or build inline: UNIQUE, single-column indexes, and FK
 * DDL. Defaults, CHECK constraints, and composite indexes remain hand-written
 * SQL (a CHECK needs a validated arbitrary-expression channel that metadata
 * does not offer), and SQLite itself cannot `ALTER` several
 * things — a NOT NULL added column needs a default, UNIQUE cannot ride
 * `ADD COLUMN`, and constraints cannot be dropped — so those report
 * unsupported rather than emitting broken SQL. Growing the metadata later
 * must bump `predicate` again: committed snapshots keep upgrading in place
 * (older predicates normalize up) so the freshness gate fails on any real
 * difference instead of silently diverging.
 */
import { createHash } from 'node:crypto';
import { IllegalStateError } from '@ndigo/core';
import type { Constructable } from '@ndigo/core';
import { getEntityMetadata, isEntity, type EntityMetadata, type RelationDefinition } from '@ndigo/orm';
import { primaryKeyStorageType, sqliteTypeForColumnType } from './_column-types';

/** The projection format version — bump when the metadata predicate grows. */
export const SNAPSHOT_PREDICATE = 2;

/** SQLite storage classes the metadata → SQL mapping can emit. */
export type SQLiteStorageType = 'INTEGER' | 'REAL' | 'NUMERIC' | 'BLOB' | 'TEXT';

/**
 * One column as the DDL predicate models it. `nullable` is the resolved
 * nullability (`createTableStatements` semantics: explicit `nullable: true`
 * or a non-PK generated column, which `persist()` skips while undefined).
 *
 * @example
 * ```ts
 * const value = {} as ColumnProjection;
 * ```
 */
export interface ColumnProjection {
    /** The column name. */
    name: string;
    /** The SQLite storage class. */
    type: SQLiteStorageType;
    /** Whether the column is the primary key. */
    primaryKey: boolean;
    /** Whether the column is generated. */
    generated: boolean;
    /** Whether the column allows nulls. */
    nullable: boolean;
    /** Whether the column carries a UNIQUE constraint. */
    unique: boolean;
}

/**
 * One foreign key the owning-side relation metadata implies: the local
 * column(s) referencing the target table's primary key. Inverse relations
 * (`one-to-many`) carry no FK on this table; many-to-many has no join-table
 * implementation yet.
 *
 * @example
 * ```ts
 * const value = {} as ForeignKeyProjection;
 * ```
 */
export interface ForeignKeyProjection {
    /** The local column(s) that reference the target. */
    columns: string[];
    /** The referenced table. */
    referencesTable: string;
    /** The referenced column(s) — the target's primary key. */
    referencesColumns: string[];
}

/**
 * One `@index` definition as the projection records it. Predicate 2 covers
 * single-column indexes, so `columns` holds one entry; the array shape keeps
 * a composite-index growth from changing the format again.
 *
 * @example
 * ```ts
 * const value = {} as IndexProjection;
 * ```
 */
export interface IndexProjection {
    /** The validated index name (schema-global in SQLite). */
    name: string;
    /** The covered columns. */
    columns: string[];
}

/** One table's projection. */
export interface TableProjection {
    /** The table name. */
    name: string;
    /** The table's columns. */
    columns: ColumnProjection[];
    /** The foreign keys the owning relations imply, in relation order. */
    foreignKeys: ForeignKeyProjection[];
    /** The `@index` definitions, in declaration order. */
    indexes: IndexProjection[];
}

/** The committed, normalized metadata projection (`db/schema.json`). */
export interface SchemaSnapshot {
    /** The snapshot predicate version and capabilities. */
    predicate: typeof SNAPSHOT_PREDICATE;
    /** The projected tables. */
    tables: TableProjection[];
}

/** The delta between two projections, as rendered for a migration. */
export interface ProjectionDelta {
    /** SQL statements for the migration body (table creates first, then column changes, then drops). */
    statements: string[];
    /** Human summary used as the migration description, e.g. `create table "notes"; drop column "old" from "notes"`. */
    description: string;
    /** Changes the predicate cannot express (type/nullability/PK changes, added PK columns) — hand-written SQL required. */
    unsupported: string[];
    /**
     * The drop statements among {@link ProjectionDelta.statements} (also
     * listed there) — the destructive subset a generator may want to gate
     * behind explicit operator acknowledgment before emitting.
     * Empty when the delta contains no drops.
     */
    drops: string[];
}

/** A projected table with its source metadata, for the FK resolution pass. */
interface ProjectedTable {
    meta: EntityMetadata;
    table: TableProjection;
}

/**
 * Projects entity classes into the snapshot shape. Tables with no columns
 * contribute nothing (`createTableStatements` renders exactly this
 * projection); column order is the metadata declaration order. Foreign keys
 * are emitted for owning relations (`many-to-one`/`one-to-one` with a
 * declared `joinColumn`) whose target entity is part of the same projection
 * run — an FK referencing a table the run does not project would not
 * reproduce.
 *
 * @param entities - The entity classes declared with `@ndigo/orm` decorators.
 * @returns The metadata projection.
 *
 * @example
 * ```ts
 * projectEntities();
 * ```
 */
export function projectEntities(entities: Constructable[]): SchemaSnapshot {
    const projected: ProjectedTable[] = [];
    for (const entityClass of entities) {
        if (!isEntity(entityClass)) continue;
        const meta = getEntityMetadata(entityClass);
        const columns: ColumnProjection[] = [];
        for (const col of meta.columns) {
            const isPrimaryKey = col.fieldName === meta.primaryColumn;
            const isGenerated = meta.generatedColumns.includes(col.fieldName);
            const type = isPrimaryKey
                ? primaryKeyStorageType(col.type, isGenerated)
                : sqliteTypeForColumnType(col.type);
            const nullable = col.nullable === true || (!isPrimaryKey && isGenerated);
            columns.push({
                name: col.columnName,
                type,
                primaryKey: isPrimaryKey,
                generated: isGenerated,
                nullable,
                unique: col.unique === true,
            });
        }
        if (columns.length === 0) {
            continue;
        }
        const table: TableProjection = { name: meta.entityName, columns, foreignKeys: [], indexes: [] };
        for (const index of meta.indexes) {
            table.indexes.push({ name: index.name, columns: [index.columnName] });
        }
        projected.push({ meta, table });
    }

    // FKs resolve in a second pass: an owning relation only yields an FK when
    // its target table is part of this projection run.
    const tableNames = new Set(projected.map(({ table }) => table.name));
    for (const { meta, table } of projected) {
        for (const relation of meta.relations) {
            const foreignKey = foreignKeyForRelation(relation, meta, tableNames);
            if (foreignKey !== undefined) {
                table.foreignKeys.push(foreignKey);
            }
        }
    }

    return { predicate: SNAPSHOT_PREDICATE, tables: projected.map(({ table }) => table) };
}

/**
 * Derives the FK projection one owning-side relation implies, or `undefined`
 * when the relation carries no local DDL: inverse kinds, a `joinColumn` that
 * is not a declared column (the relation fails loud at use time), a target
 * outside the projection run, or a target without a primary key.
 *
 * @param relation - The relation metadata.
 * @param meta - The owning entity's metadata.
 * @param tableNames - The table names this projection run covers.
 * @returns The FK projection, or `undefined`.
 */
function foreignKeyForRelation(
    relation: RelationDefinition,
    meta: EntityMetadata,
    tableNames: ReadonlySet<string>
): ForeignKeyProjection | undefined {
    if ((relation.kind !== 'many-to-one' && relation.kind !== 'one-to-one') || relation.joinColumn === undefined) {
        return undefined;
    }
    const joinColumn = meta.columns.find((column) => column.fieldName === relation.joinColumn);
    if (joinColumn === undefined) {
        return undefined;
    }
    const target = relation.targetEntity();
    if (!isEntity(target)) {
        return undefined;
    }
    const targetMeta = getEntityMetadata(target);
    if (!tableNames.has(targetMeta.entityName) || targetMeta.primaryColumn === '') {
        return undefined;
    }
    const targetPrimary = targetMeta.columns.find((column) => column.fieldName === targetMeta.primaryColumn);
    if (targetPrimary === undefined) {
        return undefined;
    }
    return {
        columns: [joinColumn.columnName],
        referencesTable: targetMeta.entityName,
        referencesColumns: [targetPrimary.columnName],
    };
}

/**
 * Renders a table's `CREATE TABLE` statement from its projection — the single
 * source of truth for metadata → DDL (fresh-DB auto-init and baseline
 * migrations both consume it through {@link createTableStatements}). UNIQUE
 * rides the column fragment (never on primary keys — they are implicitly
 * unique), and owning-side FKs append inline `FOREIGN KEY` fragments.
 *
 * @param table - The table projection.
 * @returns The `CREATE TABLE IF NOT EXISTS` statement.
 */
function renderCreateTable(table: TableProjection): string {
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
function renderForeignKey(foreignKey: ForeignKeyProjection): string {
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
function renderIndexStatement(tableName: string, index: IndexProjection): string {
    const columns = index.columns.map((name) => `"${name}"`).join(', ');
    return `CREATE INDEX IF NOT EXISTS "${index.name}" ON "${tableName}" (${columns})`;
}

/**
 * Diffs a committed projection against the current one and renders the SQL
 * delta. A `null` `before` (no committed snapshot yet) renders every table
 * as a create plus its index statements. On existing tables:
 *
 * - added nullable columns render `ALTER TABLE … ADD COLUMN` (carrying the
 *   `REFERENCES` clause when a new owning relation declares exactly that
 *   column — the one constraint SQLite permits on `ADD COLUMN`);
 * - added primary-key, UNIQUE, or NOT NULL columns report unsupported
 *   (SQLite cannot add them in place — NOT NULL needs a default the
 *   operator must choose for the backfill);
 * - column type/nullability/PK/generated/UNIQUE changes report unsupported;
 * - foreign keys added on an existing column, removed, or retargeted report
 *   unsupported (SQLite cannot `ALTER` a constraint — rebuild);
 * - indexes render `CREATE INDEX` / `DROP INDEX` (an index holds no data, so
 *   an index drop is not listed in `drops`, the destructive subset).
 *
 * @param before - The committed projection, or `null` when none exists.
 * @param after - The current projection (from `projectEntities`).
 * @returns The rendered delta.
 *
 * @example
 * ```ts
 * diffProjections();
 * ```
 */
export function diffProjections(before: SchemaSnapshot | null, after: SchemaSnapshot): ProjectionDelta {
    const statements: string[] = [];
    const unsupported: string[] = [];
    const drops: string[] = [];
    const summary: string[] = [];

    if (before === null) {
        for (const table of after.tables) {
            statements.push(renderCreateTable(table));
            summary.push(`create table "${table.name}"`);
            for (const index of table.indexes) {
                statements.push(renderIndexStatement(table.name, index));
                summary.push(`create index "${index.name}" on "${table.name}"`);
            }
        }
        return { statements, description: summary.join('; '), unsupported, drops };
    }

    const beforeTables = new Map(before.tables.map((table) => [table.name, table] as const));
    for (const table of after.tables) {
        const prev = beforeTables.get(table.name);
        if (prev === undefined) {
            statements.push(renderCreateTable(table));
            summary.push(`create table "${table.name}"`);
            for (const index of table.indexes) {
                statements.push(renderIndexStatement(table.name, index));
                summary.push(`create index "${index.name}" on "${table.name}"`);
            }
            continue;
        }
        diffExistingTable(prev, table, statements, summary, unsupported, drops);
    }

    const currentTables = new Set(after.tables.map((table) => table.name));
    for (const table of before.tables) {
        if (!currentTables.has(table.name)) {
            const statement = `DROP TABLE IF EXISTS "${table.name}"`;
            statements.push(statement);
            drops.push(statement);
            summary.push(`drop table "${table.name}"`);
        }
    }

    return { statements, description: summary.join('; '), unsupported, drops };
}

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
function diffExistingTable(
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
                        'hand-write this migration'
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
            unsupported.push(
                `column "${column.name}" on "${table.name}" changed ` +
                    `(${prevColumn.type}/${prevColumn.nullable}/${prevColumn.primaryKey}/${prevColumn.generated}/${prevColumn.unique} → ` +
                    `${column.type}/${column.nullable}/${column.primaryKey}/${column.generated}/${column.unique}) — hand-write this migration`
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
    for (const prevColumn of prev.columns) {
        if (!currentNames.has(prevColumn.name)) {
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
 * {@link diffProjections} as unsupported), so PKs do not appear here.
 *
 * @param column - The column projection.
 * @returns The `"name" TYPE NULL|NOT NULL` fragment.
 */
function renderColumn(column: ColumnProjection): string {
    return `"${column.name}" ${column.type} ${column.nullable ? 'NULL' : 'NOT NULL'}`;
}

/**
 * Renders a versioned migration module (`db/migrations/<NNNN>-<slug>.ts`) —
 * the artifact `ndigo db generate` commits. The module embeds its statement
 * list (so `migrator.plan()` can preview it) and the body's semantic
 * checksum (`sha256(statements.join('\n'))`, so the runner can detect a
 * post-apply edit). Statements and the description are emitted as
 * single-quoted literals when the content contains no single quote (the
 * oxfmt-stable form — the freshness gate regenerates and diffs, so the
 * emitter must survive `oxfmt --check` byte-identically); content with
 * single quotes falls back to JSON double-quoted literals.
 *
 * @param version - The migration version (next after the committed highest).
 * @param description - Human summary (from `diffProjections`).
 * @param statements - The migration body's SQL statements.
 * @returns The migration module source.
 *
 * @example
 * ```ts
 * renderMigrationFile();
 * ```
 */
export function renderMigrationFile(version: number, description: string, statements: string[]): string {
    const body = statements.map((statement) => `            ${quote(statement)},`).join('\n');
    const declared = statements.map((statement) => `        ${quote(statement)},`).join('\n');
    return (
        '// Generated by `ndigo db generate` — commit this file; the runner applies it in version order.\n' +
        "import type { Migration } from '@ndigo/orm-drizzle';\n" +
        '\n' +
        'const migration: Migration = {\n' +
        `    version: ${version},\n` +
        `    description: ${quote(description)},\n` +
        `    checksum: ${quote(migrationChecksum(statements))},\n` +
        '    statements: [\n' +
        `${declared}\n` +
        '    ],\n' +
        '    up: (ctx) =>\n' +
        '        ctx.batch([\n' +
        `${body}\n` +
        '        ]),\n' +
        '};\n' +
        '\n' +
        'export default migration;\n'
    );
}

/**
 * The semantic identity of a generated migration body: a hex SHA-256 over
 * the newline-joined statement text. The runner records it in the journal at
 * apply time and fails a later run whose source declares a different value —
 * reformatting the file changes nothing (statements are compared, not
 * bytes); editing a statement after the migration applied is drift.
 *
 * @param statements - The migration's SQL statements.
 * @returns The hex checksum.
 *
 * @example
 * ```ts
 * import { createHash } from 'node:crypto';
 *
 * const checksum = createHash('sha256').update('SELECT 1').digest('hex');
 * ```
 */
function migrationChecksum(statements: readonly string[]): string {
    return createHash('sha256').update(statements.join('\n')).digest('hex');
}

/**
 * Single-quoted when the content has no single quote (SQL statements quote
 * identifiers with double quotes), else a JSON double-quoted literal.
 * Escaping is JSON's on both forms (`\n`, `\\`, `\"` as needed) — single
 * quotes never span physical lines.
 *
 * @param value - The string to embed.
 * @returns The literal, oxfmt-stable.
 */
function quote(value: string): string {
    const json = JSON.stringify(value);
    if (value.includes("'")) return json;
    return `'${json.slice(1, -1).replace(/\\"/g, '"')}'`;
}

/**
 * Renders the committed snapshot document (`db/schema.json`). Key order is
 * stable so regeneration is byte-identical for the freshness gate.
 *
 * @param snapshot - The projection.
 * @returns The pretty-printed JSON document.
 *
 * @example
 * ```ts
 * renderSnapshot();
 * ```
 */
export function renderSnapshot(snapshot: SchemaSnapshot): string {
    return `${JSON.stringify(snapshot, null, 2)}\n`;
}

/**
 * Parses a committed snapshot document. Older predicates normalize up —
 * predicate 1 documents gain the predicate-2 fields' empty defaults — so a
 * predicate bump upgrades committed snapshots in place: the next diff sees
 * only the constraints the metadata actually grew, instead of forcing every
 * consumer to hand-recreate its snapshot. Newer or unknown predicates fail
 * loud: a metadata growth that changes the projection must bump the format,
 * not silently diverge.
 *
 * @param source - The snapshot document from `renderSnapshot`.
 * @returns The parsed snapshot, normalized to the current predicate.
 *
 * @example
 * ```ts
 * readSnapshot();
 * ```
 */
export function readSnapshot(source: string): SchemaSnapshot {
    const parsed = JSON.parse(source) as { predicate?: unknown; tables?: unknown };
    if (
        typeof parsed.predicate !== 'number' ||
        !Number.isInteger(parsed.predicate) ||
        parsed.predicate < 1 ||
        parsed.predicate > SNAPSHOT_PREDICATE
    ) {
        throw new IllegalStateError(
            `readSnapshot: unsupported schema snapshot predicate ${JSON.stringify(parsed.predicate)} — ` +
                `expected 1..${SNAPSHOT_PREDICATE}; regenerate with the current framework`
        );
    }
    if (parsed.predicate === SNAPSHOT_PREDICATE) {
        return parsed as SchemaSnapshot;
    }
    const tables = (parsed.tables as TableProjection[] | undefined) ?? [];
    return {
        predicate: SNAPSHOT_PREDICATE,
        tables: tables.map((table) => ({
            name: table.name,
            columns: table.columns.map((column) => ({ ...column, unique: false })),
            foreignKeys: [],
            indexes: [],
        })),
    };
}
