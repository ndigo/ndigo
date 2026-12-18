/**
 */
import '@tsmetadata/polyfill';
import { describe, test, expect } from 'vitest';
import { entity as entityDecorator, generatedColumn, primaryColumn, column, index, manyToOne } from '@ndigo/orm';
import { createTableStatements } from '../src/drizzle-data-source';
import {
    projectEntities,
    diffProjections,
    renderMigrationFile,
    renderSnapshot,
    readSnapshot,
    SNAPSHOT_PREDICATE,
} from '../src/schema-snapshot';
import type { SchemaSnapshot, TableProjection, ColumnProjection, SQLiteStorageType } from '../src/schema-snapshot';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;

@entity('snap_notes')
class SnapNote {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column({ type: 'varchar' })
    title!: string;

    @column()
    body: string = '';

    @column({ type: 'blob' })
    bytes: Uint8Array | undefined;

    @generatedColumn()
    @column()
    stamp: string | undefined;
}

/** A table projection with one column per given shape. */
function table(name: string, columns: ColumnProjection[], extra: Partial<TableProjection> = {}): SchemaSnapshot {
    return {
        predicate: SNAPSHOT_PREDICATE,
        tables: [{ name, columns, foreignKeys: [], indexes: [], ...extra }],
    };
}

function col(name: string, type: SQLiteStorageType = 'TEXT', extra: Partial<ColumnProjection> = {}): ColumnProjection {
    return { name, type, primaryKey: false, generated: false, nullable: false, unique: false, ...extra };
}

describe('projectEntities', () => {
    test('renders the same DDL predicate createTableStatements emits — byte-identical baseline', () => {
        const projection = projectEntities([SnapNote]);
        const delta = diffProjections(null, projection);
        expect(delta.statements).toEqual(createTableStatements([SnapNote]));
        expect(delta.description).toBe('create table "snap_notes"');
        expect(delta.unsupported).toEqual([]);
    });

    test('skips non-entity classes and empty tables', () => {
        expect(projectEntities([class NotAnEntity {}])).toEqual({ predicate: SNAPSHOT_PREDICATE, tables: [] });
    });

    test('projects a UNIQUE column and a single-column index', () => {
        @entity('snap_emails')
        class SnapEmail {
            @generatedColumn()
            @primaryColumn()
            id: number | undefined;

            @index('snap_emails_address_key')
            @column({ type: 'varchar', unique: true })
            address!: string;

            @index()
            @column()
            domain!: string;
        }

        const projection = projectEntities([SnapEmail]);
        const tableProjection = projection.tables[0];
        expect(tableProjection.columns.find((column) => column.name === 'address')).toMatchObject({ unique: true });
        expect(tableProjection.indexes).toEqual([
            { name: 'snap_emails_address_key', columns: ['address'] },
            { name: 'snap_emails_domain_idx', columns: ['domain'] },
        ]);

        const delta = diffProjections(null, projection);
        expect(delta.statements).toEqual([
            'CREATE TABLE IF NOT EXISTS "snap_emails" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT,\n  "address" TEXT NOT NULL UNIQUE,\n  "domain" TEXT NOT NULL\n)',
            'CREATE INDEX IF NOT EXISTS "snap_emails_address_key" ON "snap_emails" ("address")',
            'CREATE INDEX IF NOT EXISTS "snap_emails_domain_idx" ON "snap_emails" ("domain")',
        ]);
        expect(delta.description).toBe(
            'create table "snap_emails"; create index "snap_emails_address_key" on "snap_emails"; ' +
                'create index "snap_emails_domain_idx" on "snap_emails"'
        );
        expect(delta.statements).toEqual(createTableStatements([SnapEmail]));
    });

    test('projects the foreign key an owning relation implies', () => {
        @entity('snap_authors')
        class SnapAuthor {
            @generatedColumn()
            @primaryColumn()
            id: number | undefined;
        }

        @entity('snap_books')
        class SnapBook {
            @generatedColumn()
            @primaryColumn()
            id: number | undefined;

            @manyToOne(() => SnapAuthor, { joinColumn: 'authorId' })
            author: InstanceType<typeof SnapAuthor> | undefined;

            @column({ name: 'authorId', type: 'int', nullable: true })
            authorId: number | undefined;
        }

        const projection = projectEntities([SnapAuthor, SnapBook]);
        expect(projection.tables[1].foreignKeys).toEqual([
            { columns: ['authorId'], referencesTable: 'snap_authors', referencesColumns: ['id'] },
        ]);
        // A fresh database and the first migration build the same schema.
        expect(createTableStatements([SnapAuthor, SnapBook])).toEqual([
            'CREATE TABLE IF NOT EXISTS "snap_authors" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT\n)',
            'CREATE TABLE IF NOT EXISTS "snap_books" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT,\n  "authorId" INTEGER NULL,\n  FOREIGN KEY ("authorId") REFERENCES "snap_authors" ("id")\n)',
        ]);
    });

    test('skips the foreign key when the target is outside the projection run', () => {
        @entity('snap_solo')
        class SnapSolo {
            @generatedColumn()
            @primaryColumn()
            id: number | undefined;

            @manyToOne(() => SnapNote, { joinColumn: 'noteId' })
            note: SnapNote | undefined;

            @column({ name: 'noteId', type: 'int', nullable: true })
            noteId: number | undefined;
        }

        const projection = projectEntities([SnapSolo]);
        expect(projection.tables[0].foreignKeys).toEqual([]);
    });
});

