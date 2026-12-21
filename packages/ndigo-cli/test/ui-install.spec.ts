// @vitest-environment node
/**
 * Install-plan and apply specs: target mapping, dry runs, conflicts, lockfile.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAliases, resolveRegistrySource, resolveTargetPath, writeUIConfig } from '../src/ui/config.js';
import { applyInstall, planInstall } from '../src/ui/install.js';
import { detectPackageManager } from '../src/helpers/package-manager.js';
import { loadRegistry } from '../src/ui/registry.js';
import { createRegistryFixture } from './_ui-registry-fixture.js';

let cleanup: (() => void) | undefined;
let server: Server | undefined;

afterEach(async () => {
    if (server !== undefined) {
        const closing = server;
        server = undefined;
        await new Promise<void>((resolveClose) => closing.close(() => resolveClose()));
    }
    cleanup?.();
    cleanup = undefined;
});

async function setup() {
    const fixture = createRegistryFixture();
    cleanup = fixture.cleanup;
    const registry = await loadRegistry(fixture.registry);
    return { fixture, registry, aliases: resolveAliases(fixture.app) };
}

describe('install planning', () => {
    it('resolves items, targets, and dependencies', async () => {
        const { registry, aliases } = await setup();

        const plan = await planInstall(registry, ['dialog'], aliases);

        expect(plan.items.map((entry) => entry.name)).toEqual(['lib', 'dialog']);
        expect(plan.items.find((entry) => entry.name === 'dialog')?.readme).toBe('src/ui/README.md');
        expect(plan.items.find((entry) => entry.name === 'lib')?.readme).toBeUndefined();
        expect(plan.files.map((entry) => entry.target)).toEqual([
            'src/lib/base.ts',
            'src/ui/README.md',
            'src/ui/dialog.ts',
        ]);
        expect(plan.dependencies).toEqual(['@zag-js/dialog@~1.47.0']);
    });

    it('fetches remote item READMEs and tolerates a missing one', async () => {
        const { fixture, aliases } = await setup();
        const responses = new Map<string, { status: number; body: string }>([
            [
                '/registry.json',
                {
                    status: 200,
                    body: JSON.stringify({
                        items: [
                            {
                                name: 'widget',
                                type: 'registry:ui',
                                files: [
                                    {
                                        path: 'widget/widget.ts',
                                        type: 'registry:ui',
                                        target: '@ui/nd-widget/widget.ts',
                                    },
                                ],
                            },
                            {
                                name: 'plain',
                                type: 'registry:ui',
                                files: [
                                    { path: 'plain/plain.ts', type: 'registry:ui', target: '@ui/nd-plain/plain.ts' },
                                ],
                            },
                        ],
                    }),
                },
            ],
            ['/widget/widget.ts', { status: 200, body: 'export const widget = true;\n' }],
            ['/widget/README.md', { status: 200, body: '# Widget\n\n## Attributes\n\n- `open`\n' }],
            ['/plain/plain.ts', { status: 200, body: 'export const plain = true;\n' }],
        ]);
        server = createServer((request, response) => {
            const entry = responses.get(request.url ?? '');
            response.writeHead(entry?.status ?? 404, { 'content-type': 'text/plain' });
            response.end(entry?.body ?? 'not found');
        });
        await new Promise<void>((resolveListen) => server?.listen(0, '127.0.0.1', resolveListen));
        const port = (server.address() as AddressInfo).port;
        const registry = await loadRegistry(`http://127.0.0.1:${String(port)}/registry.json`);

        const plan = await planInstall(registry, ['widget', 'plain'], aliases);

        expect(plan.items.find((entry) => entry.name === 'widget')?.readme).toBe('src/ui/nd-widget/README.md');
        expect(plan.items.find((entry) => entry.name === 'plain')?.readme).toBeUndefined();
        const readme = plan.files.find((entry) => entry.target === 'src/ui/nd-widget/README.md');
        expect(readme?.content).toContain('`open`');
        const result = await applyInstall(plan, { dir: fixture.app, install: false });
        expect(result.written).toContain('src/ui/nd-widget/README.md');
        expect(readFileSync(join(fixture.app, 'src/ui/nd-widget/README.md'), 'utf8')).toBe(readme?.content);
    });

    it('rejects a target that escapes the application', async () => {
        const { fixture, aliases } = await setup();
        writeFileSync(
            join(fixture.root, 'pkg', 'registry.json'),
            JSON.stringify({
                items: [
                    {
                        name: 'evil',
                        type: 'registry:ui',
                        files: [{ path: 'files/dialog.ts', type: 'registry:ui', target: '@ui/../../../etc/passwd' }],
                    },
                ],
            })
        );
        const registry = await loadRegistry(fixture.registry);

        await expect(planInstall(registry, ['evil'], aliases)).rejects.toThrow(
            /refusing target outside the application/
        );
    });

    it('maps overridden aliases', async () => {
        const { fixture, registry } = await setup();
        writeUIConfig(fixture.app, { registry: '../registry.json', aliases: { ui: 'app/ui' } }, false);

        const aliases = resolveAliases(fixture.app);
        const plan = await planInstall(registry, ['dialog'], aliases);

        expect(aliases.ui).toBe('app/ui');
        expect(aliases.lib).toBe('src/lib');
        expect(plan.files.map((entry) => entry.target)).toContain('app/ui/dialog.ts');
        expect(resolveTargetPath('@ui/x.ts', aliases)).toBe('app/ui/x.ts');
        expect(() => resolveTargetPath('@unknown/x.ts', aliases)).toThrow(/unknown registry target/);
        expect(resolveRegistrySource(fixture.app)).toBe(fixture.registry);
    });
});

describe('install application', () => {
    it('reports without writing in a dry run', async () => {
        const { fixture, registry, aliases } = await setup();
        const plan = await planInstall(registry, ['dialog'], aliases);

        const result = await applyInstall(plan, { dir: fixture.app, dryRun: true, install: false });

        expect(result.written).toEqual(['src/lib/base.ts', 'src/ui/README.md', 'src/ui/dialog.ts']);
        expect(existsSync(join(fixture.app, 'src/lib/base.ts'))).toBe(false);
        expect(existsSync(join(fixture.app, 'src/ui/README.md'))).toBe(false);
        expect(existsSync(join(fixture.app, 'ui.lock.json'))).toBe(false);
    });

    it('writes files, READMEs, lock entries, and is idempotent', async () => {
        const { fixture, registry, aliases } = await setup();
        const plan = await planInstall(registry, ['dialog'], aliases);

        const first = await applyInstall(plan, { dir: fixture.app, install: false });

        expect(first.written).toEqual(['src/lib/base.ts', 'src/ui/README.md', 'src/ui/dialog.ts']);
        expect(readFileSync(join(fixture.app, 'src/ui/dialog.ts'), 'utf8')).toBe('export const dialog = true;\n');
        expect(readFileSync(join(fixture.app, 'src/ui/README.md'), 'utf8')).toContain('`open` (boolean)');
        const lock = JSON.parse(readFileSync(join(fixture.app, 'ui.lock.json'), 'utf8')) as {
            version: number;
            items: Record<
                string,
                { registry: string; docs?: string; readme?: string; files: { target: string; sha256: string }[] }
            >;
        };
        expect(lock.version).toBe(1);
        expect(Object.keys(lock.items)).toEqual(['lib', 'dialog']);
        expect(lock.items['dialog']?.docs).toBe('A modal dialog; see the item README.');
        expect(lock.items['dialog']?.readme).toBe('src/ui/README.md');
        expect(lock.items['dialog']?.files.map((file) => file.target)).toEqual([
            'src/ui/README.md',
            'src/ui/dialog.ts',
        ]);
        expect(lock.items['dialog']?.registry).toBe('../registry.json');

        const second = await applyInstall(plan, { dir: fixture.app, install: false });
        expect(second.written).toEqual([]);
        expect(second.unchanged).toEqual(['src/lib/base.ts', 'src/ui/README.md', 'src/ui/dialog.ts']);
    });

    it('leaves unchanged lock entries untouched and repairs a missing dependency file (#1138)', async () => {
        const { fixture, registry, aliases } = await setup();
        await applyInstall(await planInstall(registry, ['dialog'], aliases), { dir: fixture.app, install: false });
        const lockPath = join(fixture.app, 'ui.lock.json');
        const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
            version: number;
            items: Record<string, { installedAt: string }>;
        };
        const pinned = '2020-01-01T00:00:00.000Z';
        const lib = lock.items['lib'];
        const dialog = lock.items['dialog'];
        if (lib === undefined || dialog === undefined) throw new Error('fixture lock is missing entries');
        lib.installedAt = pinned;
        dialog.installedAt = pinned;
        writeFileSync(lockPath, JSON.stringify(lock));

        // Nothing on disk changed: the reinstall must not refresh either entry.
        await applyInstall(await planInstall(registry, ['dialog'], aliases), { dir: fixture.app, install: false });
        let after = JSON.parse(readFileSync(lockPath, 'utf8')) as typeof lock;
        expect(after.items).toEqual(lock.items);

        // A genuinely missing dependency file is restored, and only its entry
        // is refreshed.
        rmSync(join(fixture.app, 'src/lib/base.ts'));
        await applyInstall(await planInstall(registry, ['dialog'], aliases), { dir: fixture.app, install: false });
        after = JSON.parse(readFileSync(lockPath, 'utf8')) as typeof lock;
        expect(existsSync(join(fixture.app, 'src/lib/base.ts'))).toBe(true);
        expect(after.items['lib']?.installedAt).not.toBe(pinned);
        expect(after.items['dialog']?.installedAt).toBe(pinned);
    });

    it('refuses a conflicting file unless overwrite is set', async () => {
        const { fixture, registry, aliases } = await setup();
        const plan = await planInstall(registry, ['dialog'], aliases);
        await applyInstall(plan, { dir: fixture.app, install: false });
        const target = join(fixture.app, 'src/ui/dialog.ts');
        writeFileSync(target, '// local change\n');

        await expect(applyInstall(plan, { dir: fixture.app, install: false })).rejects.toThrow(
            /refusing to overwrite src\/ui\/dialog.ts/
        );
        const forced = await applyInstall(plan, { dir: fixture.app, install: false, overwrite: true });
        expect(forced.written).toEqual(['src/ui/dialog.ts']);
        expect(readFileSync(target, 'utf8')).toBe('export const dialog = true;\n');
    });
});

describe('configuration and package managers', () => {
    it('writes ndigo.ui.json once and force-overwrites on request', async () => {
        const { fixture } = await setup();

        const path = writeUIConfig(fixture.app, { registry: 'https://example.test/registry.json' }, false);
        expect(existsSync(path)).toBe(true);
        expect(() => writeUIConfig(fixture.app, { registry: 'other' }, false)).toThrow(/already exists/);

        writeUIConfig(fixture.app, { registry: 'other' }, true);
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as { registry: string; aliases: { ui: string } };
        expect(parsed.registry).toBe('other');
        expect(parsed.aliases.ui).toBe('src/ui');
    });

    it('detects the package manager from lockfiles', async () => {
        const { fixture } = await setup();
        expect(detectPackageManager(fixture.app)).toBe('npm');

        writeFileSync(join(fixture.app, 'pnpm-lock.yaml'), '');
        expect(detectPackageManager(fixture.app)).toBe('pnpm');

        writeFileSync(join(fixture.app, 'yarn.lock'), '');
        expect(detectPackageManager(fixture.app)).toBe('pnpm');
    });
});
