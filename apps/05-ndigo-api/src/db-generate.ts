/**
 * `ndigo db generate` demo entry — renders the next versioned migration from
 * the demo entity metadata and rewrites the committed `db/schema.json`
 * projection (run by `ndigo db generate` as the app's
 * `scripts.db:generate`).
 *
 * The snapshot is the common ancestor: the diff is computed against the
 * **committed** projection, so a run at HEAD regenerates byte-identical
 * output (the root freshness gate's premise) and writes a migration file
 * only when the metadata actually moved. The gate lives in
 * `db-generate-plan.ts`: a delta with destructive drops or changes the
 * predicate cannot express **fails loud** (exit code 1) until the operator
 * acknowledges them with `NDIGO_DB_ACCEPT_DROPS=true` /
 * `NDIGO_DB_ACCEPT_UNSUPPORTED=true` (REV-002/REV-006). A refused run writes
 * nothing — the committed snapshot stays unchanged.
 */
import 'node:process';
import { getEnv } from '@ndigo/context';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { MIGRATIONS_DIR, SNAPSHOT_PATH } from './db-paths';
import { DrizzleNote } from './drizzle-note.entity';
import { GenerationBlockedError } from './db-generate-plan';
import { runDBGenerate } from './db-generate-runner';

const logger = getLogger('ndigo-api:db');

/** The demo's entities — the single schema source. */
const ENTITIES = [DrizzleNote];

/**
 * The `NDIGO_DB_ACCEPT_*` escape hatches: present-and-not-false (the repo's
 * env-flag convention).
 */
function acceptFlag(name: string): boolean {
    const value = getEnv(name);
    return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

async function main(): Promise<void> {
    let result: Awaited<ReturnType<typeof runDBGenerate>>;
    try {
        result = await runDBGenerate({
            entities: ENTITIES,
            migrationsDir: MIGRATIONS_DIR,
            snapshotPath: SNAPSHOT_PATH,
            acceptDrops: acceptFlag('NDIGO_DB_ACCEPT_DROPS'),
            acceptUnsupported: acceptFlag('NDIGO_DB_ACCEPT_UNSUPPORTED'),
        });
    } catch (error) {
        if (error instanceof GenerationBlockedError) {
            process.stderr.write(`${getErrorMessage(error)}\n`);
            process.exit(1);
        }
        throw error;
    }

    for (const note of result.warnings) {
        process.stderr.write(`WARNING: ${note}\n`);
    }

    await new Promise<void>((resolve, reject) => {
        process.stdout.write(`${result.lines.join('\n')}\n`, 'utf8', (error) => (error ? reject(error) : resolve()));
    });
}

main().then(
    () => process.exit(0),
    (err) => {
        logger.error(`db:generate failed: ${getErrorMessage(err)}`);
        process.exit(1);
    }
);
