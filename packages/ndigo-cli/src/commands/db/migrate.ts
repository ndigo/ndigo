/**
 * `ndigo db migrate` — run the application's declared `db:migrate` script
 * (the journaled `DrizzleMigrator` runner assembly lives in the app; the
 * CLI fronts it with the one-shot process lifecycle — the
 * `db:new`/`db:generate`/`db:status` companions are separate commands).
 *
 * `--dry-run` and `--to <version>` pass through to the app script as argv
 * (`tsx src/migrate.ts --dry-run`): the runner previews a run without
 * executing anything, or applies only pending versions up to the target
 * (targeted forward apply — never a rollback).
 */
import { buildCommand } from '@stricli/core';
import { resolveAppDir, runAppOnce, usageError } from '../../helpers/app-scripts.js';

/**
 * The database migration command.
 */
export const dbMigrateCommand = buildCommand({
    async func(flags: { 'dry-run'?: boolean; to?: string }, dir: string) {
        if (flags.to !== undefined && !/^[1-9][0-9]*$/.test(flags.to)) {
            throw usageError('--to must be a positive integer');
        }
        const extra: string[] = [];
        if (flags['dry-run'] === true) {
            extra.push('--dry-run');
        }
        if (flags.to !== undefined) {
            extra.push('--to', flags.to);
        }
        const resolved = resolveAppDir(dir);
        process.exitCode = await runAppOnce(
            resolved,
            'db:migrate',
            'add a "db:migrate" script, e.g. "db:migrate": "tsx src/migrate.ts"',
            extra
        );
    },
    parameters: {
        flags: {
            'dry-run': {
                kind: 'boolean',
                brief: 'Preview the run (pending migrations and their statements) without executing.',
                optional: true,
            },
            to: {
                kind: 'parsed',
                parse: (value: string) => value,
                brief: 'Apply only pending versions up to this target (targeted forward apply).',
                optional: true,
            },
        },
        positional: {
            kind: 'tuple',
            parameters: [
                {
                    parse: (value: string) => value,
                    brief: 'Application directory (default: current directory).',
                    default: '.',
                    placeholder: 'dir',
                },
            ],
        },
    },
    docs: {
        brief: 'Run the application’s db:migrate script',
        fullDescription:
            "Runs the app's scripts.db:migrate under the one-shot process " +
            'lifecycle (signal relay, exit-code propagation). The migrator ' +
            'assembly (DrizzleMigrator + the app’s data source) belongs to the ' +
            'app; `db new` scaffolds a migration, `db generate` renders one ' +
            'from entity metadata, and `db status` reports the journal. ' +
            '`--dry-run` previews the run; `--to <version>` applies only ' +
            'pending versions up to the target (the runner is forward-fix — ' +
            'there is no rollback to a version).',
    },
});