describe('diffProjections', () => {
    test('emits ALTER ADD COLUMN for added nullable columns and keeps column order', () => {
        const before = table('t', [col('a')]);
        const after = table('t', [
            col('a'),
            col('b', 'TEXT', { nullable: true }),
            col('c', 'INTEGER', { nullable: true }),
        ]);
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([
            'ALTER TABLE "t" ADD COLUMN "b" TEXT NULL',
            'ALTER TABLE "t" ADD COLUMN "c" INTEGER NULL',
        ]);
        expect(delta.description).toBe('add column "b" to "t"; add column "c" to "t"');
        expect(delta.unsupported).toEqual([]);
    });

    test('emits ALTER DROP COLUMN for removed columns', () => {
        const delta = diffProjections(table('t', [col('a'), col('b')]), table('t', [col('a')]));
        expect(delta.statements).toEqual(['ALTER TABLE "t" DROP COLUMN "b"']);
        expect(delta.description).toBe('drop column "b" from "t"');
        expect(delta.drops).toEqual(['ALTER TABLE "t" DROP COLUMN "b"']);
    });

    test('reports a primary-key column drop as unsupported instead of emitting DROP COLUMN', () => {
        const before = table('t', [col('a'), col('pk', 'INTEGER', { primaryKey: true })]);
        const after = table('t', [col('a')]);
        const delta = diffProjections(before, after);

        expect(delta.statements).toEqual([]);
        expect(delta.drops).toEqual([]);
        expect(delta.unsupported.join(' ')).toContain('requires a table rebuild');
    });

    test('reports an indexed column drop as unsupported', () => {
        const before = table('t', [col('a'), col('b')], { indexes: [{ name: 'idx_b', columns: ['b'] }] });
        const after = table('t', [col('a')]);
        const delta = diffProjections(before, after);

        // The index itself is dropped first, but the column cannot be.
        expect(delta.statements).toEqual(['DROP INDEX IF EXISTS "idx_b"']);
        expect(delta.drops).toEqual([]);
        expect(delta.unsupported.join(' ')).toContain('"b"');
    });

    test('emits DROP TABLE IF EXISTS for removed tables and CREATE TABLE for added ones', () => {
        const before = table('gone', [col('a')]);
        const after = table('fresh', [col('a')]);
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([
            'CREATE TABLE IF NOT EXISTS "fresh" (\n  "a" TEXT NOT NULL\n)',
            'DROP TABLE IF EXISTS "gone"',
        ]);
    });

    test('an identical projection produces an empty delta', () => {
        const snapshot = table('t', [col('a')]);
        const delta = diffProjections(snapshot, snapshot);
        expect(delta.statements).toEqual([]);
        expect(delta.description).toBe('');
        expect(delta.unsupported).toEqual([]);
    });

    test('a new foreign key rides the ADD COLUMN of its new nullable join column', () => {
        const before = table('posts', [col('id', 'INTEGER', { primaryKey: true, generated: true })]);
        const after = table(
            'posts',
            [
                col('id', 'INTEGER', { primaryKey: true, generated: true }),
                col('authorId', 'INTEGER', { nullable: true }),
            ],
            { foreignKeys: [{ columns: ['authorId'], referencesTable: 'authors', referencesColumns: ['id'] }] }
        );
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([
            'ALTER TABLE "posts" ADD COLUMN "authorId" INTEGER NULL REFERENCES "authors" ("id")',
        ]);
        expect(delta.description).toBe('add column "authorId" to "posts"');
        expect(delta.unsupported).toEqual([]);
    });

    test('a new index creates; a removed index drops without entering the destructive gate', () => {
        const before = table('t', [col('a'), col('b')], { indexes: [{ name: 't_a_idx', columns: ['a'] }] });
        const after = table('t', [col('a'), col('b')], { indexes: [{ name: 't_b_idx', columns: ['b'] }] });
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([
            'CREATE INDEX IF NOT EXISTS "t_b_idx" ON "t" ("b")',
            'DROP INDEX IF EXISTS "t_a_idx"',
        ]);
        expect(delta.drops).toEqual([]);
        expect(delta.description).toBe('create index "t_b_idx" on "t"; drop index "t_a_idx"');
    });

    test('an index whose columns change is dropped and recreated under the same name', () => {
        const before = table('t', [col('a'), col('b')], { indexes: [{ name: 't_idx', columns: ['a'] }] });
        const after = table('t', [col('a'), col('b')], { indexes: [{ name: 't_idx', columns: ['b'] }] });
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([
            'DROP INDEX IF EXISTS "t_idx"',
            'CREATE INDEX IF NOT EXISTS "t_idx" ON "t" ("b")',
        ]);
        expect(delta.description).toBe('recreate index "t_idx" on "t"');
    });
});

