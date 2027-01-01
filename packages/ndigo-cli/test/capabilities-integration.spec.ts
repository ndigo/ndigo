// @vitest-environment node
/**
 * Capability apply against a real fixture app: workspace packages linked by
 * path, the generated stdio server answering MCP, and `ndigo inspect`.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = resolve(TEST_DIR, '..');
const ROOT = resolve(PACKAGE_DIR, '..', '..');
const BIN = join(PACKAGE_DIR, 'bin', 'run.js');
const TSX_IMPORT = pathToFileURL(join(ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const FIXTURE = join(TEST_DIR, 'fixtures', 'capability-app');

/** Packages the fixture declares, resolved to the workspace tree by `link:`. */
const LINKED = [
    'boot',
    'cache',
    'context',
    'dispatcher',
    'inspect',
    'jobs',
    'mcp',
    'platform-node',
    'ai',
    'ai-sdk',
    'redis',
    'view-webcomponent',
];

let app: string;

interface Result {
    readonly code: number;
    readonly out: string;
    readonly err: string;
}

function capture(proc: ReturnType<typeof spawn>): Promise<Result> {
    const out: string[] = [];
    const err: string[] = [];
    // Hoisted into locals: the narrowing from the null checks below does not
    // reach the `for await` closures through the mutable property access.
    const stdout = proc.stdout;
    const stderr = proc.stderr;
    if (stdout !== null) {
        void (async () => {
            for await (const chunk of stdout) out.push(String(chunk));
        })().catch(() => undefined);
    }
    if (stderr !== null) {
        void (async () => {
            for await (const chunk of stderr) err.push(String(chunk));
        })().catch(() => undefined);
    }
    return new Promise<number>((resolveCode) => {
        proc.once('close', resolveCode);
    }).then((code) => ({ code, out: out.join(''), err: err.join('') }));
}

function runCli(args: string[]): Promise<Result> {
    return capture(spawn(process.execPath, [BIN, ...args], { cwd: app, stdio: ['ignore', 'pipe', 'pipe'] }));
}

function runTsx(file: string): Promise<Result> {
    return capture(
        spawn(process.execPath, ['--import', TSX_IMPORT, file], { cwd: app, stdio: ['ignore', 'pipe', 'pipe'] })
    );
}

function linkPackage(name: string, target: string): void {
    const link = join(app, 'node_modules', name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, 'dir');
}

