/**
 * `ndigo serve` — run the application under the supervisor: every
 * `SIGINT`/`SIGTERM` relays to the app (which runs its own graceful
 * shutdown); `--cluster <n>` replicates it across N worker slots with slot
 * env and `PORT` derivation.
 */
import { buildCommand, numberParser } from '@stricli/core';
import { resolveAppDir, runAppSupervised, usageError } from '../helpers/app-scripts.js';

/**
 * Resolves the supervisor slot count: explicit `--cluster` wins, then
 * `NDIGO_CLUSTER_SIZE` (ignored inside an already-spawned slot child, which
 * carries `NDIGO_CLUSTER_SLOT`, so a nested serve cannot spawn a nested
 * cluster), else 1.
 *
 * @param flag - The parsed `--cluster` flag value, when supplied.
 * @returns The positive slot count.
 */
function resolveClusterSlots(flag: number | undefined): number {
    const raw = flag !== undefined ? flag : clusterSlotsFromEnv();
    if (!Number.isSafeInteger(raw) || raw < 1) {
        throw usageError(`--cluster must be a positive integer, got ${JSON.stringify(raw)}`);
    }
    return raw;
}

function clusterSlotsFromEnv(): number {
    if (process.env.NDIGO_CLUSTER_SLOT !== undefined) {
        return 1;
    }
    const raw = process.env.NDIGO_CLUSTER_SIZE;
    if (raw === undefined || raw.trim() === '') {
        return 1;
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw usageError(`NDIGO_CLUSTER_SIZE must be a positive integer, got ${JSON.stringify(raw)}`);
    }
    return parsed;
}

/**
 * The application `serve` command.
 */
export const serveCommand = buildCommand({
    async func(flags: { cluster?: number; port?: number }, dir: string) {
        const resolved = resolveAppDir(dir);
        const cluster = resolveClusterSlots(flags.cluster);
        const result = await runAppSupervised(
            resolved,
            'start',
            'add a "start" script, e.g. "start": "tsx src/index.ts"',
            {
                port: flags.port,
                cluster,
            }
        );
        process.exitCode = result.exitCode;
        process.exit(result.exitCode);
    },
    parameters: {
        flags: {
            cluster: {
                kind: 'parsed',
                parse: numberParser,
                brief: 'Number of worker slots (default: NDIGO_CLUSTER_SIZE or 1).',
                optional: true,
            },
            port: {
                kind: 'parsed',
                parse: numberParser,
                brief: 'Base PORT for every slot (default: PORT env or 3000 when clustered).',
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
        brief: 'Run the application with the cluster process lifecycle',
        fullDescription:
            "Runs the application's scripts.start (package.json + scripts.start at the " +
            'directory argument) under the @ndigo/cluster supervisor: signals relay ' +
            "into the app's own graceful shutdown, crashed slots respawn with " +
            'backoff, and — with --cluster — the app replicates across N worker ' +
            'slots (NDIGO_CLUSTER_SLOT/SIZE, PORT = basePort + slot). The slot count ' +
            'defaults to NDIGO_CLUSTER_SIZE (ignored under a slot child) and the ' +
            'base port to --port, then PORT, then 3000 when clustered.',
    },
});
