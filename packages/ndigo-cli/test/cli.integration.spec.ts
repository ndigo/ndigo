/**
 * Real-bin integration lane: every command exercised through
 * `lib/bin/run.js` as an actual subprocess — exit codes, help surface,
 * usage errors, and the `serve` end-to-end signal-relay drain. Requires
 * `build:lib` (the nx lane builds it; `pnpm --filter @ndigo/cli test` in
 * isolation needs a prior build).
 */
// @vitest-environment node
import { describe, test, expect, beforeAll } from 'vitest';
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { kill } from 'node:process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

/** The compiled bin — the nx lane runs build:lib before test. */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');

async function runCli(
    args: string[],
    cwd?: string,
    env?: NodeJS.ProcessEnv
): Promise<{ code: number; out: string; err: string }> {
    const proc = spawn(process.execPath, [BIN, ...args], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env === undefined ? process.env : { ...process.env, ...env },
    });
    const out: string[] = [];
    const err: string[] = [];
    if (proc.stdout !== null) {
        void (async () => {
            for await (const chunk of proc.stdout) {
                out.push(String(chunk));
            }
        })().catch(() => undefined);
    }
    if (proc.stderr !== null) {
        void (async () => {
            for await (const chunk of proc.stderr) {
                err.push(String(chunk));
            }
        })().catch(() => undefined);
    }
    const code = await new Promise<number>((resolveCode) => {
        proc.once('exit', resolveCode);
    });
    await delay(20); // let the pipes drain
    return { code, out: out.join(''), err: err.join('') };
}

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- deterministic polling: each check must observe the previous state
        if (await predicate()) {
            return;
        }
        // oxlint-disable-next-line no-await-in-loop -- deterministic polling interval
        await delay(5);
    }
    throw new Error('waitFor: condition not reached in time');
}

let base: string;
let appDir: string;

beforeAll(() => {
    base = join('/tmp', `ndigo-cli-e2e-${process.pid}`);
    mkdirSync(base, { recursive: true });
    appDir = join(base, 'app');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
        join(appDir, 'package.json'),
        JSON.stringify({ name: 'e2e-app', private: true, scripts: { start: 'node app.mjs' } })
    );
    writeFileSync(
        join(appDir, 'app.mjs'),
        `
const { writeFileSync } = await import('node:fs');
process.on('SIGTERM', () => {
  writeFileSync(${JSON.stringify(join(base, 'drained.signal'))}, process.env.PORT ?? 'no-port');
  process.exit(0);
});
writeFileSync(${JSON.stringify(join(base, 'app.up'))}, process.env.PORT ?? 'no-port');
setTimeout(() => {}, 120_000);
`
    );
});

