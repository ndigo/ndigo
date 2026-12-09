/**
 * `ndigo db migrate` demo entry — applies the journaled file migrations under
 * `db/migrations` (runner, loader) and prints the journal readback. The data
 * source is the same store the Drizzle routes read (`NDIGO_DB_URL` override
 * respected).
 *
 * Flags the CLI passes through (`ndigo db migrate --dry-run`, `--to <n>`):
 * `--dry-run` previews the run — pending migrations with their declared
 * statements, nothing executes; `--to <n>` targets forward apply at that
 * version (the runner is forward-fix; there is no rollback to a version).
 */
import 'node:process';
import { DrizzleDataSource, DrizzleMigrator, loadMigrations, type MigrateOptions } from '@ndigo/orm-drizzle';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { MIGRATIONS_DIR } from './db-paths';
import { ensureDbDir, resolveDbUrl } from './drizzle-data-source';

const logger = getLogger('ndigo-api:db');

/** The flags the demo script understands — the same ones `ndigo db migrate` passes. */
function parseFlags(argv: string[]): { dryRun: boolean; to?: number } {
    let dryRun = false;
    let to: number | undefined;
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--dry-run') {
            dryRun = true;
        } else if (arg === '--to') {
            const value = argv[index + 1];
            index += 1;
            const parsed = Number(value);
            if (value === undefined || !Number.isInteger(parsed) || parsed <= 0) {
                throw new Error(`--to must be a positive integer, got ${value ?? '<missing>'}`);
            }
            to = parsed;
        } else {
            throw new Error(`unknown flag ${arg} (expected --dry-run or --to <n>)`);
        }
    }
    return { dryRun, to };
}

/** The migration-status table the migrate and status entries print. */
function statusLines(
    rows: Array<{ version: number; description: string; state: string; appliedAt?: string }>
): string[] {
    return [
        'version  description             state   applied_at',
        ...rows.map((row) => {
            const appliedAt = row.appliedAt ?? '';
            return `${String(row.version).padEnd(7)}  ${(row.description ?? '').padEnd(24)} ${row.state.padEnd(7)} ${appliedAt}`;
        }),
    ];
}

async function main(): Promise<void> {
    const flags = parseFlags(process.argv.slice(2));
    await ensureDbDir();
    const dataSource = new DrizzleDataSource({ url: resolveDbUrl() });
    const migrator = new DrizzleMigrator(dataSource);
    const migrations = await loadMigrations(MIGRATIONS_DIR);
    const options: MigrateOptions = flags.to === undefined ? {} : { to: flags.to };

    const lines: string[] = [];
    if (flags.dryRun) {
        const preview = await migrator.plan(migrations, options);
        lines.push(
            `dry run: ${preview.pending.length} pending migration(s) would apply, ` +
                `${preview.applied.length} applied would be skipped`
        );
        for (const entry of preview.pending) {
            lines.push(`${String(entry.version).padEnd(7)}  ${(entry.description ?? '').padEnd(24)} pending`);
            if (entry.statements !== undefined) {
                for (const statement of entry.statements) {
                    lines.push(`         ${statement.split('\n').join('\n         ')}`);
                }
            } else {
                lines.push('         (code body — no declared statements to preview)');
            }
        }
    } else {
        await migrator.migrate(migrations, options);
        lines.push(...statusLines(await migrator.status(migrations)));
    }

    await new Promise<void>((resolve, reject) => {
        process.stdout.write(`${lines.join('\n')}\n`, 'utf8', (error) => (error ? reject(error) : resolve()));
    });
}

main().then(
    () => process.exit(0),
    (err) => {
        logger.error(`db:migrate failed: ${getErrorMessage(err)}`);
        process.exit(1);
    }
);
