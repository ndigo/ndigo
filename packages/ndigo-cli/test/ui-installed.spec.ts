// @vitest-environment node
/**
 * Installed-item lookup specs: `ui.lock.json` parsing, README resolution, and
 * containment when an installed item is read without a registry.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readInstalledItem } from '../src/ui/installed.js';

let cleanup: (() => void) | undefined;

afterEach(() => {
    cleanup?.();
    cleanup = undefined;
});

function createApp(): string {
    const root = mkdtempSync(join(tmpdir(), 'ndigo-installed-'));
    cleanup = () => rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, 'src', 'ui'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'installed-fixture', private: true }));
    return root;
}

function writeLock(dir: string, document: unknown): void {
    writeFileSync(join(dir, 'ui.lock.json'), JSON.stringify(document));
}

describe('installed item lookup', () => {
    it('reads a recorded README and docs from ui.lock.json', () => {
        const dir = createApp();
        writeFileSync(join(dir, 'src', 'ui', 'README.md'), '# Dialog\n\n## Attributes\n\n- `open`\n');
        writeLock(dir, {
            version: 1,
            items: {
                dialog: {
                    registry: '../registry.json',
                    type: 'registry:ui',
                    docs: 'A modal dialog.',
                    readme: 'src/ui/README.md',
                    files: [{ target: 'src/ui/README.md', sha256: 'abc' }],
                    installedAt: '2026-12-17T00:00:00.000Z',
                },
            },
        });

        expect(readInstalledItem(dir, 'dialog')).toMatchObject({
            name: 'dialog',
            type: 'registry:ui',
            docs: 'A modal dialog.',
            readmeTarget: 'src/ui/README.md',
            readme: '# Dialog\n\n## Attributes\n\n- `open`\n',
        });
    });

    it('finds a README recorded only in files for older lockfiles', () => {
        const dir = createApp();
        writeFileSync(join(dir, 'src', 'ui', 'README.md'), '# Legacy\n');
        writeLock(dir, {
            version: 1,
            items: {
                dialog: {
                    registry: '../registry.json',
                    type: 'registry:ui',
                    files: [
                        { target: 'src/ui/dialog.ts', sha256: 'abc' },
                        { target: 'src/ui/README.md', sha256: 'def' },
                    ],
                    installedAt: '2026-12-17T00:00:00.000Z',
                },
            },
        });

        expect(readInstalledItem(dir, 'dialog')).toMatchObject({
            readmeTarget: 'src/ui/README.md',
            readme: '# Legacy\n',
        });
    });

    it('returns undefined for absent lockfiles and items', () => {
        const dir = createApp();
        expect(readInstalledItem(dir, 'dialog')).toBeUndefined();

        writeLock(dir, { version: 1, items: {} });
        expect(readInstalledItem(dir, 'dialog')).toBeUndefined();
    });

    it('refuses README targets outside the application', () => {
        const dir = createApp();
        writeFileSync(join(dir, 'outside.md'), '# Outside\n');
        writeLock(dir, {
            version: 1,
            items: {
                dialog: {
                    registry: '../registry.json',
                    type: 'registry:ui',
                    readme: '../outside.md',
                    files: [],
                    installedAt: '2026-12-17T00:00:00.000Z',
                },
            },
        });

        const installed = readInstalledItem(dir, 'dialog');
        expect(installed?.readmeTarget).toBe('../outside.md');
        expect(installed?.readme).toBeUndefined();
    });

    it('reports malformed lockfiles as usage errors', () => {
        const dir = createApp();
        writeFileSync(join(dir, 'ui.lock.json'), '{ not json');
        expect(() => readInstalledItem(dir, 'dialog')).toThrow(/invalid lockfile/);

        writeLock(dir, { version: 1, items: { dialog: { type: 42 } } });
        expect(() => readInstalledItem(dir, 'dialog')).toThrow(/invalid lockfile entry 'dialog'/);
    });
});