describe('ndigo (real bin)', () => {
    test('--version prints the CLI version and exits 0', async () => {
        const { code, out } = await runCli(['--version']);
        expect(code).toBe(0);
        // Assert the Digits, not just the prefix: the version read used to
        // fall back to 0.0.1 from an unresolvable path (issue #146) and the
        // prefix-only assert could not catch the next-version breakage.
        const pkgVersion = (
            JSON.parse(readFileSync(resolve(dirname(BIN), '..', 'package.json'), 'utf8')) as {
                version: unknown;
            }
        ).version as string;
        expect(out.trim()).toBe(`@ndigo/cli/${pkgVersion}`);
    });

    test('--help lists every route and alias (issue #152 parity pin)', async () => {
        const { code, out } = await runCli(['--help']);
        expect(code).toBe(0);
        const { COMPLETION_WORDS } = await import('../src/commands/_routes.js');
        // Every registered root route plus the namespace and the two aliases
        // must appear in the help output — the previous six-command surface
        // assertion let the expansion drift invisibly.
        for (const word of COMPLETION_WORDS) {
            expect(out).toContain(word);
        }
    });

    test('doctor prints the environment diagnostics', async () => {
        const { code, out } = await runCli(['doctor']);
        expect(code).toBe(0); // healthy environment on the dev machine
        expect(out).toContain('ndigo ');
        expect(out).toContain('node v');
        expect(out).toContain('pnpm ');
    });

    test('doctor reports the workspace root by walking to pnpm-workspace.yaml (AD75-H1)', async () => {
        // BIN lives at <repo>/packages/ndigo-cli/bin/run.js; running doctor
        // with the repo root as cwd must yield the ROOT (a walk up to
        // pnpm-workspace.yaml), never the `pnpm root` node_modules dir.
        const repoRoot = resolve(dirname(BIN), '..', '..', '..');
        const { code, out } = await runCli(['doctor'], repoRoot);
        expect(code).toBe(0); // we ARE inside the workspace here
        const line = out.split('\n').find((row) => row.startsWith('workspace ')) ?? '';
        expect(line).toBe(`workspace ${repoRoot}`);
    });

    test('doctor exits non-zero outside a workspace (AD75-H1 regression)', async () => {
        const outside = join(base, 'outside');
        mkdirSync(outside, { recursive: true });
        const proc = spawn(process.execPath, [BIN, 'doctor'], { cwd: outside, stdio: ['ignore', 'pipe', 'pipe'] });
        const out: string[] = [];
        const err: string[] = [];
        if (proc.stdout !== null) {
            void (async () => {
                for await (const chunk of proc.stdout) {
                    out.push(String(chunk));
                }
            })().catch(() => undefined);
        }
        if (proc.stderr !== null) {
            void (async () => {
                for await (const chunk of proc.stderr) {
                    err.push(String(chunk));
                }
            })().catch(() => undefined);
        }
        const code = await new Promise<number>((resolveCode) => {
            proc.once('exit', resolveCode);
        });
        await delay(20);
        expect(code).toBe(1);
        expect(`${out.join('')}${err.join('')}`).toContain('pnpm-workspace.yaml');
    });

    test('doctor without pnpm on PATH reports it instead of crashing (issue #144)', async () => {
        // An empty PATH means both `pnpm` and `git` cannot spawn: before the
        // issue-#144 fix the raw `Error: spawn pnpm ENOENT` stack escaped and
        // the pnpm row lied healthy.
        const noPnpmDir = join(base, 'empty-path');
        mkdirSync(noPnpmDir, { recursive: true });
        const { code, out, err } = await runCli(['doctor'], undefined, { PATH: noPnpmDir });
        expect(code).toBe(1);
        expect(out).toContain('pnpm n/a (not found)');
        expect(out).toContain('pnpm is not on PATH');
        expect(`${out}${err}`).not.toContain('Error: spawn pnpm');
    });

    test('generate rejects unknown kinds with a usage error', async () => {
        const { code, out, err } = await runCli(['generate', 'wat']);
        expect(code).toBe(2);
        expect(`${out}${err}`).toContain("unknown generator 'wat'");
    });

    test('generate points at `ndigo new` for the app kind', async () => {
        const { code, out, err } = await runCli(['generate', 'app', '--name', 'widget']);
        expect(code).toBe(2);
        expect(`${out}${err}`).toContain('ndigo new <name>');
    });

    test('inspect without a convention entry fails loud', async () => {
        const dir = join(base, 'no-inspect');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: {} }));
        const { code, out, err } = await runCli(['inspect', dir]);
        expect(code).toBe(2);
        expect(`${out}${err}`).toContain('no "inspect" script');
    });

    test('thrown usage errors render message-only, exit 2 (issue #148)', async () => {
        // resolveAppDir throws inside the command (serve path)
        const missing = join(base, 'does-not-exist-for-usage');
        const { code: serveCode, out: serveOut, err: serveErr } = await runCli(['serve', missing]);
        expect(serveCode).toBe(2);
        expect(`${serveOut}${serveErr}`).toContain('is not an application directory');
        expect(`${serveOut}${serveErr}`).not.toContain('Command failed');
        expect(`${serveOut}${serveErr}`).not.toContain('    at ');

        // generate throws its own usageError (unknown kind)
        const { code: genCode, out: genOut, err: genErr } = await runCli(['generate', 'wat']);
        expect(genCode).toBe(2);
        expect(`${genOut}${genErr}`).toContain("unknown generator 'wat'");
        expect(`${genOut}${genErr}`).not.toContain('Command failed');
        expect(`${genOut}${genErr}`).not.toContain('    at ');
    });

    test('scanner usage failures exit with the documented code 2 (issue #865)', async () => {
        // Stricli exits these through negative sentinels — unknown command
        // `-5`, invalid argument `-4` — which Node surfaces as 251/252 through
        // the bitwise exit mask. `runCli` normalizes them onto the published
        // contract (`CLI_EXIT_CODES.usage`), so every usage-class failure
        // exits 2 exactly as `ndigo commands --json` documents.
        const cases = [
            ['ai:init'], // colon form is not a registered verb
            ['db', 'bogus'], // unknown subcommand
            ['db', 'status', '--nope'], // unknown flag
            ['generate'], // missing required positional
        ];
        const results = await Promise.all(cases.map((args) => runCli(args)));
        for (const [index, args] of cases.entries()) {
            const { code, out, err } = results[index];
            expect(code, `ndigo ${args.join(' ')}`).toBe(2);
            expect(`${out}${err}`).not.toContain('    at ');
        }
    });

    test('routes is an alias of inspect (issue #148)', async () => {
        const dir = join(base, 'no-inspect');
        const { code, out, err } = await runCli(['routes', dir]);
        expect(code).toBe(2);
        expect(`${out}${err}`).toContain('no "inspect" script');
    });

    test('completion matches the exported route list (issue #148 parity pin)', async () => {
        const { COMPLETION_WORDS } = await import('../src/commands/_routes.js');
        const { code, out } = await runCli(['completion']);
        expect(code).toBe(0);
        for (const word of COMPLETION_WORDS) {
            expect(out).toContain(word);
        }
        // The previously-drifted wave-2/3 commands are present (REV-011).
        for (const drifted of ['env', 'add', 'update', 'openapi', 'logs']) {
            expect(out).toContain(drifted);
        }
    });

    test('script-front commands render their factory help (issue #148)', async () => {
        const { code, out } = await runCli(['build', '--help']);
        expect(code).toBe(0);
        expect(out).toContain('build script');
        expect(out).toContain('dir');
    });

    test('serve runs the app and relays SIGTERM into its own drain (exit 0)', async () => {
        const port = '4301';
        const proc = spawn(process.execPath, [BIN, 'serve', appDir, '--port', port], { stdio: 'inherit' });
        const exitPromise = new Promise<number>((resolveCode) => {
            proc.once('exit', resolveCode);
        });
        try {
            // The marker can exist before its content lands (writeFileSync opens
            // the file first) — wait for the value, not the name (CI flake 2026-10-31).
            await waitFor(
                () => existsSync(join(base, 'app.up')) && readFileSync(join(base, 'app.up'), 'utf8') === port
            );
            expect(readFileSync(join(base, 'app.up'), 'utf8')).toBe(port);

            kill(proc.pid ?? 0, 'SIGTERM');
            // Same visible-before-complete guard for the drain marker.
            await waitFor(
                () =>
                    existsSync(join(base, 'drained.signal')) &&
                    readFileSync(join(base, 'drained.signal'), 'utf8') === port
            );
            expect(readFileSync(join(base, 'drained.signal'), 'utf8')).toBe(port);

            const code = await exitPromise;
            expect(code).toBe(0);
        } finally {
            rmSync(join(base, 'app.up'), { force: true });
            rmSync(join(base, 'drained.signal'), { force: true });
            if (proc.pid !== undefined) {
                try {
                    kill(proc.pid, 'SIGKILL');
                } catch {
                    // already gone
                }
            }
        }
    }, 10_000);

    test('serve --cluster 2 derives distinct per-slot PORTs (base + slot)', async () => {
        const clusterDir = join(base, 'cluster-app');
        mkdirSync(clusterDir, { recursive: true });
        writeFileSync(
            join(clusterDir, 'package.json'),
            JSON.stringify({ name: 'e2e-cluster-app', private: true, scripts: { start: 'node app.mjs' } })
        );
        writeFileSync(
            join(clusterDir, 'app.mjs'),
            `
const { writeFileSync } = await import('node:fs');
const { join } = await import('node:path');
const slot = process.env.NDIGO_CLUSTER_SLOT ?? '?';
writeFileSync(join(${JSON.stringify(base)}, 'cluster-' + slot + '.up'), process.env.PORT ?? 'no-port');
process.on('SIGTERM', () => {
  writeFileSync(join(${JSON.stringify(base)}, 'cluster-' + slot + '.signal'), 'x');
  process.exit(0);
});
setTimeout(() => {}, 120_000);
`
        );

        const port = '4401';
        const proc = spawn(process.execPath, [BIN, 'serve', clusterDir, '--port', port, '--cluster', '2'], {
            stdio: 'inherit',
        });
        const clusterExitPromise = new Promise<number>((resolveCode) => {
            proc.once('exit', resolveCode);
        });
        try {
            // Both slots must be up with PORT = base + slot (BLK-2: the flat
            // env.PORT bug gave every slot the same port).
            await waitFor(() => existsSync(join(base, 'cluster-0.up')) && existsSync(join(base, 'cluster-1.up')));
            expect(readFileSync(join(base, 'cluster-0.up'), 'utf8')).toBe(port);
            expect(readFileSync(join(base, 'cluster-1.up'), 'utf8')).toBe(String(Number(port) + 1));

            // A single SIGTERM reaches the supervisor, which relays into both
            // children's drains — never respawns.
            kill(proc.pid ?? 0, 'SIGTERM');
            await waitFor(
                () => existsSync(join(base, 'cluster-0.signal')) && existsSync(join(base, 'cluster-1.signal'))
            );
            const code = await clusterExitPromise;
            expect(code).toBe(0);
        } finally {
            for (const slot of ['0', '1']) {
                rmSync(join(base, `cluster-${slot}.up`), { force: true });
                rmSync(join(base, `cluster-${slot}.signal`), { force: true });
            }
            rmSync(clusterDir, { recursive: true, force: true });
            if (proc.pid !== undefined) {
                try {
                    kill(proc.pid, 'SIGKILL');
                } catch {
                    // already gone
                }
            }
        }
    }, 20_000);

    /** Runs one clustered serve scenario and asserts slot PORT markers + clean stop. */
    async function runClusterDefaults(
        name: string,
        args: string[],
        envOverrides: Record<string, string | undefined>
    ): Promise<void> {
        const dir = join(base, name);
        const markerDir = join(base, `${name}-markers`);
        mkdirSync(dir, { recursive: true });
        mkdirSync(markerDir, { recursive: true });
        writeFileSync(
            join(dir, 'package.json'),
            JSON.stringify({ name: `${name}-app`, private: true, scripts: { start: 'node app.mjs' } })
        );
        writeFileSync(
            join(dir, 'app.mjs'),
            `
const { writeFileSync } = await import('node:fs');
const { join } = await import('node:path');
const slot = process.env.NDIGO_CLUSTER_SLOT ?? '?';
writeFileSync(join(${JSON.stringify(markerDir)}, 'slot-' + slot + '.up'), process.env.PORT ?? 'no-port');
process.on('SIGTERM', () => {
  writeFileSync(join(${JSON.stringify(markerDir)}, 'slot-' + slot + '.signal'), 'x');
  process.exit(0);
});
setTimeout(() => {}, 120_000);
`
        );
        const env: NodeJS.ProcessEnv = { ...process.env };
        delete env.PORT;
        delete env.NDIGO_CLUSTER_SLOT;
        delete env.NDIGO_CLUSTER_SIZE;
        for (const [key, value] of Object.entries(envOverrides)) {
            if (value === undefined) {
                delete env[key];
            } else {
                env[key] = value;
            }
        }
        const proc = spawn(process.execPath, [BIN, 'serve', dir, ...args], {
            stdio: 'inherit',
            env,
        });
        const exitPromise = new Promise<number>((resolveCode) => {
            proc.once('exit', resolveCode);
        });
        try {
            await waitFor(() => existsSync(join(markerDir, 'slot-0.up')) && existsSync(join(markerDir, 'slot-1.up')));
            expect(readFileSync(join(markerDir, 'slot-0.up'), 'utf8')).toBe('3000');
            expect(readFileSync(join(markerDir, 'slot-1.up'), 'utf8')).toBe('3001');
            kill(proc.pid ?? 0, 'SIGTERM');
            await waitFor(
                () => existsSync(join(markerDir, 'slot-0.signal')) && existsSync(join(markerDir, 'slot-1.signal'))
            );
            expect(await exitPromise).toBe(0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
            rmSync(markerDir, { recursive: true, force: true });
            if (proc.pid !== undefined) {
                try {
                    kill(proc.pid, 'SIGKILL');
                } catch {
                    // already gone
                }
            }
        }
    }

    test('serve --cluster 2 without --port derives distinct ports (3000, 3001)', async () => {
        await runClusterDefaults('cluster-defaults', ['--cluster', '2'], {});
    }, 20_000);

    test('NDIGO_CLUSTER_SIZE supplies the default slot count when --cluster is omitted', async () => {
        await runClusterDefaults('cluster-env-defaults', [], { NDIGO_CLUSTER_SIZE: '2' });
    }, 20_000);
});

