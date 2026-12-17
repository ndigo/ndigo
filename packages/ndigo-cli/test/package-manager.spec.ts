/**
 * addPackages: an already-declared dependency is skipped only when its
 * declared range satisfies the requested range; a differing range is passed
 * to the manager so it is updated rather than silently skipped.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

import { addPackages } from '../src/helpers/package-manager.js';

interface Fixture {
    readonly dir: string;
    readonly marker: string;
    readonly restorePath: () => void;
}

/**
 * Builds an app fixture whose `pnpm` records its arguments instead of installing.
 *
 * @param name - Unique fixture suffix.
 * @param manifest - The app package.json contents.
 * @returns The app directory, the marker file, and the PATH restore hook.
 */
function fixture(name: string, manifest: object): Fixture {
    const dir = join('/tmp', `ndigo-cli-pkg-${name}-${process.pid}`);
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
    const marker = join(dir, 'spawned');
    const manager = join(bin, 'pnpm');
    writeFileSync(manager, `#!/bin/sh\necho "$@" > ${JSON.stringify(marker)}\n`);
    chmodSync(manager, 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}:${previousPath ?? ''}`;
    return {
        dir,
        marker,
        restorePath: () => {
            process.env.PATH = previousPath;
        },
    };
}

describe('addPackages', () => {
    test('skips a package the app already declares', async () => {
        const { dir, marker, restorePath } = fixture('declared', {
            name: 'a',
            dependencies: { '@ndigo/mcp': '0.0.1' },
        });
        try {
            await addPackages(dir, ['@ndigo/mcp'], 'inherit', { timeoutMs: 200 });
            expect(() => readFileSync(marker)).toThrow();
        } finally {
            restorePath();
        }
    });

    test('skips a declared package whose range satisfies the requested range', async () => {
        const { dir, marker, restorePath } = fixture('satisfied', {
            name: 'a',
            devDependencies: { '@a2ui/web_core': '~0.17.0' },
        });
        try {
            await addPackages(dir, ['@a2ui/web_core@~0.17.0'], 'inherit', { timeoutMs: 200 });
            expect(() => readFileSync(marker)).toThrow();
        } finally {
            restorePath();
        }
    });

    test('updates a declared package when its range does not satisfy the requested range', async () => {
        const { dir, marker, restorePath } = fixture('mismatched', {
            name: 'a',
            dependencies: { '@a2ui/web_core': '~0.15.0' },
        });
        try {
            await addPackages(dir, ['@a2ui/web_core@~0.17.0'], 'inherit', { timeoutMs: 200 });
            expect(readFileSync(marker, 'utf-8').trim()).toBe('add @a2ui/web_core@~0.17.0');
        } finally {
            restorePath();
        }
    });

    test('installs only the packages that are undeclared or have a mismatched range', async () => {
        const { dir, marker, restorePath } = fixture('mixed', {
            name: 'a',
            dependencies: { '@ndigo/mcp': '0.0.1', '@a2ui/web_core': '~0.15.0' },
        });
        try {
            await addPackages(dir, ['@ndigo/mcp', '@a2ui/web_core@~0.17.0'], 'inherit', { timeoutMs: 200 });
            expect(readFileSync(marker, 'utf-8').trim()).toBe('add @a2ui/web_core@~0.17.0');
        } finally {
            restorePath();
        }
    });

    test('still installs an undeclared package', async () => {
        const { dir, marker, restorePath } = fixture('undeclared', { name: 'a' });
        try {
            await addPackages(dir, ['@ndigo/mcp'], 'inherit', { timeoutMs: 200 });
            expect(readFileSync(marker, 'utf-8').trim()).toBe('add @ndigo/mcp');
        } finally {
            restorePath();
        }
    });
});
