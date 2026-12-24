// @vitest-environment node
/**
 * The capability plan/apply engine and `ndigo add`: classification,
 * idempotence, conflicts, JSON contract, exit codes, and rollback.
 */
import { spawn } from 'node:child_process';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    appNameOf,
    applyCapability,
    CapabilityApplyError,
    planCapability,
    resolveCapability,
    resolveCapabilityVariables,
} from '../src/capabilities/apply.js';
import { loadCatalog } from '../src/capabilities/catalog.js';

/** The compiled bin — the nx lane runs build:lib before test. */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');
/** Root oxlint binary, run outside the repo so the repo config does not apply. */
const OXLINT = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    '..',
    'node_modules',
    'oxlint',
    'bin',
    'oxlint'
);

const catalog = loadCatalog();
const surface = catalog.capabilities.find((capability) => capability.id === 'agent-surface');
if (surface === undefined) throw new Error('missing agent-surface capability');

const SURFACE_VARS = {
    appName: 'app',
    configuration: 'FixtureConfiguration',
    configurationFile: 'app-configuration',
};

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createApp(dependencies: Record<string, string> = {}): string {
    const dir = mkdtempSync(join(tmpdir(), 'ndigo-capability-'));
    dirs.push(dir);
    writeFileSync(
        join(dir, 'package.json'),
        `${JSON.stringify(
            { name: '@fixture/app', private: true, type: 'module', scripts: {}, dependencies },
            null,
            2
        )}\n`
    );
    return dir;
}

interface Result {
    readonly code: number;
    readonly out: string;
    readonly err: string;
}

function runProcess(command: string, args: string[], cwd?: string): Promise<Result> {
    const proc = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd });
    const out: string[] = [];
    const err: string[] = [];
    if (proc.stdout !== null) {
        void (async () => {
            for await (const chunk of proc.stdout) out.push(String(chunk));
        })().catch(() => undefined);
    }
    if (proc.stderr !== null) {
        void (async () => {
            for await (const chunk of proc.stderr) err.push(String(chunk));
        })().catch(() => undefined);
    }
    return new Promise<number>((resolveCode) => {
        proc.once('close', resolveCode);
    }).then((code) => ({ code, out: out.join(''), err: err.join('') }));
}

function runCli(args: string[]): Promise<Result> {
    return runProcess(process.execPath, [BIN, ...args]);
}

describe('capability resolution', () => {
    it('accepts a capability id and a package name', () => {
        expect(resolveCapability('agent-surface', catalog.capabilities).id).toBe('agent-surface');
        expect(resolveCapability('@ndigo/mcp', catalog.capabilities).id).toBe('agent-surface');
        expect(resolveCapability('@ndigo/ai-sdk', catalog.capabilities).id).toBe('agent-model');
    });

    it('rejects an unknown id and a package no capability installs', () => {
        expect(() => resolveCapability('nope', catalog.capabilities)).toThrow(/unknown capability 'nope'/u);
        expect(() => resolveCapability('@ndigo/socket', catalog.capabilities)).toThrow(
            /no capability installs @ndigo\/socket yet/u
        );
    });

    it('derives appName from a scoped manifest name', () => {
        expect(appNameOf({ name: '@fixture/app' })).toBe('app');
        expect(appNameOf({ name: 'plain' })).toBe('plain');
        expect(appNameOf(null)).toBeUndefined();
    });

    it('resolves defaults, appName, and explicit assignments', () => {
        expect(resolveCapabilityVariables(surface, undefined, 'demo')).toEqual({ appName: 'demo' });
        expect(resolveCapabilityVariables(surface, ['configuration=App', 'configurationFile=app'], 'demo')).toEqual({
            appName: 'demo',
            configuration: 'App',
            configurationFile: 'app',
        });
    });

    it('rejects malformed and unknown variable assignments', () => {
        expect(() => resolveCapabilityVariables(surface, ['configuration'], 'demo')).toThrow(/expected name=value/u);
        expect(() => resolveCapabilityVariables(surface, ['configuration='], 'demo')).toThrow(/needs a value/u);
        expect(() => resolveCapabilityVariables(surface, ['nope=1'], 'demo')).toThrow(/unknown variable 'nope'/u);
    });
});

