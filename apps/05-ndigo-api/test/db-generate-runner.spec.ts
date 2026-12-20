/**
 * The `ndigo db generate` IO shell: a refused delta writes nothing (the
 * committed snapshot stays byte-identical and no migration file appears),
 * while an acknowledged unexpressible change advances only the snapshot with
 * a warning (issue #1098 / REV-002).
 */
import '@tsmetadata/polyfill';
import { describe, test, expect, afterEach } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { column, entity, generatedColumn, primaryColumn } from '@ndigo/orm';
import { projectEntities, renderSnapshot } from '@ndigo/orm-drizzle';
import { GenerationBlockedError } from '../src/db-generate-plan';
import { runDBGenerate } from '../src/db-generate-runner';

@entity('generate_runner_notes')
class RunnerNoteV1 {
    @generatedColumn()
    @primaryColumn()
    id!: number;

    @column({ name: 'title', type: 'varchar' })
    title!: string;
}

@entity('generate_runner_notes')
class RunnerNoteV2 {
    @generatedColumn()
    @primaryColumn()
    id!: number;

    @column({ name: 'title', type: 'varchar' })
    title!: string;

    @column({ name: 'summary', type: 'varchar' })
    summary!: string;
}

describe('runDBGenerate refusal and acceptance (issue #1098)', () => {
    const dirs: string[] = [];

    afterEach(async () => {
        await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    const fixture = async (): Promise<{ migrationsDir: string; snapshotPath: string; snapshot: string }> => {
        const root = await mkdtemp(join(tmpdir(), 'db-generate-runner-'));
        dirs.push(root);
        const migrationsDir = join(root, 'migrations');
        const snapshotPath = join(root, 'schema.json');
        await mkdir(migrationsDir);
        await writeFile(join(migrationsDir, '0001-initial.ts'), 'export default {};\n');
        const snapshot = renderSnapshot(projectEntities([RunnerNoteV1]));
        await writeFile(snapshotPath, snapshot);
        return { migrationsDir, snapshotPath, snapshot };
    };

    test('a refused added NOT NULL column names the column and two-step path and writes nothing', async () => {
        const { migrationsDir, snapshotPath, snapshot } = await fixture();

        let error: unknown;
        try {
            await runDBGenerate({ entities: [RunnerNoteV2], migrationsDir, snapshotPath });
        } catch (caught) {
            error = caught;
        }

        expect(error).toBeInstanceOf(GenerationBlockedError);
        const blocked = error as GenerationBlockedError;
        const message = blocked.message;
        expect(message).toContain('added NOT NULL column "summary" on "generate_runner_notes"');
        expect(message).toContain('needs a DEFAULT value');
        expect(message).toContain('two-step');
        expect(message).toContain('nullable');
        expect(message).toContain('backfill');
        expect(message).toContain('rebuild NOT NULL');
        expect(message).toContain('NDIGO_DB_ACCEPT_UNSUPPORTED');
        expect(message).toContain('a blocked run writes nothing');
        expect(await readFile(snapshotPath, 'utf8')).toBe(snapshot);
        expect(await readdir(migrationsDir)).toEqual(['0001-initial.ts']);
    });

    test('an accepted unexpressible change advances the snapshot with a warning and writes no migration', async () => {
        const { migrationsDir, snapshotPath, snapshot } = await fixture();

        const result = await runDBGenerate({
            entities: [RunnerNoteV2],
            migrationsDir,
            snapshotPath,
            acceptUnsupported: true,
        });

        expect(result.lines).toEqual([]);
        expect(result.warnings).toEqual([expect.stringContaining('added NOT NULL column "summary"')]);
        expect(await readFile(snapshotPath, 'utf8')).not.toBe(snapshot);
        expect(await readFile(snapshotPath, 'utf8')).toBe(renderSnapshot(projectEntities([RunnerNoteV2])));
        expect(await readdir(migrationsDir)).toEqual(['0001-initial.ts']);
    });
});
