// @vitest-environment node
/**
 * In-memory MCP client/server specs for `ndigo mcp`: the static tool set,
 * read-only gating, and the manifest/log/target/rule tools.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppServer, startAppServer } from '../src/mcp/server.js';
import type { AppServerOptions } from '../src/mcp/server.js';
import { buildCliApp } from '../src/index.js';

/** The compiled bin — the nx lane runs build:lib before test. */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');

const MANIFEST = {
    version: 1,
    generatedAt: '2026-11-09T00:00:00.000Z',
    app: { name: 'fixture', profiles: ['test'] },
    routes: [{ name: 'greeting', path: '/greeting' }],
    mappings: [],
    config: [
        { key: 'server.port', type: 'number', hasValue: true },
        { key: 'secrets.key', type: 'string', hasValue: false },
    ],
};

const dirs: string[] = [];
let close: (() => Promise<void>) | undefined;

afterEach(async () => {
    await close?.();
    close = undefined;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    delete process.env['NDIGO_DOCS_DIR'];
});

function createApp(options: { inspect?: boolean; mcp?: boolean } = {}): string {
    const dir = mkdtempSync(join(tmpdir(), 'ndigo-mcp-'));
    dirs.push(dir);
    const scripts: Record<string, string> = {
        inspect: 'node inspect.mjs',
        build: 'node target.mjs',
        test: 'node target.mjs',
        lint: 'node target.mjs',
    };
    if (options.inspect === false) delete scripts['inspect'];
    if (options.mcp === true) {
        scripts['mcp'] = 'node silent.mjs';
        writeFileSync(join(dir, 'silent.mjs'), '');
    }
    writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'fixture', type: 'module', private: true, scripts }, null, 2)
    );
    writeFileSync(join(dir, 'inspect.mjs'), `process.stdout.write(${JSON.stringify(JSON.stringify(MANIFEST))});\n`);
    writeFileSync(
        join(dir, 'target.mjs'),
        "process.stdout.write('target ran\\n');\nprocess.stderr.write('target noted\\n');\n"
    );
    mkdirSync(join(dir, 'logs'));
    writeFileSync(join(dir, 'logs', 'app.log'), 'one\ntwo\nthree\n');
    return dir;
}

async function connect(options: AppServerOptions): Promise<Client> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createAppServer(options);
    const client = new Client({ name: 'ndigo-mcp-test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    close = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function textOf(result: CallToolResult): string {
    const block = result.content.find((entry) => entry.type === 'text');
    return block?.type === 'text' ? block.text : '';
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, CallToolResultSchema));
    const text = textOf(result);
    if (result.isError === true) throw new Error(text);
    return JSON.parse(text) as unknown;
}

async function callError(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, CallToolResultSchema));
    if (result.isError !== true) throw new Error(`expected ${name} to fail`);
    return textOf(result);
}

function toolNames(client: Client): Promise<string[]> {
    return client.listTools().then((result) => result.tools.map((tool) => tool.name).sort());
}