describe('plan and apply', () => {
    it('plans writes and edits against an app with the dependency declared', () => {
        const dir = createApp({ '@ndigo/mcp': 'link:../../packages/ndigo-mcp' });
        const execution = planCapability(surface, { dir, mode: 'plan', variables: SURFACE_VARS });

        expect(execution.plan.conflicts).toEqual([]);
        expect(execution.plan.dependencies).toEqual([]);
        expect(execution.plan.steps.map((step) => `${step.op}:${step.status}`)).toEqual([
            'addDependency:satisfied',
            'writeFile:pending',
            'writeFile:pending',
            'editJson:pending',
        ]);
        expect(execution.plan.writes).toEqual([
            { path: 'src/app-preparation.ts', action: 'create' },
            { path: 'src/mcp.ts', action: 'create' },
        ]);
    });

    it('applies the plan and reports nothing to do on the second run', async () => {
        const dir = createApp({ '@ndigo/mcp': 'link:../../packages/ndigo-mcp' });
        const first = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        const applied = await applyCapability(first, { dir });
        expect(applied.written).toEqual(['src/app-preparation.ts', 'src/mcp.ts']);
        expect(applied.edited).toEqual(['package.json#/scripts/mcp']);

        const mcp = readFileSync(join(dir, 'src', 'mcp.ts'), 'utf8');
        expect(mcp).toContain("import { FixtureConfiguration } from './app-configuration';");
        expect(mcp).toContain("name: 'app'");
        expect((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts: object }).scripts).toEqual({
            mcp: 'tsx src/mcp.ts',
        });

        const second = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        expect(second.plan.writes).toEqual([]);
        expect(second.plan.steps.every((step) => step.status === 'satisfied')).toBe(true);
        expect(await applyCapability(second, { dir })).toEqual({
            written: [],
            edited: [],
            installed: [],
            skipped: [],
        });
    });

    it('applies authentication and mounts it through assemblies.json', async () => {
        const dir = createApp({ '@ndigo/auth-core': 'x', '@ndigo/auth-server': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'assemblies.json'), '{"configurations":{},"beforeStart":{}}\n');
        const auth = catalog.capabilities.find((capability) => capability.id === 'authentication');
        if (auth === undefined) throw new Error('missing authentication capability');
        const execution = planCapability(auth, {
            dir,
            mode: 'apply',
            variables: { appName: 'app', application: 'createApp', applicationFile: 'application' },
        });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual([
            'src/auth.ts',
            'src/auth-controller.ts',
            'src/auth-configuration.ts',
            'src/auth-verify.ts',
        ]);
        expect(applied.edited).toEqual([
            'src/assemblies.json#/configurations/auth',
            'src/assemblies.json#/beforeStart/auth',
            'package.json#/scripts/auth:verify',
        ]);
        const assemblies = JSON.parse(readFileSync(join(dir, 'src', 'assemblies.json'), 'utf8')) as {
            configurations: Record<string, string>;
            beforeStart: Record<string, { module: string; export: string }>;
        };
        expect(assemblies.configurations.auth).toBe('./auth-configuration.js');
        expect(assemblies.beforeStart.auth).toEqual({ module: './auth.js', export: 'installAuthInterceptors' });
        // The Node-only scrypt encoder lives on the /scrypt subpath, not the browser-safe root barrel.
        expect(readFileSync(join(dir, 'src', 'auth.ts'), 'utf8')).toContain(
            "import { ScryptPasswordEncoder } from '@ndigo/auth-core/scrypt';"
        );
    });

    it('applies persistence and mounts it through assemblies.json', async () => {
        const dir = createApp({ '@ndigo/orm': 'x', '@ndigo/orm-drizzle': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'assemblies.json'), '{"configurations":{},"beforeStart":{}}\n');
        const persistence = catalog.capabilities.find((capability) => capability.id === 'persistence');
        if (persistence === undefined) throw new Error('missing persistence capability');
        const execution = planCapability(persistence, {
            dir,
            mode: 'apply',
            variables: { appName: 'app', application: 'createApp', applicationFile: 'application' },
        });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual([
            'src/entities/item.ts',
            'src/persistence/item-datasource.ts',
            'src/persistence/item-repository.ts',
            'src/persistence/item-configuration.ts',
            'src/persistence/item-bootstrap.ts',
            'src/persistence/migrations/0001-create-items.ts',
            'src/persistence/item-verify.ts',
        ]);
        expect(applied.edited).toEqual([
            'src/assemblies.json#/configurations/persistence',
            'src/assemblies.json#/beforeStart/persistence',
            'package.json#/scripts/persistence:verify',
        ]);
        const assemblies = JSON.parse(readFileSync(join(dir, 'src', 'assemblies.json'), 'utf8')) as {
            configurations: Record<string, string>;
            beforeStart: Record<string, { module: string; export: string }>;
        };
        expect(assemblies.configurations.persistence).toBe('./persistence/item-configuration.js');
        expect(assemblies.beforeStart.persistence).toEqual({
            module: './persistence/item-bootstrap.js',
            export: 'migrateItemSchema',
        });
    });

    it('applies authorization and mounts the protected controller', async () => {
        const dir = createApp({ '@ndigo/auth-core': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'assemblies.json'), '{"configurations":{},"beforeStart":{}}\n');
        const authorization = catalog.capabilities.find((capability) => capability.id === 'authorization');
        if (authorization === undefined) throw new Error('missing authorization capability');
        const execution = planCapability(authorization, {
            dir,
            mode: 'apply',
            variables: { appName: 'app', application: 'createApp', applicationFile: 'application' },
        });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual([
            'src/protected-controller.ts',
            'src/protected-configuration.ts',
            'src/authorization-verify.ts',
        ]);
        expect(applied.edited).toEqual([
            'src/assemblies.json#/configurations/authorization',
            'package.json#/scripts/authorization:verify',
        ]);
        expect(JSON.parse(readFileSync(join(dir, 'src', 'assemblies.json'), 'utf8')).configurations.authorization).toBe(
            './protected-configuration.js'
        );
    });

    it('applies sse-stream and mounts the feed configuration', async () => {
        const dir = createApp({ '@ndigo/platform-node': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'assemblies.json'), '{"configurations":{},"beforeStart":{}}\n');
        const sse = catalog.capabilities.find((capability) => capability.id === 'sse-stream');
        if (sse === undefined) throw new Error('missing sse-stream capability');
        const execution = planCapability(sse, {
            dir,
            mode: 'apply',
            variables: { appName: 'app', application: 'createApp', applicationFile: 'application' },
        });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual([
            'src/events/event-stream.ts',
            'src/events/feed-controller.ts',
            'src/events/feed-configuration.ts',
            'src/events/sse-verify.ts',
        ]);
        expect(applied.edited).toEqual(['src/assemblies.json#/configurations/sse', 'package.json#/scripts/sse:verify']);
        expect(JSON.parse(readFileSync(join(dir, 'src', 'assemblies.json'), 'utf8')).configurations.sse).toBe(
            './events/feed-configuration.js'
        );
    });

    it('applies background-jobs with its behavioral verifier', async () => {
        const dir = createApp({ '@ndigo/jobs': 'x' });
        const jobs = catalog.capabilities.find((capability) => capability.id === 'background-jobs');
        if (jobs === undefined) throw new Error('missing background-jobs capability');
        const execution = planCapability(jobs, { dir, mode: 'apply', variables: {} });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual(['src/jobs.ts', 'src/jobs-verify.ts']);
        expect(applied.edited).toEqual(['package.json#/scripts/jobs:verify']);
        expect(readFileSync(join(dir, 'src', 'jobs-verify.ts'), 'utf8')).toContain('jobs.verify.probe');
    });

    it('applies agent-model with its behavioral verifier', async () => {
        const dir = createApp({ '@ndigo/ai': 'x', '@ndigo/ai-sdk': 'x' });
        const model = catalog.capabilities.find((capability) => capability.id === 'agent-model');
        if (model === undefined) throw new Error('missing agent-model capability');
        const execution = planCapability(model, { dir, mode: 'apply', variables: {} });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual(['src/ai-config.ts', 'src/ai-verify.ts']);
        expect(applied.edited).toEqual(['package.json#/scripts/agent-model:verify']);
        expect(readFileSync(join(dir, 'src', 'ai-verify.ts'), 'utf8')).toContain('max-steps');

        // Run from the temp app so the repo's config does not govern the
        // generated files: a fresh apply must have no unused-import warnings.
        const lint = await runProcess(
            process.execPath,
            [OXLINT, '--deny', 'no-unused-vars', 'src/ai-config.ts', 'src/ai-verify.ts'],
            dir
        );
        expect(lint.code, `${lint.out}${lint.err}`).toBe(0);
    });

    it('applies http-api and mounts the sample controller', async () => {
        const dir = createApp({ '@ndigo/dispatcher': 'x', '@ndigo/platform-node': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'assemblies.json'), '{"configurations":{},"beforeStart":{}}\n');
        const httpApi = catalog.capabilities.find((capability) => capability.id === 'http-api');
        if (httpApi === undefined) throw new Error('missing http-api capability');
        const execution = planCapability(httpApi, {
            dir,
            mode: 'apply',
            variables: { appName: 'app', application: 'createApp', applicationFile: 'application' },
        });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual([
            'src/notes-controller.ts',
            'src/notes-configuration.ts',
            'src/notes-verify.ts',
        ]);
        expect(applied.edited).toEqual([
            'src/assemblies.json#/configurations/http-api',
            'package.json#/scripts/http-api:verify',
        ]);
        expect(JSON.parse(readFileSync(join(dir, 'src', 'assemblies.json'), 'utf8')).configurations['http-api']).toBe(
            './notes-configuration.js'
        );
    });

    it('applies scheduled-jobs and mounts the task configuration', async () => {
        const dir = createApp({ '@ndigo/scheduler': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'assemblies.json'), '{"configurations":{},"beforeStart":{}}\n');
        const scheduled = catalog.capabilities.find((capability) => capability.id === 'scheduled-jobs');
        if (scheduled === undefined) throw new Error('missing scheduled-jobs capability');
        const execution = planCapability(scheduled, {
            dir,
            mode: 'apply',
            variables: { appName: 'app', application: 'createApp', applicationFile: 'application' },
        });
        const applied = await applyCapability(execution, { dir, skipInstall: true });
        expect(applied.written).toEqual([
            'src/scheduled-task.ts',
            'src/scheduled-configuration.ts',
            'src/scheduled-verify.ts',
        ]);
        expect(applied.edited).toEqual([
            'src/assemblies.json#/configurations/scheduled-jobs',
            'package.json#/scripts/scheduled-jobs:verify',
        ]);
        expect(
            JSON.parse(readFileSync(join(dir, 'src', 'assemblies.json'), 'utf8')).configurations['scheduled-jobs']
        ).toBe('./scheduled-configuration.js');
    });

    it('plans missing dependencies without installing when asked to skip', async () => {
        const dir = createApp();
        const execution = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        expect(execution.plan.dependencies).toEqual(['@ndigo/mcp']);
        expect(execution.plan.steps[0]?.status).toBe('pending');

        const result = await applyCapability(execution, { dir, skipInstall: true });
        expect(result.installed).toEqual([]);
        expect(result.skipped).toEqual(['@ndigo/mcp']);
    });

    it('conflicts on a different existing file and forces the update', () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'mcp.ts'), '// hand-written\n');

        const conflict = planCapability(surface, { dir, mode: 'plan', variables: SURFACE_VARS });
        expect(
            conflict.plan.steps.find((step) => step.op === 'writeFile' && step.target === 'src/mcp.ts')?.status
        ).toBe('conflict');
        expect(conflict.plan.writes).toEqual([{ path: 'src/app-preparation.ts', action: 'create' }]);

        const forced = planCapability(surface, { dir, mode: 'plan', variables: SURFACE_VARS, force: true });
        expect(forced.plan.writes).toEqual([
            { path: 'src/app-preparation.ts', action: 'create' },
            { path: 'src/mcp.ts', action: 'update' },
        ]);
    });

    it('conflicts on a different JSON value and forces the update', () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        writeFileSync(
            join(dir, 'package.json'),
            `${JSON.stringify({ name: 'fixture', scripts: { mcp: 'node other.mjs' }, dependencies: { '@ndigo/mcp': 'x' } }, null, 2)}\n`
        );

        const conflict = planCapability(surface, { dir, mode: 'plan', variables: SURFACE_VARS });
        expect(conflict.plan.steps.find((step) => step.op === 'editJson')?.status).toBe('conflict');
        expect(conflict.plan.conflicts).toContain(
            'package.json#/scripts/mcp already has a different value (use --force)'
        );

        const forced = planCapability(surface, { dir, mode: 'plan', variables: SURFACE_VARS, force: true });
        expect(forced.plan.steps.find((step) => step.op === 'editJson')?.status).toBe('pending');
    });

    it('reports unresolved template variables as conflicts', () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const execution = planCapability(surface, { dir, mode: 'plan', variables: { appName: 'fixture' } });
        expect(execution.plan.conflicts).toEqual([
            'unresolved variable "{{configuration}}" in src/mcp.ts (pass --var configuration=…)',
            'unresolved variable "{{configurationFile}}" in src/mcp.ts (pass --var configurationFile=…)',
        ]);
        expect(execution.plan.writes).toEqual([{ path: 'src/app-preparation.ts', action: 'create' }]);
    });

    it('refuses paths outside the application', () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const unsafe = {
            ...surface,
            ops: [{ op: 'writeFile' as const, template: 'templates/mcp.ts.tmpl', path: '../x.ts' }],
        };
        expect(planCapability(unsafe, { dir, mode: 'plan', variables: SURFACE_VARS }).plan.conflicts).toContain(
            'refusing to write outside the application: "../x.ts"'
        );
    });
});