beforeAll(() => {
    app = mkdtempSync(join(tmpdir(), 'ndigo-capability-app-'));
    cpSync(FIXTURE, app, { recursive: true });

    const dependencies: Record<string, string> = {};
    for (const name of LINKED) {
        const target = join(ROOT, 'packages', `ndigo-${name}`);
        dependencies[`@ndigo/${name}`] = `link:${target}`;
        linkPackage(`@ndigo/${name}`, target);
    }
    const polyfill = join(ROOT, 'node_modules', '@tsmetadata', 'polyfill');
    dependencies['@tsmetadata/polyfill'] = `link:${polyfill}`;
    linkPackage('@tsmetadata/polyfill', polyfill);
    mkdirSync(join(app, 'node_modules', '.bin'), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules', '.bin', 'tsx'), join(app, 'node_modules', '.bin', 'tsx'));

    // A scaffolded app ships zod; the agent-model verifier validates with it.
    // Resolved through the package that declares it, so the pnpm layout stays
    // out of the fixture.
    const zod = dirname(createRequire(join(ROOT, 'packages', 'ndigo-ai', 'package.json')).resolve('zod'));
    dependencies['zod'] = `link:${zod}`;
    linkPackage('zod', zod);

    writeFileSync(
        join(app, 'package.json'),
        `${JSON.stringify(
            {
                name: 'capability-fixture',
                private: true,
                type: 'module',
                scripts: { inspect: 'tsx src/inspect.ts' },
                dependencies,
            },
            null,
            2
        )}\n`
    );
});

afterAll(() => {
    rmSync(app, { recursive: true, force: true });
});

describe('capability apply (fixture app)', () => {
    it('applies shared-cache and background-jobs, then round-trips a job', async () => {
        const cache = await runCli([
            'add',
            'shared-cache',
            '--apply',
            '--json',
            '--var',
            'namespace=capability-fixture',
        ]);
        expect(cache.code).toBe(0);
        expect((JSON.parse(cache.out) as { applied: boolean }).applied).toBe(true);
        expect(readFileSync(join(app, 'src', 'cache.ts'), 'utf8')).toContain("namespace: 'capability-fixture'");

        const jobs = await runCli(['add', 'background-jobs', '--apply', '--json']);
        expect(jobs.code).toBe(0);
        expect((JSON.parse(jobs.out) as { applied: boolean }).applied).toBe(true);
        expect(readFileSync(join(app, 'src', 'jobs.ts'), 'utf8')).toContain('class EmailWorker');

        // The applied wiring boots and delivers: the queue, the explicitly
        // started runner, and the handler round-trip one job end to end.
        const smoke = await runTsx('src/jobs-smoke.ts');
        expect(smoke.code).toBe(0);
        expect(smoke.out).toContain('jobs-smoke: ok');

        // The capability's own verifier: discovered worker, delivered probe.
        const verify = await runTsx('src/jobs-verify.ts');
        expect(verify.code).toBe(0);
        expect(verify.out).toContain('jobs:verify: ok');
    });

    it('applies agent-surface and agent-model, then reports nothing to do', async () => {
        const surface = await runCli([
            'add',
            'agent-surface',
            '--apply',
            '--json',
            '--var',
            'configuration=FixtureConfiguration',
            '--var',
            'configurationFile=app-configuration',
        ]);
        expect(surface.code).toBe(0);
        expect((JSON.parse(surface.out) as { applied: boolean }).applied).toBe(true);
        const mcp = readFileSync(join(app, 'src', 'mcp.ts'), 'utf8');
        expect(mcp).toContain("name: 'capability-fixture'");
        expect(mcp).toContain('createNodeContext');
        expect(mcp).toContain('beforeStart: prepareApplication');
        expect(readFileSync(join(app, 'src', 'app-preparation.ts'), 'utf8')).toContain('prepareApplication');

        const model = await runCli(['add', 'agent-model', '--apply', '--json']);
        expect(model.code).toBe(0);
        expect((JSON.parse(model.out) as { applied: boolean }).applied).toBe(true);
        expect(readFileSync(join(app, 'src', 'ai-config.ts'), 'utf8')).toContain('class AiConfig');

        // The capability's own verifier: bound config, bounded loop, object.
        const aiVerify = await runTsx('src/ai-verify.ts');
        expect(aiVerify.code).toBe(0);
        expect(aiVerify.out).toContain('agent-model:verify: ok');

        const again = await runCli([
            'add',
            'agent-surface',
            '--apply',
            '--json',
            '--var',
            'configuration=FixtureConfiguration',
            '--var',
            'configurationFile=app-configuration',
        ]);
        expect(again.code).toBe(0);
        expect((JSON.parse(again.out) as { applied: boolean }).applied).toBe(false);
    });

    it('applies webmcp and runs its projection verifier', async () => {
        const result = await runCli(['add', 'webmcp', '--apply', '--json']);
        expect(result.code).toBe(0);
        expect(JSON.parse(result.out)).toMatchObject({
            applied: true,
            written: ['src/webmcp-tools.ts', 'src/webmcp-verify.ts'],
            edited: ['package.json#/scripts/webmcp:verify'],
        });

        const verify = await runTsx('src/webmcp-verify.ts');
        expect(verify.code).toBe(0);
        expect(verify.out).toContain('webmcp:verify: ok');

        const reportResult = await runCli(['verify', '--capability', 'webmcp', '--json']);
        expect(reportResult.code).toBe(0);
        const report = JSON.parse(reportResult.out) as {
            ok: boolean;
            checks: { id: string; status: string }[];
        };
        expect(report.ok).toBe(true);
        expect(report.checks.find((check) => check.id === 'script:webmcp:verify')?.status).toBe('pass');
    });

    it('boots the fixture and answers the inspect script', async () => {
        const result = await runTsx('src/inspect.ts');
        expect(result.code).toBe(0);
        const manifest = JSON.parse(result.out) as {
            mappings: { pattern: string; handler: { class: string; method: string } }[];
        };
        expect(manifest.mappings).toContainEqual(
            expect.objectContaining({
                pattern: '/orders/:id',
                handler: expect.objectContaining({ class: 'FixtureTools', method: 'lookupOrder' }),
            })
        );
    });

    it('serves the generated stdio entry to an MCP client', async () => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            // Direct node + the tsx loader: no tsx CLI wrapper child to leak
            // when the transport closes the stdio process.
            args: ['--import', TSX_IMPORT, join(app, 'src', 'mcp.ts')],
            cwd: app,
            stderr: 'ignore',
        });
        const client = new Client({ name: 'capability-fixture', version: '1.0.0' });
        await client.connect(transport);
        try {
            const tools = (await client.listTools()).tools.map((tool) => tool.name);
            expect(tools).toEqual(['lookup_order', 'list_orders']);

            const result = CallToolResultSchema.parse(
                await client.callTool({ name: 'lookup_order', arguments: { id: 'a-1' } }, CallToolResultSchema)
            );
            const block = result.content.find((entry) => entry.type === 'text');
            expect(JSON.parse(block?.type === 'text' ? block.text : 'null')).toEqual({ id: 'a-1' });
        } finally {
            await client.close();
        }
    });

    it('verifies the capability against the running app', async () => {
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json']);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as {
            ok: boolean;
            checks: { id: string; status: string; message?: string }[];
        };
        expect(report.ok).toBe(true);
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/list')?.status).toBe('pass');
        expect(report.checks.find((check) => check.id === 'route-parity:*')?.status).toBe('pass');
        // The cold-start call picks the read-only no-input tool and requires a
        // non-error answer.
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/call')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('called list_orders'),
        });
    });

    it('verifies the wave capabilities against the running app', async () => {
        for (const capability of ['shared-cache', 'background-jobs']) {
            // oxlint-disable-next-line no-await-in-loop -- capabilities boot the same fixture sequentially; parallel boots would contend for the fixture's ports.
            const result = await runCli(['verify', '--capability', capability, '--json']);
            expect(result.code).toBe(0);
            const report = JSON.parse(result.out) as {
                ok: boolean;
                checks: { id: string; status: string }[];
            };
            expect(report.ok).toBe(true);
            // app-boot runs the inspect script, which boots the applied
            // `CacheConfiguration` assembly; typecheck skips (no script).
            expect(report.checks.find((check) => check.id === 'app-boot')?.status).toBe('pass');
        }
    });
});