describe('ndigo mcp', () => {
    it('lists the static tool set without get_commands', async () => {
        const client = await connect({ dir: createApp() });
        expect(await toolNames(client)).toEqual([
            'apply_capability',
            'get_best_practices',
            'get_capability',
            'get_commands',
            'get_config_keys',
            'get_logs',
            'get_manifest',
            'get_routes',
            'list_capabilities',
            'plan_capability',
            'record_rule',
            'run_doctor',
            'run_target',
            'run_verify',
        ]);
    });

    it('omits mutating tools in read-only mode', async () => {
        const client = await connect({ dir: createApp(), readOnly: true });
        const names = await toolNames(client);
        expect(names).toContain('get_manifest');
        expect(names).toContain('plan_capability');
        expect(names).not.toContain('apply_capability');
        expect(names).not.toContain('run_target');
        expect(names).not.toContain('record_rule');
        expect(names).not.toContain('run_verify');
    });

    it('answers get_manifest, get_routes, and get_config_keys', async () => {
        const client = await connect({ dir: createApp() });

        expect(await call(client, 'get_manifest', {})).toEqual(MANIFEST);
        expect(await call(client, 'get_routes', {})).toEqual({ routes: MANIFEST.routes });
        expect(await call(client, 'get_config_keys', {})).toEqual({ keys: MANIFEST.config });
    });

    it('serves the capability catalog read-only', async () => {
        const client = await connect({ dir: createApp(), readOnly: true });
        const index = (await call(client, 'list_capabilities', {})) as {
            count: number;
            entries: { id: string; kind: string }[];
        };
        expect(index.count).toBe(index.entries.length);
        expect(index.entries.find((entry) => entry.id === 'agent-surface')?.kind).toBe('capability');

        const surface = (await call(client, 'get_capability', { id: 'agent-surface' })) as {
            packages: string[];
            ops: { op: string }[];
        };
        expect(surface.packages).toEqual(['@ndigo/mcp']);
        expect(surface.ops.map((op) => op.op)).toContain('addDependency');
    });

    it('returns the command index through get_commands', async () => {
        buildCliApp();
        const client = await connect({ dir: createApp() });
        const index = (await call(client, 'get_commands', {})) as {
            commands: { command: string; flags: { name: string }[]; positionals: { name: string }[] }[];
            families?: { command: string; defaultCommand?: string }[];
        };
        expect(index.commands.map((entry) => entry.command)).toContain('commands');
        expect(index.commands.map((entry) => entry.command)).toContain('capabilities');
        const mcp = index.commands.find((entry) => entry.command === 'mcp');
        expect(mcp?.flags.map((flag) => flag.name)).toEqual(['readOnly', 'live']);
        expect(mcp?.positionals.map((positional) => positional.name)).toEqual(['dir']);
        const families = index.families?.map((family) => family.command);
        expect(families).toEqual(['lint', 'ai', 'ui', 'db', 'secrets']);
        expect(index.families?.find((family) => family.command === 'lint')?.defaultCommand).toBe('lint run');
    });

    it('reports a missing inspect script with the hint', async () => {
        const client = await connect({ dir: createApp({ inspect: false }) });
        const message = await callError(client, 'get_manifest', {});
        expect(message).toContain('no "inspect" script');
        expect(message).toContain('');
    });

    it('tails the application log', async () => {
        const dir = createApp();
        const client = await connect({ dir });
        expect(await call(client, 'get_logs', { lines: 2 })).toEqual({
            file: join(dir, 'logs', 'app.log'),
            lines: 2,
            content: 'two\nthree\n',
        });
    });

    it('runs a target and captures both streams', async () => {
        const client = await connect({ dir: createApp() });
        expect(await call(client, 'run_target', { target: 'build' })).toEqual({
            target: 'build',
            exitCode: 0,
            stdout: 'target ran\n',
            stderr: 'target noted\n',
        });
    });

    it('records rules, refuses silent overwrites, and regenerates the index', async () => {
        const dir = createApp();
        const client = await connect({ dir });

        expect(await call(client, 'record_rule', { name: 'Prefer signals', rule: 'Use signals for state.' })).toEqual({
            path: join('.ndigo', 'rules', 'prefer-signals.md'),
            index: join('.ndigo', 'rules', 'INDEX.md'),
        });
        expect(readFileSync(join(dir, '.ndigo', 'rules', 'prefer-signals.md'), 'utf8')).toBe(
            '# Prefer signals\n\nUse signals for state.\n'
        );

        const refusal = await callError(client, 'record_rule', { name: 'Prefer signals', rule: 'Changed.' });
        expect(refusal).toContain('refusing to overwrite');

        await call(client, 'record_rule', { name: 'Route naming', rule: 'Name routes by resource.' });
        expect(readFileSync(join(dir, '.ndigo', 'rules', 'INDEX.md'), 'utf8')).toBe(
            '# Application rules\n\n- [Prefer signals](prefer-signals.md)\n- [Route naming](route-naming.md)\n'
        );

        await call(client, 'record_rule', { name: 'Prefer signals', rule: 'Changed.', replace: true });
        expect(readFileSync(join(dir, '.ndigo', 'rules', 'prefer-signals.md'), 'utf8')).toBe(
            '# Prefer signals\n\nChanged.\n'
        );
    });

    it('indexes best-practice sections and expands a matching topic', async () => {
        const dir = createApp();
        const docs = mkdtempSync(join(tmpdir(), 'ndigo-docs-'));
        dirs.push(docs);
        writeFileSync(
            join(docs, 'STYLE_GUIDE.md'),
            '# Style\n\n## Naming\n\nUse camelCase.\n\n## Modules\n\nOne per file.\n'
        );
        writeFileSync(join(docs, 'ARCHITECTURE.md'), '# Architecture\n\n## Worktrees\n\nOne per session.\n');
        process.env['NDIGO_DOCS_DIR'] = docs;
        const client = await connect({ dir });

        const index = (await call(client, 'get_best_practices', {})) as {
            sources: string[];
            sections: { title: string; content: string }[];
        };
        expect(index.sources).toEqual([join(docs, 'STYLE_GUIDE.md'), join(docs, 'ARCHITECTURE.md')]);
        expect(index.sections).toEqual([
            { title: 'Naming', content: '' },
            { title: 'Modules', content: '' },
            { title: 'Worktrees', content: '' },
        ]);

        const naming = (await call(client, 'get_best_practices', { topic: 'naming' })) as {
            sections: { title: string; content: string }[];
        };
        expect(naming.sections).toEqual([{ title: 'Naming', content: 'Use camelCase.' }]);
    });

    it('runs the diagnostics for the application directory', async () => {
        const dir = createApp();
        const client = await connect({ dir });
        const report = (await call(client, 'run_doctor', {})) as {
            ok: boolean;
            exitCode: number;
            rows: string[];
            failures: string[];
        };
        expect(report.rows).toContain(`cwd ${dir}`);
        expect(report.ok).toBe(report.failures.length === 0);
    });

    it('rejects live mode without an mcp script', async () => {
        await expect(startAppServer({ dir: createApp(), live: true })).rejects.toThrow(/no "mcp" script/u);
    });

    it('rejects read-only with the live profile', async () => {
        await expect(startAppServer({ dir: createApp({ mcp: true }), live: true, readOnly: true })).rejects.toThrow(
            /readOnly applies/u
        );
    });

    it('delegates live mode to the application mcp script', async () => {
        await startAppServer({ dir: createApp({ mcp: true }), live: true });
        expect(process.exitCode).toBe(0);
    });
});