describe('ndigo add', () => {
    it('emits a deterministic plan document by default', async () => {
        const dir = createApp({ '@ndigo/mcp': 'link:../../packages/ndigo-mcp' });
        const result = await runCli([
            'add',
            'agent-surface',
            '--json',
            '--var',
            'configuration=FixtureConfiguration',
            '--var',
            'configurationFile=app-configuration',
            dir,
        ]);
        expect(result.code).toBe(0);
        const document = JSON.parse(result.out) as {
            capability: string;
            mode: string;
            steps: { op: string; status: string }[];
            conflicts: string[];
            writes: { path: string }[];
            variables: Record<string, string>;
        };
        expect(document.capability).toBe('agent-surface');
        expect(document.mode).toBe('plan');
        expect(document.conflicts).toEqual([]);
        expect(document.writes).toEqual([
            { path: 'src/app-preparation.ts', action: 'create' },
            { path: 'src/mcp.ts', action: 'create' },
        ]);
        expect(document.variables).toEqual(SURFACE_VARS);
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
    });

    it('applies with --apply and reports the result', async () => {
        const dir = createApp({ '@ndigo/mcp': 'link:../../packages/ndigo-mcp' });
        const result = await runCli([
            'add',
            'agent-surface',
            '--apply',
            '--json',
            '--var',
            'configuration=FixtureConfiguration',
            '--var',
            'configurationFile=app-configuration',
            dir,
        ]);
        expect(result.code).toBe(0);
        const document = JSON.parse(result.out) as { applied: boolean; written: string[]; edited: string[] };
        expect(document.applied).toBe(true);
        expect(document.written).toEqual(['src/app-preparation.ts', 'src/mcp.ts']);
        expect(document.edited).toEqual(['package.json#/scripts/mcp']);
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(true);
    });

    it('resolves a package name to its capability', async () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const result = await runCli(['add', '@ndigo/mcp', '--json', dir]);
        expect(result.code).toBe(0);
        expect((JSON.parse(result.out) as { capability: string }).capability).toBe('agent-surface');
    });

    it('exits 2 for an unknown target and 1 for apply conflicts', async () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const unknown = await runCli(['add', 'nope', dir]);
        expect(unknown.code).toBe(2);
        expect(unknown.err).toContain("unknown capability 'nope'");

        writeFileSync(
            join(dir, 'package.json'),
            `${JSON.stringify({ name: 'fixture', scripts: { mcp: 'node other.mjs' }, dependencies: { '@ndigo/mcp': 'x' } }, null, 2)}\n`
        );
        const conflict = await runCli([
            'add',
            'agent-surface',
            '--apply',
            '--var',
            'configuration=FixtureConfiguration',
            '--var',
            'configurationFile=app-configuration',
            dir,
        ]);
        expect(conflict.code).toBe(1);
        expect(conflict.err).toContain('package.json#/scripts/mcp already has a different value (use --force)');

        const json = await runCli([
            'add',
            'agent-surface',
            '--apply',
            '--json',
            '--var',
            'configuration=FixtureConfiguration',
            '--var',
            'configurationFile=app-configuration',
            dir,
        ]);
        expect(json.code).toBe(1);
        expect(JSON.parse(json.out)).toMatchObject({
            mode: 'apply',
            applied: false,
            conflicts: ['package.json#/scripts/mcp already has a different value (use --force)'],
        });
    });
});

