// @vitest-environment node
/**
 * Catalog registry resolution: prefer the installed `@ndigo/ui` package,
 * skip stale lock paths, hint offline fallback, and keep lock paths portable.
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAliases } from '../src/ui/config.js';
import { applyInstall, planInstall } from '../src/ui/install.js';
import { getCatalog } from '../src/ui/mcp-tools.js';
import { loadRegistry } from '../src/ui/registry.js';
import { createRegistryFixture } from './_ui-registry-fixture.js';
import type { RegistryFixture } from './_ui-registry-fixture.js';

let cleanup: (() => void) | undefined;

afterEach(() => {
    cleanup?.();
    cleanup = undefined;
});

function installRegistryPackage(app: string, fixture: RegistryFixture): string {
    const pkg = join(app, 'node_modules', '@ndigo', 'ui');
    mkdirSync(pkg, { recursive: true });
    cpSync(fixture.registry, join(pkg, 'registry.json'));
    cpSync(join(fixture.root, 'pkg'), join(pkg, 'pkg'), { recursive: true });
    return join(pkg, 'registry.json');
}

function writeLock(app: string, sources: Record<string, string>): void {
    writeFileSync(
        join(app, 'ui.lock.json'),
        JSON.stringify({
            version: 1,
            items: Object.fromEntries(
                Object.entries(sources).map(([name, registry]) => [
                    name,
                    {
                        registry,
                        type: name === 'lib' ? 'registry:lib' : 'registry:ui',
                        files: [],
                        installedAt: '2026-12-17T00:00:00.000Z',
                    },
                ])
            ),
        })
    );
}

describe('ui catalog registry resolution', () => {
    it('resolves the installed @ndigo/ui registry when lock paths are stale', async () => {
        const fixture = createRegistryFixture();
        cleanup = fixture.cleanup;
        const installed = installRegistryPackage(fixture.app, fixture);
        writeLock(fixture.app, {
            lib: '../ndigo/packages/ndigo-ui/registry.json',
            dialog: '../ndigo-ui/packages/ndigo-ui/registry.json',
        });

        const result = await getCatalog({ dir: fixture.app });

        expect(result.source).toBe(installed);
        expect(Object.keys(result.catalog.components)).toEqual(['Dialog']);
        expect(result.catalog.components.Dialog?.['x-ndigo-item']).toBe('dialog');
    });

    it('reads installed registry metadata without requiring package file payloads', async () => {
        const fixture = createRegistryFixture();
        cleanup = fixture.cleanup;
        const pkg = join(fixture.app, 'node_modules', '@ndigo', 'ui');
        mkdirSync(pkg, { recursive: true });
        writeFileSync(
            join(pkg, 'registry.json'),
            JSON.stringify({
                items: [
                    {
                        name: 'dialog',
                        type: 'registry:ui',
                        description: 'A modal dialog.',
                        docs: 'A modal dialog.',
                        files: [{ path: 'ui/dialog.ts', type: 'registry:ui', target: '@ui/dialog.ts' }],
                    },
                ],
            })
        );
        writeLock(fixture.app, { dialog: '../ndigo/packages/ndigo-ui/registry.json' });

        const result = await getCatalog({ dir: fixture.app });

        expect(result.source).toBe(join(pkg, 'registry.json'));
        expect(result.catalog.components.Dialog?.description).toBe('A modal dialog.');
    });

    it('skips stale recorded paths and uses another recorded registry that exists', async () => {
        const fixture = createRegistryFixture();
        cleanup = fixture.cleanup;
        writeLock(fixture.app, {
            dialog: '../ndigo/packages/ndigo-ui/registry.json',
            lib: '../registry.json',
        });

        const result = await getCatalog({ dir: fixture.app });

        expect(result.source).toBe(fixture.registry);
        expect(Object.keys(result.catalog.components)).toEqual(['Dialog']);
    });

    it('keeps an explicit registry override ahead of the installed package', async () => {
        const fixture = createRegistryFixture();
        cleanup = fixture.cleanup;
        installRegistryPackage(fixture.app, fixture);
        writeLock(fixture.app, { dialog: 'node_modules/@ndigo/ui/registry.json' });

        const result = await getCatalog({ dir: fixture.app, registry: fixture.registry });

        expect(result.source).toBe(fixture.registry);
    });

    it('hints at the offline --registry path when no registry can be found', async () => {
        const fixture = createRegistryFixture();
        cleanup = fixture.cleanup;
        writeLock(fixture.app, { dialog: '../ndigo/packages/ndigo-ui/registry.json' });
        writeFileSync(join(fixture.app, 'ndigo.ui.json'), JSON.stringify({ registry: '../missing/registry.json' }));

        await expect(getCatalog({ dir: fixture.app })).rejects.toThrow(
            /--registry node_modules\/@ndigo\/ui\/registry\.json/u
        );
    });

    it('records the installed package registry instead of an outside source in ui.lock.json', async () => {
        const fixture = createRegistryFixture();
        cleanup = fixture.cleanup;
        installRegistryPackage(fixture.app, fixture);
        const registry = await loadRegistry(fixture.registry);
        const plan = await planInstall(registry, ['dialog'], resolveAliases(fixture.app));

        await applyInstall(plan, { dir: fixture.app, install: false });

        const lock = JSON.parse(readFileSync(join(fixture.app, 'ui.lock.json'), 'utf8')) as {
            items: Record<string, { registry: string }>;
        };
        expect(lock.items['dialog']?.registry).toBe('node_modules/@ndigo/ui/registry.json');
        expect(lock.items['lib']?.registry).toBe('node_modules/@ndigo/ui/registry.json');
    });
});