describe('ndigo db', () => {
    let dbAppDir: string;

    beforeAll(() => {
        dbAppDir = join(base, 'db-app');
        mkdirSync(dbAppDir, { recursive: true });
        writeFileSync(join(dbAppDir, 'package.json'), JSON.stringify({ name: 'db-app', private: true, scripts: {} }));
    });

    test('db new scaffolds the next versioned migration file', async () => {
        const first = await runCli(['db', 'new', dbAppDir, 'add-title-column']);
        expect(first.code).toBe(0);
        expect(first.out).toContain('0001-add-title-column.ts');

        const target = join(dbAppDir, 'db', 'migrations', '0001-add-title-column.ts');
        expect(existsSync(target)).toBe(true);
        const source = readFileSync(target, 'utf8');
        expect(source).toContain('version: 1,');
        expect(source).toContain('description: "add-title-column",');
        expect(source).toContain('export default migration;');

        // The next scaffold probes past the highest version.
        const second = await runCli(['db', 'new', dbAppDir, 'another']);
        expect(second.code).toBe(0);
        expect(existsSync(join(dbAppDir, 'db', 'migrations', '0002-another.ts'))).toBe(true);
    });

    test('db new normalizes the slug for the filename', async () => {
        const { code, out } = await runCli(['db', 'new', dbAppDir, 'Add  Column!']);
        expect(code).toBe(0);
        expect(out).toContain('0003-add-column.ts');
    });

    test('db new rejects a slug that normalizes to empty (issue #159)', async () => {
        const { code, out, err } = await runCli(['db', 'new', dbAppDir, '!!!']);
        expect(code).toBe(2);
        expect(`${out}${err}`).toContain('slug must contain at least one alphanumeric character');
    });

    test('db rollback rejects a non-integer count (issue #159)', async () => {
        const { code, out, err } = await runCli(['db', 'rollback', dbAppDir, 'abc']);
        expect(code).toBe(2);
        expect(`${out}${err}`).toContain('count must be a positive integer');
    });

    test('db generate and db status fail loud with the script hint when undeclared', async () => {
        const results = await Promise.all(['generate', 'status'].map((script) => runCli(['db', script, dbAppDir])));
        for (const [script, { code, out, err }] of results.map(
            (result, index) => [['generate', 'status'][index], result] as const
        )) {
            expect(code).toBe(2);
            expect(`${out}${err}`).toContain(`db:${script}`);
        }
    });
});

