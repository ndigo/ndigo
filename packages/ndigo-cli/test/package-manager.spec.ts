/**
 * addPackages: an already-declared dependency is not re-added through the
 * registry (a mirrored consumer app would 404 on `pnpm add @ndigo/<pkg>`).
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

    test('skips a declared package even when the specifier carries a version', async () => {
        const { dir, marker, restorePath } = fixture('versioned', {
            name: 'a',
            devDependencies: { '@ndigo/view': '0.0.1' },
        });
        try {
            await addPackages(dir, ['@ndigo/view@~0.0.1'], 'inherit', { timeoutMs: 200 });
            expect(() => readFileSync(marker)).toThrow();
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