describe('diffProjections fidelity ceiling', () => {
    test('a type change goes to unsupported, never into the migration silently', () => {
        const delta = diffProjections(table('t', [col('a', 'TEXT')]), table('t', [col('a', 'INTEGER')]));
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported).toHaveLength(1);
        expect(delta.unsupported[0]).toContain('hand-write');
    });

    test('a nullability change goes to unsupported', () => {
        const delta = diffProjections(table('t', [col('a')]), table('t', [col('a', 'TEXT', { nullable: true })]));
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported).toHaveLength(1);
        expect(delta.unsupported[0]).toContain('hand-write');
    });

    test('tightening a nullable column to NOT NULL names the column and two-step path', () => {
        const delta = diffProjections(table('t', [col('a', 'TEXT', { nullable: true })]), table('t', [col('a')]));
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('column "a" on "t" changed');
        expect(delta.unsupported[0]).toContain('two-step');
        expect(delta.unsupported[0]).toContain('nullable');
        expect(delta.unsupported[0]).toContain('backfill');
        expect(delta.unsupported[0]).toContain('rebuild NOT NULL');
    });

    test('an added primary-key column goes to unsupported (requires a rebuild)', () => {
        const before = table('t', [col('a')]);
        const after = table('t', [col('a'), col('id', 'INTEGER', { primaryKey: true, generated: true })]);
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('table rebuild');
    });

    test('a generated-flag change goes to unsupported', () => {
        const delta = diffProjections(
            table('t', [col('a')]),
            table('t', [col('a', 'TEXT', { generated: true, nullable: true })])
        );
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported).toHaveLength(1);
    });

    test('a UNIQUE-flag change on an existing column goes to unsupported (rebuild)', () => {
        const delta = diffProjections(table('t', [col('a')]), table('t', [col('a', 'TEXT', { unique: true })]));
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported).toHaveLength(1);
        expect(delta.unsupported[0]).toContain('changed');
    });

    test('an added UNIQUE column goes to unsupported (SQLite forbids UNIQUE on ADD COLUMN)', () => {
        const before = table('t', [col('a')]);
        const after = table('t', [col('a'), col('b', 'TEXT', { unique: true, nullable: true })]);
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('table rebuild');
    });

    test('an added NOT NULL column goes to unsupported and names the two-step path', () => {
        const before = table('t', [col('a')]);
        const after = table('t', [col('a'), col('b')]);
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('added NOT NULL column "b" on "t"');
        expect(delta.unsupported[0]).toContain('needs a DEFAULT value');
        expect(delta.unsupported[0]).toContain('two-step');
        expect(delta.unsupported[0]).toContain('nullable');
        expect(delta.unsupported[0]).toContain('backfill');
        expect(delta.unsupported[0]).toContain('rebuild NOT NULL');
    });

    test('a foreign key added on an existing column goes to unsupported (rebuild)', () => {
        const before = table('t', [col('authorId', 'INTEGER', { nullable: true })]);
        const after = table('t', [col('authorId', 'INTEGER', { nullable: true })], {
            foreignKeys: [{ columns: ['authorId'], referencesTable: 'authors', referencesColumns: ['id'] }],
        });
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('table rebuild');
    });

    test('a removed foreign key goes to unsupported (SQLite cannot drop a constraint)', () => {
        const before = table('t', [col('authorId', 'INTEGER', { nullable: true })], {
            foreignKeys: [{ columns: ['authorId'], referencesTable: 'authors', referencesColumns: ['id'] }],
        });
        const after = table('t', [col('authorId', 'INTEGER', { nullable: true })]);
        const delta = diffProjections(before, after);
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('cannot drop a constraint');
    });

    test('a retargeted foreign key goes to unsupported (rebuild)', () => {
        const foreignKey = { columns: ['authorId'], referencesTable: 'authors', referencesColumns: ['id'] };
        const retargeted = { columns: ['authorId'], referencesTable: 'users', referencesColumns: ['id'] };
        const delta = diffProjections(
            table('t', [col('authorId', 'INTEGER', { nullable: true })], { foreignKeys: [foreignKey] }),
            table('t', [col('authorId', 'INTEGER', { nullable: true })], { foreignKeys: [retargeted] })
        );
        expect(delta.statements).toEqual([]);
        expect(delta.unsupported[0]).toContain('changed target (authors → users)');
    });
});

