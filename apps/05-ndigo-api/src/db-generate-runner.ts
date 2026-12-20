/**
 * The `ndigo db generate` IO shell — loads the committed snapshot, plans the
 * next migration through the gates in `db-generate-plan.ts`, and writes the
 * migration plus snapshot only after every gate passes.
 *
 * Refusal is atomic: a blocked delta throws before the migrations directory
 * is created or either artifact is touched, so `db/schema.json` stays
 * byte-identical to its committed state. App-specific paths and the entity
 * list stay in `db-generate.ts`.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Constructable } from '@ndigo/core';
import {
    projectEntities,
    readSnapshot,
    renderMigrationFile,
    renderSnapshot,
    type SchemaSnapshot,
} from '@ndigo/orm-drizzle';
import { planGeneration } from './db-generate-plan';

/** Inputs for one generation run — app-owned paths and entities. */
export interface RunDBGenerateOptions {
    /** The entity classes that are the schema source. */
    entities: readonly Constructable[];
    /** The app's migrations directory (`db/migrations`). */
    migrationsDir: string;
    /** The committed snapshot path (`db/schema.json`). */
    snapshotPath: string;
    /** Acknowledges destructive `DROP` statements. */
    acceptDrops?: boolean;
    /** Acknowledges changes the predicate cannot express. */
    acceptUnsupported?: boolean;
}

/** Output lines for stdout and warnings for stderr. */
interface GenerateRunOutput {
    /** Human status lines for stdout (generated path or `no schema changes`). */
    lines: string[];
    /** Warnings for stderr (accepted drops and unexpressible changes). */
    warnings: string[];
}

/** Reads the committed snapshot, treating a missing file as a baseline. */
async function loadSnapshot(path: string): Promise<SchemaSnapshot | null> {
    try {
        return readSnapshot(await readFile(path, 'utf8'));
    } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') {
            return null; // no committed snapshot yet — the first generate is a baseline
        }
        throw error;
    }
}

/**
 * Projects the entities, diffs against the committed snapshot through the
 * generator gates, and writes the migration file plus snapshot after
 * approval. A refused delta leaves both paths untouched.
 *
 * @param options - The app-owned paths, entities, and acknowledgment flags.
 * @returns The stdout lines and stderr warnings for the CLI shell.
 * @throws {GenerationBlockedError} When a drop or unexpressible change was
 *   not acknowledged; no file has been written.
 */
export async function runDBGenerate(options: RunDBGenerateOptions): Promise<GenerateRunOutput> {
    const snapshot = await loadSnapshot(options.snapshotPath);
    const projection = projectEntities([...options.entities]);

    const plan = await planGeneration(snapshot, projection, {
        dir: options.migrationsDir,
        acceptDrops: options.acceptDrops,
        acceptUnsupported: options.acceptUnsupported,
    });

    await mkdir(options.migrationsDir, { recursive: true });

    const lines: string[] = [];
    if (plan.statements.length > 0) {
        const target = join(options.migrationsDir, `${String(plan.version).padStart(4, '0')}-${plan.slug}.ts`);
        await writeFile(target, renderMigrationFile(plan.version, plan.description, plan.statements));
        lines.push(`generated ${target}`);
    } else if (plan.warnings.length === 0) {
        lines.push('no schema changes');
    }

    // The projection tracks the entities (byte-identical when unchanged).
    await writeFile(options.snapshotPath, renderSnapshot(projection));

    return { lines, warnings: plan.warnings };
}
