// @vitest-environment node
/**
 * Real-bin integration lane for `ndigo ui`: list, validate, init, and add
 * against the repository registry in a temporary application.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createRegistryFixture, type RegistryFixture } from './_ui-registry-fixture.js';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TEST_DIR, '../../..');
const BIN = resolve(TEST_DIR, '..', 'bin', 'run.js');

interface CliRun {
    readonly code: number;
    readonly out: string;
    readonly err: string;
}

function runCli(args: readonly string[]): Promise<CliRun> {
    return new Promise((resolveRun, rejectRun) => {
        const child = spawn(process.execPath, [BIN, ...args], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        const out: string[] = [];
        const err: string[] = [];
        child.stdout.on('data', (chunk: Buffer) => out.push(String(chunk)));
        child.stderr.on('data', (chunk: Buffer) => err.push(String(chunk)));
        child.once('error', rejectRun);
        child.once('exit', (code) => resolveRun({ code: code ?? 1, out: out.join(''), err: err.join('') }));
    });
}

let app: string;
let fixture: RegistryFixture;
let REGISTRY: string;

beforeAll(() => {
    if (!existsSync(BIN)) throw new Error(`build @ndigo/cli first: ${BIN}`);
    fixture = createRegistryFixture();
    app = fixture.app;
    REGISTRY = fixture.registry;
});

afterAll(() => {
    fixture.cleanup();
});

describe('ndigo ui (real bin)', () => {
    test('lists the fixture registry', async () => {
        const { code, out } = await runCli(['ui', 'list', '--registry', REGISTRY]);

        expect(code).toBe(0);
        expect(out).toContain('dialog');
        expect(out).toContain('lib');
    });

    test('validates the fixture registry', async () => {
        const { code, out } = await runCli(['ui', 'validate', '--registry', REGISTRY]);

        expect(code).toBe(0);
        expect(out).toMatch(/Registry is valid: \d+ items/u);
    });

    test('emits the A2UI catalog for installed items', async () => {
        const install = await runCli(['ui', 'add', 'dialog', '--dir', app, '--registry', REGISTRY, '--skipInstall']);
        expect(install.code).toBe(0);

        const json = await runCli(['ui', 'catalog', '--dir', app, '--json']);
        expect(json.code).toBe(0);
        const catalog = JSON.parse(json.out) as {
            catalogId: string;
            components: Record<string, { 'x-ndigo-item': string }>;
        };
        expect(catalog.catalogId).toBe('ndigo-ui');
        expect(Object.keys(catalog.components)).toContain('Dialog');
        expect(catalog.components.Dialog?.['x-ndigo-item']).toBe('dialog');

        const human = await runCli(['ui', 'catalog', '--dir', app]);
        expect(human.code).toBe(0);
        expect(human.out).toContain('catalog ndigo-ui');
        expect(human.out).toContain('Dialog');
    });

    test('resolves the catalog from installed @ndigo/ui when lock paths are stale', async () => {
        const consumer = createRegistryFixture();
        try {
            const pkg = join(consumer.app, 'node_modules', '@ndigo', 'ui');
            mkdirSync(pkg, { recursive: true });
            cpSync(consumer.registry, join(pkg, 'registry.json'));
            cpSync(join(consumer.root, 'pkg'), join(pkg, 'pkg'), { recursive: true });
            writeFileSync(
                join(consumer.app, 'ui.lock.json'),
                JSON.stringify({
                    version: 1,
                    items: {
                        dialog: {
                            registry: '../ndigo/packages/ndigo-ui/registry.json',
                            type: 'registry:ui',
                            files: [],
                            installedAt: '2026-12-17T00:00:00.000Z',
                        },
                    },
                })
            );

            const result = await runCli(['ui', 'catalog', '--dir', consumer.app, '--json']);

            expect(result.code).toBe(0);
            const catalog = JSON.parse(result.out) as { components: Record<string, unknown> };
            expect(Object.keys(catalog.components)).toEqual(['Dialog']);
        } finally {
            consumer.cleanup();
        }
    });

    test('prints the offline --registry hint when no registry is installed', async () => {
        const consumer = createRegistryFixture();
        try {
            writeFileSync(
                join(consumer.app, 'ui.lock.json'),
                JSON.stringify({
                    version: 1,
                    items: {
                        dialog: {
                            registry: '../ndigo/packages/ndigo-ui/registry.json',
                            type: 'registry:ui',
                            files: [],
                            installedAt: '2026-12-17T00:00:00.000Z',
                        },
                    },
                })
            );
            writeFileSync(
                join(consumer.app, 'ndigo.ui.json'),
                JSON.stringify({ registry: '../missing/registry.json' })
            );

            const result = await runCli(['ui', 'catalog', '--dir', consumer.app, '--json']);

            expect(result.code).toBe(2);
            expect(`${result.out}\n${result.err}`).toContain('--registry node_modules/@ndigo/ui/registry.json');
        } finally {
            consumer.cleanup();
        }
    });

    test('writes ndigo.ui.json', async () => {
        const { code } = await runCli(['ui', 'init', app, '--registry', REGISTRY]);
        const config = JSON.parse(readFileSync(join(app, 'ndigo.ui.json'), 'utf8')) as { registry: string };

        expect(code).toBe(0);
        expect(config.registry).toBe(REGISTRY);
    });

    test('installs dialog and reports unchanged on the second run', async () => {
        const first = await runCli(['ui', 'add', 'dialog', '--dir', app, '--registry', REGISTRY, '--skipInstall']);
        expect(first.code).toBe(0);
        expect(existsSync(join(app, 'src/ui/dialog.ts'))).toBe(true);
        expect(existsSync(join(app, 'src/ui/README.md'))).toBe(true);
        expect(existsSync(join(app, 'ui.lock.json'))).toBe(true);
        const lock = JSON.parse(readFileSync(join(app, 'ui.lock.json'), 'utf8')) as {
            items: Record<string, { readme?: string }>;
        };
        expect(lock.items['dialog']?.readme).toBe('src/ui/README.md');

        const second = await runCli(['ui', 'add', 'dialog', '--dir', app, '--registry', REGISTRY, '--skipInstall']);
        expect(second.code).toBe(0);
        expect(second.out).toContain('unchanged src/ui/dialog.ts');
        expect(second.out).toContain('unchanged src/ui/README.md');
    });

    test('views an item docs and README markup contract from the registry', async () => {
        const { code, out } = await runCli(['ui', 'view', 'dialog', '--dir', app, '--registry', REGISTRY]);

        expect(code).toBe(0);
        expect(out).toContain('dialog (registry:ui)');
        expect(out).toContain('ui/dialog.ts → @ui/dialog.ts');
        expect(out).toContain('docs: A modal dialog; see the item README.');
        expect(out).toContain('## Attributes');
        expect(out).toContain('`open` (boolean)');

        const json = await runCli(['ui', 'view', 'dialog', '--dir', app, '--registry', REGISTRY, '--json']);
        expect(json.code).toBe(0);
        const payload = JSON.parse(json.out) as { name: string; docs?: string; readme?: string };
        expect(payload.name).toBe('dialog');
        expect(payload.docs).toContain('A modal dialog');
        expect(payload.readme).toContain('`open` (boolean)');
    });

    test('views an uninstalled block markup and alert variants from the registry', async () => {
        const showcase = createRegistryFixture({ markup: true });
        try {
            const block = await runCli([
                'ui',
                'view',
                'app-shell',
                '--dir',
                showcase.app,
                '--registry',
                showcase.registry,
            ]);
            expect(block.code).toBe(0);
            expect(block.out).toContain('app-shell (registry:block)');
            expect(block.out).toContain('--- markup: blocks/app-shell/app-shell.html');
            expect(block.out).toContain('<main id="nd-main">Replace me</main>');
            expect(block.out).toContain('# App shell');

            const blockJson = await runCli([
                'ui',
                'view',
                'app-shell',
                '--dir',
                showcase.app,
                '--registry',
                showcase.registry,
                '--json',
            ]);
            expect(blockJson.code).toBe(0);
            const blockPayload = JSON.parse(blockJson.out) as { files: { path: string; content?: string }[] };
            expect(blockPayload.files.find((file) => file.path.endsWith('app-shell.html'))?.content).toContain(
                '<main id="nd-main">Replace me</main>'
            );

            const alert = await runCli(['ui', 'view', 'alert', '--dir', showcase.app, '--registry', showcase.registry]);
            expect(alert.code).toBe(0);
            expect(alert.out).toContain('variants: info, success, warning, danger');

            const alertJson = await runCli([
                'ui',
                'view',
                'alert',
                '--dir',
                showcase.app,
                '--registry',
                showcase.registry,
                '--json',
            ]);
            expect(alertJson.code).toBe(0);
            const alertPayload = JSON.parse(alertJson.out) as { variants?: string[] };
            expect(alertPayload.variants).toEqual(['info', 'success', 'warning', 'danger']);
        } finally {
            showcase.cleanup();
        }
    });

    test('views installed alert variants offline without a registry', async () => {
        const local = createRegistryFixture({ markup: true });
        try {
            const install = await runCli([
                'ui',
                'add',
                'alert',
                '--dir',
                local.app,
                '--registry',
                local.registry,
                '--skipInstall',
            ]);
            expect(install.code).toBe(0);
            rmSync(join(local.root, 'pkg'), { recursive: true, force: true });
            unlinkSync(local.registry);

            const human = await runCli(['ui', 'view', 'alert', '--dir', local.app]);
            expect(human.code).toBe(0);
            expect(human.out).toContain('variants: info, success, warning, danger');

            const json = await runCli(['ui', 'view', 'alert', '--dir', local.app, '--json']);
            expect(json.code).toBe(0);
            const payload = JSON.parse(json.out) as { variants?: string[] };
            expect(payload.variants).toEqual(['info', 'success', 'warning', 'danger']);
        } finally {
            local.cleanup();
        }
    });

    test('views an installed README offline without a registry', async () => {
        const local = createRegistryFixture();
        try {
            const install = await runCli([
                'ui',
                'add',
                'dialog',
                '--dir',
                local.app,
                '--registry',
                local.registry,
                '--skipInstall',
            ]);
            expect(install.code).toBe(0);
            rmSync(join(local.root, 'pkg'), { recursive: true, force: true });
            unlinkSync(local.registry);

            const human = await runCli(['ui', 'view', 'dialog', '--dir', local.app]);
            expect(human.code).toBe(0);
            expect(human.out).toContain('dialog (registry:ui)');
            expect(human.out).toContain('docs: A modal dialog; see the item README.');
            expect(human.out).toContain('src/ui/README.md');
            expect(human.out).toContain('## Attributes');
            expect(human.out).toContain('`open` (boolean)');

            const json = await runCli(['ui', 'view', 'dialog', '--dir', local.app, '--json']);
            expect(json.code).toBe(0);
            const payload = JSON.parse(json.out) as {
                name: string;
                installed?: boolean;
                docs?: string;
                readmePath?: string;
                readme?: string;
            };
            expect(payload).toMatchObject({
                name: 'dialog',
                installed: true,
                docs: 'A modal dialog; see the item README.',
                readmePath: 'src/ui/README.md',
            });
            expect(payload.readme).toContain('`open` (boolean)');

            const dependency = await runCli(['ui', 'view', 'lib', '--dir', local.app]);
            expect(dependency.code).toBe(0);
            expect(dependency.out).toContain('lib (registry:lib)');
            expect(dependency.out).toContain('no installed README');
        } finally {
            local.cleanup();
        }
    });

    test('fails unknown items with a usage error', async () => {
        const { code, out, err } = await runCli([
            'ui',
            'add',
            'missing-item',
            '--dir',
            app,
            '--registry',
            REGISTRY,
            '--skipInstall',
        ]);

        expect(code).toBe(2);
        expect(`${out}${err}`).toContain("unknown registry item 'missing-item'");
    });

    test('exposes the MCP command in help', async () => {
        const { code, out } = await runCli(['ui', 'mcp', '--help']);

        expect(code).toBe(0);
        expect(out).toContain('MCP');
        expect(out.toLowerCase()).toContain('readonly');
    });

    test('serves the registry over MCP stdio', async () => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [BIN, 'ui', 'mcp', '--dir', app, '--registry', REGISTRY],
            cwd: REPO_ROOT,
            stderr: 'ignore',
        });
        const client = new Client({ name: 'ndigo-ui-mcp-bin', version: '1.0.0' });
        await client.connect(transport);
        try {
            const tools = (await client.listTools()).tools.map((tool) => tool.name);
            expect(tools).toEqual([
                'list_items',
                'search_items',
                'get_item',
                'validate_registry',
                'get_catalog',
                'install_items',
            ]);

            const result = CallToolResultSchema.parse(
                await client.callTool({ name: 'list_items', arguments: {} }, CallToolResultSchema)
            );
            const block = result.content.find((entry) => entry.type === 'text');
            expect(block?.type === 'text' ? block.text : '').toContain('dialog');
        } finally {
            await client.close();
        }
    });

    test('serves a read-only registry over MCP stdio', async () => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [BIN, 'ui', 'mcp', '--dir', app, '--registry', REGISTRY, '--readOnly'],
            cwd: REPO_ROOT,
            stderr: 'ignore',
        });
        const client = new Client({ name: 'ndigo-ui-mcp-readonly', version: '1.0.0' });
        await client.connect(transport);
        try {
            const tools = (await client.listTools()).tools.map((tool) => tool.name);
            expect(tools).not.toContain('install_items');
            expect(tools).toContain('get_item');
        } finally {
            await client.close();
        }
    });
});