describe('renderMigrationFile / snapshot I/O', () => {
    test('renders a versioned module with single-quoted literals (oxfmt-stable)', () => {
        const statement = 'ALTER TABLE "t" ADD COLUMN "c" TEXT NULL';
        const source = renderMigrationFile(7, 'add column "c" to "t"', [statement]);
        expect(source).toContain('version: 7,');
        expect(source).toContain(`description: 'add column "c" to "t"',`);
        expect(source).toContain(`            'ALTER TABLE "t" ADD COLUMN "c" TEXT NULL',`);
        expect(source).toContain('    up: (ctx) =>\n        ctx.batch([');
        expect(source).toContain('export default migration;');
    });

    test('content with single quotes falls back to a JSON literal', () => {
        const source = renderMigrationFile(8, "add 'quoted' value", ['INSERT INTO "t" VALUES (\'x\')']);
        expect(source).toContain('description: "add \'quoted\' value",');
        expect(source).toContain(`            "INSERT INTO \\"t\\" VALUES ('x')",`);
    });

    test('snapshot documents round-trip and are stable for the freshness gate', () => {
        const snapshot = table('t', [col('id', 'INTEGER', { primaryKey: true, generated: true })]);
        const source = renderSnapshot(snapshot);
        expect(source).toContain(`"predicate": ${SNAPSHOT_PREDICATE}`);
        expect(readSnapshot(source)).toEqual(snapshot);
    });

    test('a predicate-1 document upgrades in place (empty constraint defaults)', () => {
        const legacy =
            '{"predicate": 1, "tables": [{"name": "t", "columns": [{"name": "a", "type": "TEXT", "primaryKey": false, "generated": false, "nullable": false}]}]}';
        expect(readSnapshot(legacy)).toEqual(table('t', [col('a')]));
    });

    test('a newer or malformed predicate fails loud', () => {
        expect(() => readSnapshot(`{"predicate": ${SNAPSHOT_PREDICATE + 1}, "tables": []}`)).toThrow(
            /unsupported schema snapshot predicate/
        );
        expect(() => readSnapshot('{"predicate": 0, "tables": []}')).toThrow(/unsupported schema snapshot predicate/);
        expect(() => readSnapshot('{"predicate": "2", "tables": []}')).toThrow(/unsupported schema snapshot predicate/);
    });
});