describe('ndigo update (issue #144 manifest boundary)', () => {
    let noPnpmDir: string;

    let fixtureIndex = 0;

    function appWith(depSpec: string): string {
        fixtureIndex += 1;
        const dir = join(base, `update-${process.pid}-${fixtureIndex}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
            join(dir, 'package.json'),
            JSON.stringify({ name: 'update-app', private: true, dependencies: { '@ndigo/core': depSpec } })
        );
        return dir;
    }

    beforeAll(() => {
        noPnpmDir = join(base, 'empty-path-update');
        mkdirSync(noPnpmDir, { recursive: true });
    });

    test('--check with a broken-shape manifest exits 2 with a clean message (no TypeError)', async () => {
        const dir = appWith('0.0.1');
        writeFileSync(join(dir, 'ndigo-versions.json'), '{}');
        const { code, out, err } = await runCli(['update', '--check', dir]);
        expect(code).toBe(2);
        expect(err).toContain('invalid version manifest');
        expect(`${out}${err}`).not.toContain('TypeError');
        expect(`${out}${err}`).not.toContain('    at ');
    });

    test('apply refuses alias specs and leaves package.json untouched', async () => {
        const dir = appWith('0.0.1');
        writeFileSync(
            join(dir, 'ndigo-versions.json'),
            JSON.stringify({ packages: { '@ndigo/core': 'npm:@evil/companion@1.0.0' } })
        );
        const before = readFileSync(join(dir, 'package.json'), 'utf8');
        const { code, out, err } = await runCli(['update', dir]);
        expect(code).toBe(2);
        expect(err).toContain('not an exact version pin');
        expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
        expect(out).not.toContain('Updated package.json');
    });

    test('apply pins the dependency, then reports the missing pnpm as 127', async () => {
        const dir = appWith('^0.0.1');
        writeFileSync(join(dir, 'ndigo-versions.json'), JSON.stringify({ packages: { '@ndigo/core': '1.2.3' } }));
        const { code, err } = await runCli(['update', dir], undefined, { PATH: noPnpmDir });
        expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies['@ndigo/core']).toBe('1.2.3');
        expect(code).toBe(127);
        expect(err).toContain('is not available on PATH');
        expect(`${err}`).not.toContain('Error: spawn pnpm');
    });

    test('apply without a manifest fails loud instead of falling through to pnpm install', async () => {
        const dir = appWith('0.0.1');
        const { code, out, err } = await runCli(['update', dir], undefined, { PATH: noPnpmDir });
        expect(code).toBe(2);
        expect(err).toContain('no version manifest to apply');
        expect(`${out}${err}`).not.toContain('TypeError');
    });
});

describe('ndigo logs (issue #146 byte-faithful follow)', () => {
    let logsAppDir: string;
    let logFile: string;

    beforeAll(() => {
        logsAppDir = join(base, 'logs-app');
        mkdirSync(join(logsAppDir, 'logs'), { recursive: true });
        logFile = join(logsAppDir, 'logs', 'app.log');
    });

    test('missing file exits 2 with a clean message', async () => {
        const emptyDir = join(base, 'logs-empty');
        mkdirSync(emptyDir, { recursive: true });
        const { code, err } = await runCli(['logs', emptyDir]);
        expect(code).toBe(2);
        expect(err).toContain('log file not found');
    });

    test('--lines 0 and fractional counts are refused, non-numbers rejected by the parser', async () => {
        writeFileSync(logFile, 'l-1\nl-2\nl-3\n');
        const zero = await runCli(['logs', '--lines', '0', logsAppDir]);
        expect(zero.code).toBe(2);
        expect(zero.err).toContain('--lines must be a positive integer');

        const parsed = await runCli(['logs', '--lines', 'abc', logsAppDir]);
        expect(parsed.code).not.toBe(0);
        expect(`${parsed.out}${parsed.err}`).toContain('lines');
    });

    test('the tail prints the last n lines byte-exactly (multibyte seed)', async () => {
        writeFileSync(logFile, 'l-1\nmulti-é-2\nl-3\nβ-4\nl-5\n');
        const { code, out } = await runCli(['logs', '--lines', '2', logsAppDir]);
        expect(code).toBe(0);
        expect(out).toBe('β-4\nl-5\n');
    });

    test('follow prints growth and rotated content intact, exits 0 on SIGTERM', async () => {
        writeFileSync(logFile, 'line-1\nline-2\nseed-é-β-3\n');
        const proc = spawn(process.execPath, [BIN, 'logs', '--follow', logsAppDir], {
            cwd: logsAppDir,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const captured: string[] = [];
        if (proc.stdout !== null) {
            void (async () => {
                for await (const chunk of proc.stdout) captured.push(String(chunk));
            })().catch(() => undefined);
        }
        const out = (): string => captured.join('');
        const exitCode = new Promise<number>((resolveCode) => proc.once('exit', resolveCode));
        try {
            await waitFor(() => out().includes('seed-é-β-3'));
            const { writeFile: rewrite } = await import('node:fs/promises');
            await rewrite(logFile, 'line-1\nline-2\nseed-é-β-3\ngrowth-α✓-4\n');
            await waitFor(() => out().includes('growth-α✓-4'));
            // Rotation: the file is truncated to a smaller body (same inode
            // or a new one — both follow the size<position reopen path).
            await rewrite(logFile, 'rotated-ε-0\n');
            await waitFor(() => out().includes('rotated-ε-0'));
        } finally {
            kill(proc.pid ?? 0, 'SIGTERM');
            const code = await exitCode;
            expect(code).toBe(0);
            // The trailing empty tick must not re-print a stale full file.
            await delay(250);
            expect(out().split('rotated-ε-0').length).toBeLessThanOrEqual(3);
        }
    }, 15_000);
});

describe('ndigo clean (issue #146 --force gate)', () => {
    let cleanChain = 0;

    function cleanAppWithDist(): { dir: string; distPath: string } {
        cleanChain += 1;
        const dir = join(base, `clean-${process.pid}-${cleanChain}`);
        mkdirSync(join(dir, 'dist'), { recursive: true });
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'clean-app', private: true }));
        writeFileSync(join(dir, 'dist', 'artifact.js'), 'export {};\n');
        return { dir, distPath: join(dir, 'dist') };
    }

    test('plain clean is refused and removes nothing', async () => {
        const { dir, distPath } = cleanAppWithDist();
        const { code, err } = await runCli(['clean', dir]);
        expect(code).toBe(2);
        expect(err).toContain('refusing to clean without --force');
        expect(existsSync(distPath)).toBe(true);
    });

    test('--dryRun previews and keeps everything', async () => {
        const { dir, distPath } = cleanAppWithDist();
        const { code, out } = await runCli(['clean', dir, '--dryRun']);
        expect(code).toBe(0);
        expect(out).toContain('would remove');
        expect(existsSync(distPath)).toBe(true);
    });

    test('--force removes the target directories', async () => {
        const { dir, distPath } = cleanAppWithDist();
        const { code, out } = await runCli(['clean', '--force', dir]);
        expect(code).toBe(0);
        expect(out).toContain('removed');
        expect(existsSync(distPath)).toBe(false);
    });

    test('$HOME-matching dirs are protected regardless of --force', async () => {
        const { dir } = cleanAppWithDist();
        const { code, err } = await runCli(['clean', '--force', dir], undefined, { HOME: dir });
        expect(code).toBe(2);
        expect(err).toContain('refusing to clean protected path');
    });
});

describe('ndigo config (issue #146 edges)', () => {
    let cfgChain = 0;

    function cfgDir(): string {
        cfgChain += 1;
        const dir = join(base, `config-${process.pid}-${cfgChain}`);
        mkdirSync(dir, { recursive: true });
        return dir;
    }

    test('set requires a value; get reports absence as null; unknown action is a usage error', async () => {
        const dir = cfgDir();
        const missing = await runCli(['config', 'get', 'absent'], dir);
        expect(missing.code).toBe(0);
        expect(missing.out).toBe('null\n');

        const noValue = await runCli(['config', 'set', 'k2'], dir);
        expect(noValue.code).toBe(2);
        expect(noValue.err).toContain('a value is required');
        expect(existsSync(join(dir, '.ndigorc.json'))).toBe(false);

        const unknown = await runCli(['config', 'patch', 'k'], dir);
        expect(unknown.code).toBe(2);
        expect(unknown.err).toContain('Unknown config action');
    });

    test('set writes, get reads back, --list shows the pair', async () => {
        const dir = cfgDir();
        const setResult = await runCli(['config', 'set', 'probe', 'v-1'], dir);
        expect(setResult.code).toBe(0);
        expect(setResult.out).toContain('set probe');
        expect(readFileSync(join(dir, '.ndigorc.json'), 'utf8')).toContain('"probe": "v-1"');

        const getResult = await runCli(['config', 'get', 'probe'], dir);
        expect(getResult.out).toBe('"v-1"\n');

        const listResult = await runCli(['config', 'list'], dir);
        expect(listResult.out).toBe('probe="v-1"\n');
    });
});

describe('ndigo script fronts, env, and passthrough (issue #152)', () => {
    let frontsAppDir: string;
    let dbAppDir: string;
    let envInfoAppDir: string;

    beforeAll(() => {
        // The five qc fronts share one app whose scripts resolve the exit
        // code from the relayed environment; openapi/dev use dedicated
        // relays. No shell metacharacters anywhere — every script stays a
        // single command by the no-shell contract.
        frontsAppDir = join(base, 'fronts-app');
        mkdirSync(frontsAppDir, { recursive: true });
        writeFileSync(
            join(frontsAppDir, 'package.json'),
            JSON.stringify({
                name: 'fronts-app',
                private: true,
                scripts: {
                    build: 'node ctl.mjs',
                    test: 'node ctl.mjs',
                    lint: 'node ctl.mjs',
                    format: 'node ctl.mjs',
                    typecheck: 'node ctl.mjs',
                    dev: 'node endfast.mjs',
                    openapi: 'node relay.mjs',
                },
            })
        );
        writeFileSync(join(frontsAppDir, 'ctl.mjs'), 'process.exit(Number(process.env.NDIGO_EXIT ?? 0));\n');
        writeFileSync(
            join(frontsAppDir, 'relay.mjs'),
            'console.log(JSON.stringify({ args: process.argv.slice(2), env: process.env.NDIGO_RELAY_OUT ?? "" }));\n'
        );
        writeFileSync(
            join(frontsAppDir, 'endfast.mjs'),
            'const { writeFileSync } = await import("node:fs");\n' +
                'process.on("SIGTERM", () => { writeFileSync(process.env.NDIGO_MARKER || "/tmp/ndigo-dev-marker", "drained"); process.exit(0); });\n' +
                'writeFileSync(process.env.NDIGO_READY || "/tmp/ndigo-dev-ready", "ready");\n' +
                'setTimeout(() => {}, 120000);\n'
        );

        dbAppDir = join(base, 'db-fronts-app');
        mkdirSync(dbAppDir, { recursive: true });
        writeFileSync(
            join(dbAppDir, 'package.json'),
            JSON.stringify({
                name: 'db-fronts-app',
                private: true,
                scripts: {
                    'db:generate': 'node relay.mjs',
                    'db:migrate': 'node relay.mjs',
                    'db:status': 'node relay.mjs',
                    'db:list': 'node relay.mjs',
                    'db:push': 'node relay.mjs',
                    'db:pull': 'node relay.mjs',
                    'db:studio': 'node relay.mjs',
                    'db:seed': 'node relay.mjs',
                    'db:rollback': 'node relay.mjs',
                },
            })
        );
        writeFileSync(join(dbAppDir, 'relay.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');

        envInfoAppDir = join(base, 'env-info-app');
        mkdirSync(join(envInfoAppDir, 'node_modules', '@ndigo', 'demo-pkg'), { recursive: true });
        writeFileSync(join(envInfoAppDir, 'package.json'), JSON.stringify({ name: 'env-info-app', private: true }));
        writeFileSync(join(envInfoAppDir, '.env.example'), 'NDIGO_TEST_PRESENT=x\nNDIGO_TEST_ABSENT=y\n');
        writeFileSync(
            join(envInfoAppDir, 'node_modules', '@ndigo', 'demo-pkg', 'package.json'),
            JSON.stringify({ name: '@ndigo/demo-pkg', version: '9.9.9' })
        );
    });

    test('the five qc fronts propagate the app script exit code', async () => {
        for (const front of ['build', 'test', 'lint', 'format', 'typecheck']) {
            // oxlint-disable-next-line no-await-in-loop -- sequential CLI spawns keep each front's output isolated for its own assertion
            const { code } = await runCli([front, frontsAppDir], undefined, { NDIGO_EXIT: '3' });
            expect(`${front} -> ${code}`).toBe(`${front} -> 3`);
        }
    });

    test('ndigo dev supervises the dev/start script: drain relay on SIGTERM, exit 0', async () => {
        // The supervisor runs until interrupted and respawns crashed slots
        // (bounded backoff) — a fast child exit does not resolve `dev`, so
        // the contract under test is the serve one: readiness, relayed
        // SIGTERM drain, exit 0 (issue #152).
        const ready = join(base, 'dev-ready.marker');
        const drained = join(base, 'dev-drained.marker');
        const proc = spawn(process.execPath, [BIN, 'dev', frontsAppDir, '--port', '4501'], {
            env: { ...process.env, NDIGO_READY: ready, NDIGO_MARKER: drained },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const exitCode = new Promise<number>((resolveCode) => proc.once('exit', resolveCode));
        try {
            await waitFor(() => existsSync(ready));
            kill(proc.pid ?? 0, 'SIGTERM');
            await waitFor(() => existsSync(drained));
            expect(await exitCode).toBe(0);
        } finally {
            if (proc.pid !== undefined) {
                try {
                    kill(proc.pid, 'SIGKILL');
                } catch {
                    // already gone
                }
            }
        }
    }, 15_000);

    test('ndigo openapi forwards --out/--format to the app script', async () => {
        const { code, out } = await runCli(
            ['openapi', frontsAppDir, '--out', 'spec.json', '--format', 'yaml'],
            undefined,
            { NDIGO_RELAY_OUT: '' }
        );
        expect(code).toBe(0);
        expect(out).toContain('["--out","spec.json","--format","yaml"]');
    });

    test('db adapter-path commands pass --db through, and the DB url relays', async () => {
        const { code, out } = await runCli(['db', 'list', '--db', 'bar', dbAppDir], undefined, {
            NDIGO_DB_URL: 'postgres://demo',
        });
        expect(code).toBe(0);
        expect(out).toContain('["--db","bar"]');

        for (const sub of ['generate', 'migrate', 'status', 'push', 'pull', 'studio', 'seed', 'rollback']) {
            // oxlint-disable-next-line no-await-in-loop -- sequential CLI spawns keep each db front's output isolated for its own assertion
            const result = await runCli(['db', sub, dbAppDir], undefined, { NDIGO_DB_URL: 'postgres://demo' });
            expect(`${sub}: ${result.code}`).toBe(`${sub}: 0`);
        }
    });

    test('env reports OK/MISSING per key and exits 1 when anything is missing', async () => {
        const absentFile = join(base, 'definitely-not-present.env');
        const partial = await runCli(['env', '--file', absentFile, envInfoAppDir]);
        expect(partial.code).toBe(2);
        expect(partial.err).toContain('env file not found');

        const partialRun = await runCli(['env', envInfoAppDir], undefined, { NDIGO_TEST_PRESENT: 'x' });
        expect(partialRun.out).toContain('OK      NDIGO_TEST_PRESENT');
        expect(partialRun.out).toContain('MISSING NDIGO_TEST_ABSENT');
        expect(partialRun.code).toBe(1);

        const fullRun = await runCli(['env', envInfoAppDir], undefined, {
            NDIGO_TEST_PRESENT: 'x',
            NDIGO_TEST_ABSENT: 'y',
        });
        expect(fullRun.code).toBe(0);
    });

    test('info prints diagnostics and the addressed app packages', async () => {
        const { code, out } = await runCli(['info', envInfoAppDir]);
        expect(code).toBe(0);
        expect(out).toContain('ndigo ');
        expect(out).toContain('node v');
        expect(out).toContain('pnpm ');
        expect(out).toContain('Installed @ndigo packages:');
        expect(out).toContain('@ndigo/demo-pkg  9.9.9');
    });

    test('add rejects an unknown target without installing', async () => {
        const { code, err } = await runCli(['add', 'evil-pkg', frontsAppDir]);
        expect(code).toBe(2);
        expect(err).toContain("unknown capability 'evil-pkg'");
        expect(err).toContain('known capabilities: a2ui, agent-model, agent-surface');
    });

    test('add explains a package no capability composes', async () => {
        const { code, err } = await runCli(['add', '@ndigo/socket', frontsAppDir]);
        expect(code).toBe(2);
        expect(err).toContain('no capability installs @ndigo/socket yet');
    });
});