describe('transactional apply', () => {
    /** A directory holding an `npm` executable that exits with `code`. */
    function fakeNpm(exitCode: number): string {
        const bin = mkdtempSync(join(tmpdir(), 'ndigo-fake-pm-'));
        dirs.push(bin);
        const script = join(bin, 'npm');
        writeFileSync(script, `#!/usr/bin/env node\nprocess.exit(${exitCode});\n`);
        chmodSync(script, 0o755);
        return bin;
    }

    /** Every temp file the transaction may have left behind. */
    function tempFiles(dir: string): string[] {
        const found: string[] = [];
        const walk = (current: string): void => {
            for (const entry of readdirSync(current, { withFileTypes: true })) {
                const absolute = join(current, entry.name);
                if (entry.name.endsWith('.ndigo-tmp')) found.push(absolute);
                else if (entry.isDirectory() && entry.name !== 'node_modules') walk(absolute);
            }
        };
        walk(dir);
        return found;
    }

    it('restores the application when the package manager fails', async () => {
        const dir = createApp();
        const before = readFileSync(join(dir, 'package.json'), 'utf8');
        const bin = fakeNpm(1);
        const savedPath = process.env.PATH;
        process.env.PATH = `${bin}:${savedPath}`;
        try {
            const execution = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
            await expect(applyCapability(execution, { dir })).rejects.toMatchObject({
                name: 'CapabilityApplyError',
                step: 'install',
                rolledBack: true,
                // The pre-1.0 resolution hint rides on @ndigo/* install failures.
                message: expect.stringContaining('consumer mirror'),
            });
        } finally {
            process.env.PATH = savedPath;
        }
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
        expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
        expect(tempFiles(dir)).toEqual([]);
    });

    it('restores the application when a staged write fails', async () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const before = readFileSync(join(dir, 'package.json'), 'utf8');
        const execution = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        chmodSync(dir, 0o500); // the directory refuses the new src/ directory
        try {
            await expect(applyCapability(execution, { dir })).rejects.toMatchObject({
                step: 'write',
                rolledBack: true,
            });
        } finally {
            chmodSync(dir, 0o700);
        }
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
        expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
        expect(tempFiles(dir)).toEqual([]);
    });

    it('rolls back created files when the JSON write fails', async () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const before = readFileSync(join(dir, 'package.json'), 'utf8');
        const execution = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        mkdirSync(join(dir, 'src'), { recursive: true });
        chmodSync(dir, 0o500); // src is writable, but the dir refuses the package.json temp file
        try {
            await expect(applyCapability(execution, { dir })).rejects.toMatchObject({ step: 'write' });
        } finally {
            chmodSync(dir, 0o700);
        }
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
        expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
        expect(tempFiles(dir)).toEqual([]);
    });

    it('refuses to apply over a file that changed since the plan', async () => {
        const dir = createApp({ '@ndigo/mcp': 'x' });
        const before = readFileSync(join(dir, 'package.json'), 'utf8');
        const execution = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        writeFileSync(
            join(dir, 'package.json'),
            `${JSON.stringify({ name: '@fixture/app', private: true, description: 'edited after planning' }, null, 2)}\n`
        );

        await expect(applyCapability(execution, { dir })).rejects.toThrow(/changed since the plan/u);
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
        expect(readFileSync(join(dir, 'package.json'), 'utf8')).not.toBe(before); // the concurrent edit survives
        expect(tempFiles(dir)).toEqual([]);
    });

    it('reports the rollback in the JSON document', async () => {
        const dir = createApp();
        const bin = fakeNpm(1);
        const savedPath = process.env.PATH;
        process.env.PATH = `${bin}:${savedPath}`;
        try {
            const result = await runCli([
                'add',
                'agent-surface',
                '--apply',
                '--json',
                '--var',
                'configuration=FixtureConfiguration',
                '--var',
                'configurationFile=app-configuration',
                dir,
            ]);
            expect(result.code).toBe(1);
            const document = JSON.parse(result.out) as {
                applied: boolean;
                rolledBack: boolean;
                failedStep: string;
                error: string;
            };
            expect(document.applied).toBe(false);
            expect(document.rolledBack).toBe(true);
            expect(document.failedStep).toBe('install');
            expect(document.error).toContain('npm install failed');
            expect(document.error).toContain('consumer mirror');
        } finally {
            process.env.PATH = savedPath;
        }
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
    });

    it('leaves no temp files behind on success', async () => {
        const dir = createApp({ '@ndigo/mcp': 'link:../../packages/ndigo-mcp' });
        const execution = planCapability(surface, { dir, mode: 'apply', variables: SURFACE_VARS });
        await applyCapability(execution, { dir });
        expect(tempFiles(dir)).toEqual([]);
    });
});