describe('capability authoring parity', () => {
    // The dependency is never resolved — declaring it satisfies the
    // addDependency step, so the apply runs without a package manager.
    const SATISFIED_DEPS = { '@ndigo/mcp': 'workspace:*' };
    const SURFACE_VARS = ['configuration=FixtureConfiguration', 'configurationFile=app-configuration'];

    interface CliResult {
        readonly code: number;
        readonly out: string;
        readonly err: string;
    }

    function runCli(args: string[]): Promise<CliResult> {
        return new Promise((resolvePromise) => {
            const proc = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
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
            proc.once('close', (code) => resolvePromise({ code: code ?? -1, out: out.join(''), err: err.join('') }));
        });
    }

    function createCapableApp(): string {
        const dir = createApp();
        const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
        manifest['dependencies'] = SATISFIED_DEPS;
        writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        return dir;
    }

    it('plan_capability returns the same document as ndigo add --json', async () => {
        const dir = createCapableApp();
        const client = await connect({ dir });
        const viaMcp = (await call(client, 'plan_capability', {
            capability: 'agent-surface',
            variable: SURFACE_VARS,
        })) as Record<string, unknown>;

        const viaCliArgs = [
            'add',
            'agent-surface',
            '--json',
            ...SURFACE_VARS.flatMap((value) => ['--var', value]),
            dir,
        ];
        const viaCli = await runCli(viaCliArgs);
        expect(viaCli.code, `${viaCli.err} | args: ${JSON.stringify(viaCliArgs)}`).toBe(0);
        expect(viaMcp).toEqual(JSON.parse(viaCli.out) as Record<string, unknown>);
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(false);
    });

    it('apply_capability returns the same document as ndigo add --apply --json', async () => {
        const dir = createCapableApp();
        const client = await connect({ dir });
        const viaMcp = (await call(client, 'apply_capability', {
            capability: 'agent-surface',
            variable: SURFACE_VARS,
        })) as Record<string, unknown>;
        await client.close();
        close = undefined;

        const viaCli = await runCli([
            'add',
            'agent-surface',
            '--apply',
            '--json',
            ...SURFACE_VARS.flatMap((value) => ['--var', value]),
            dir,
        ]);
        expect(viaCli.code, viaCli.err).toBe(0);
        // The second run (the CLI's) reports nothing to do — the MCP apply
        // already wrote everything — and its all-satisfied plan is the state
        // the MCP plan reports on the same applied app.
        expect(viaCli.out).toContain('"applied": false');
        expect(viaMcp['applied'], JSON.stringify(viaMcp)).toBe(true);
        expect(existsSync(join(dir, 'src', 'mcp.ts'))).toBe(true);
        expect(viaMcp['edited']).toEqual(['package.json#/scripts/mcp']);

        const after = await connect({ dir });
        const viaMcpAfter = (await call(after, 'plan_capability', {
            capability: 'agent-surface',
            variable: SURFACE_VARS,
        })) as { steps: { status: string }[]; dependencies: string[] };
        expect(viaMcpAfter.steps.every((step) => step.status === 'satisfied')).toBe(true);
        expect(viaMcpAfter.dependencies).toEqual([]);
    });

    it('apply_capability reports conflicts as an error without writing', async () => {
        const dir = createCapableApp();
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(join(dir, 'src', 'mcp.ts'), '// hand-written\n');
        const client = await connect({ dir });

        const message = await callError(client, 'apply_capability', {
            capability: 'agent-surface',
            variable: SURFACE_VARS,
        });
        expect(message).toContain('already exists with different content');
        expect(readFileSync(join(dir, 'src', 'mcp.ts'), 'utf8')).toBe('// hand-written\n');
    });

    it('run_verify returns the verification report shape', async () => {
        const dir = createApp();
        const client = await connect({ dir });
        const report = (await call(client, 'run_verify', { capability: 'agent-surface' })) as {
            ok: boolean;
            app: string;
            capability: string;
            checks: { id: string; status: string }[];
            summary: { pass: number; fail: number; skip: number };
        };
        expect(report.app).toBe(dir);
        expect(report.capability).toBe('agent-surface');
        expect(report.checks.map((check) => check.id)).toEqual([
            'doctor',
            'route-parity:*',
            'mcp-stdio:tools/list',
            'mcp-stdio:tools/call',
            'mcp-http:*',
        ]);
        expect(report.summary.pass + report.summary.fail + report.summary.skip).toBe(report.checks.length);
        expect(report.ok).toBe(report.summary.fail === 0);
    });
});
