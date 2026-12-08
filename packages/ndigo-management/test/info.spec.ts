/**
 * `/info` endpoint and contributor specs.
 */
// @vitest-environment node
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { NodeAutoConfiguration, NodeDispatcher, NodeHTTPServerAdapter } from '@ndigo/platform-node';
import { ManagementAutoConfiguration } from '../src/management-auto-configuration';
import { BuildInfoContributor, FrameworkInfoContributor, InfoRegistry, RuntimeInfoContributor } from '../src/info';
import { INFO_REGISTRY } from '../src/info-registry-tokens';

class ExposedManagement extends ManagementAutoConfiguration {
    constructor() {
        super({ exposure: { include: ['info'] }, buildInfoPath: false });
    }
}

describe('InfoRegistry', () => {
    test('merges fragments at the root in registration order', async () => {
        const registry = new InfoRegistry()
            .register({ name: 'a', contribute: () => ({ alpha: 1, shared: 'first' }) })
            .register({ name: 'b', contribute: () => ({ beta: 2, shared: 'second' }) });
        await expect(registry.collect()).resolves.toEqual({ alpha: 1, beta: 2, shared: 'second' });
    });

    test('a throwing contributor is omitted without taking the rest down', async () => {
        const registry = new InfoRegistry()
            .register({
                name: 'boom',
                contribute: () => {
                    throw new Error('kaboom');
                },
            })
            .register({ name: 'ok', contribute: () => ({ ok: true }) });
        await expect(registry.collect()).resolves.toEqual({ ok: true });
    });

    test('an async contributor is awaited', async () => {
        const registry = new InfoRegistry().register({
            name: 'async',
            contribute: async () => ({ async: true }),
        });
        await expect(registry.collect()).resolves.toEqual({ async: true });
    });

    test('an undefined fragment is skipped', async () => {
        const registry = new InfoRegistry()
            .register({ name: 'none', contribute: () => undefined })
            .register({ name: 'ok', contribute: () => ({ ok: true }) });
        await expect(registry.collect()).resolves.toEqual({ ok: true });
    });

    test('replacing a contributor keeps its position', async () => {
        const registry = new InfoRegistry()
            .register({ name: 'a', contribute: () => ({ value: 'old' }) })
            .register({ name: 'b', contribute: () => ({ b: true }) })
            .register({ name: 'a', contribute: () => ({ value: 'new' }) });
        expect(registry.names).toEqual(['a', 'b']);
        await expect(registry.collect()).resolves.toEqual({ value: 'new', b: true });
    });

    test('unregister removes a contributor', () => {
        const registry = new InfoRegistry().register({ name: 'a', contribute: () => ({ a: true }) });
        expect(registry.unregister('a')).toBe(true);
        expect(registry.unregister('a')).toBe(false);
        expect(registry.names).toEqual([]);
    });
});

describe('built-in contributors', () => {
    test('runtime reports process constants only', () => {
        expect(new RuntimeInfoContributor().contribute()).toEqual({
            runtime: { node: process.version, platform: process.platform, arch: process.arch },
        });
    });

    test('framework reports the management package version', () => {
        const document = new FrameworkInfoContributor().contribute() as {
            framework: { name: string; version: string };
        };
        expect(document.framework.name).toBe('@ndigo/management');
        expect(document.framework.version).toMatch(/^\d+\.\d+\.\d+/);
    });
});

describe('BuildInfoContributor', () => {
    let directory: string;

    beforeAll(() => {
        directory = mkdtempSync(join(tmpdir(), 'ndigo-info-'));
    });
    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    /** Writes a fixture file and returns its path. */
    function fixture(name: string, content: string): string {
        const path = join(directory, name);
        writeFileSync(path, content);
        return path;
    }

    test('projects the known groups and strips unknown keys', () => {
        const path = fixture(
            'build-info.json',
            JSON.stringify({
                app: { name: 'ndigo-api', version: '1.2.3', secret: 'leak' },
                git: { commit: 'abc123', branch: 'main', tag: 'v1.2.3', dirty: false },
                builtAt: '2026-12-08T00:00:00.000Z',
                env: { TOKEN: 'leak' },
            })
        );
        expect(new BuildInfoContributor(path).contribute()).toEqual({
            app: { name: 'ndigo-api', version: '1.2.3' },
            git: { commit: 'abc123', branch: 'main', tag: 'v1.2.3', dirty: false },
            builtAt: '2026-12-08T00:00:00.000Z',
        });
    });

    test('a missing file omits the groups', () => {
        expect(new BuildInfoContributor(join(directory, 'missing.json')).contribute()).toBeUndefined();
    });

    test('malformed JSON omits the groups', () => {
        expect(new BuildInfoContributor(fixture('broken.json', '{ not json')).contribute()).toBeUndefined();
    });

    test('an empty document omits the groups', () => {
        expect(new BuildInfoContributor(fixture('empty.json', '{}')).contribute()).toBeUndefined();
    });

    test('the read is cached after the first call', () => {
        const path = fixture('cached.json', JSON.stringify({ app: { version: '1.0.0' } }));
        const contributor = new BuildInfoContributor(path);
        expect(contributor.contribute()).toEqual({ app: { version: '1.0.0' } });
        writeFileSync(path, JSON.stringify({ app: { version: '2.0.0' } }));
        expect(contributor.contribute()).toEqual({ app: { version: '1.0.0' } });
    });
});

describe('GET /info', () => {
    let base: string;
    let adapter: NodeHTTPServerAdapter;
    let context: MetadataConfigApplicationContext;

    beforeAll(async () => {
        context = new MetadataConfigApplicationContext('info-endpoint');
        context.register(NodeAutoConfiguration);
        context.register(ExposedManagement);
        context.refresh();
        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const server = adapter.server;
        if (
            typeof server !== 'object' ||
            server === null ||
            !('address' in server) ||
            typeof server.address !== 'function'
        ) {
            throw new Error('Expected the adapter to expose a bound Node server');
        }
        const address = server.address() as { port: number };
        base = `http://127.0.0.1:${address.port}`;
    });
    afterAll(async () => await adapter.close());

    test('serves the runtime and framework groups', async () => {
        const res = await fetch(`${base}/info`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
            runtime: { node: string; platform: string; arch: string };
            framework: { name: string; version: string };
            app?: unknown;
        };
        expect(body.runtime).toEqual({ node: process.version, platform: process.platform, arch: process.arch });
        expect(body.framework.name).toBe('@ndigo/management');
        expect(body.app).toBeUndefined();
    });

    test('app-registered contributors extend the document', async () => {
        context.getValue<InfoRegistry>(INFO_REGISTRY).register({
            name: 'service',
            contribute: () => ({ service: { version: '1.2.3' } }),
        });
        const body = (await (await fetch(`${base}/info`)).json()) as { service?: unknown };
        expect(body.service).toEqual({ version: '1.2.3' });
    });
});
