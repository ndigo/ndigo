/**
 * Spawn deadline and log-path containment: the model-facing bounds for
 * captured runs, package installs, and the MCP `get_logs` override.
 */
import { describe, expect, test } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { captureAppOnce } from '../src/helpers/app-scripts.js';
import { addPackages } from '../src/helpers/package-manager.js';
import { resolveContainedLogFile } from '../src/helpers/log-tail.js';

const SLOW_SCRIPT = 'process.on("SIGTERM", () => {});\nsetInterval(() => {}, 1_000);\n';

function appFixture(name: string, inspectScript: string): string {
    const dir = join('/tmp', `ndigo-cli-deadline-${name}-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a', scripts: { inspect: inspectScript } }));
    return dir;
}

describe('captured-run deadline', () => {
    test('a run past its deadline exits 124 with a note', async () => {
        const dir = appFixture('slow', 'sleep 30');
        const started = Date.now();
        const result = await captureAppOnce(dir, 'inspect', 'hint', [], { timeoutMs: 200 });
        expect(result.exitCode).toBe(124);
        expect(result.stderr).toContain('deadline');
        expect(Date.now() - started).toBeLessThan(10_000);
    });

    test('a child that ignores SIGTERM is SIGKILLed at the deadline', async () => {
        const dir = appFixture('stubborn', 'node ignore-sigterm.cjs');
        writeFileSync(join(dir, 'ignore-sigterm.cjs'), SLOW_SCRIPT);
        const result = await captureAppOnce(dir, 'inspect', 'hint', [], { timeoutMs: 200 });
        expect(result.exitCode).toBe(124);
    }, 15_000);
});

describe('addPackages deadline', () => {
    test('a hung manager rejects with a timeout message', async () => {
        const dir = join('/tmp', `ndigo-cli-install-${process.pid}`);
        const fakeBin = join(dir, 'bin');
        mkdirSync(fakeBin, { recursive: true });
        writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a' }));
        // A fake manager on PATH that never exits: addPackages resolves the
        // manager by name through PATH, so the fixture drives it.
        writeFileSync(join(fakeBin, 'pnpm'), '#!/bin/sh\nsleep 30\n');
        const { chmodSync } = await import('node:fs');
        chmodSync(join(fakeBin, 'pnpm'), 0o755);
        const previousPath = process.env.PATH;
        process.env.PATH = `${fakeBin}:${previousPath ?? ''}`;
        try {
            await expect(addPackages(dir, ['@ndigo/mcp'], 'inherit', { timeoutMs: 200 })).rejects.toThrow(/timed out/);
        } finally {
            process.env.PATH = previousPath;
        }
    }, 15_000);
});

describe('contained log resolution', () => {
    test('reads inside the directory, refuses traversal and symlink escapes', () => {
        const dir = join('/tmp', `ndigo-cli-logs-${process.pid}`);
        const logs = join(dir, 'logs');
        mkdirSync(logs, { recursive: true });
        writeFileSync(join(logs, 'app.log'), 'line\n');
        expect(resolveContainedLogFile(dir)).toBe(join(logs, 'app.log'));
        expect(resolveContainedLogFile(dir, 'logs/app.log')).toBe(join(logs, 'app.log'));

        expect(() => resolveContainedLogFile(dir, '../outside.log')).toThrow(/escapes|not found/u);
        expect(() =>
            resolveContainedLogFile(dir, join(dir, '..', `ndigo-cli-logs-${process.pid}`, '..', 'etc'))
        ).toThrow(/escapes|not found/u);

        const outside = join('/tmp', `ndigo-cli-logs-outside-${process.pid}.log`);
        writeFileSync(outside, 'secret\n');
        symlinkSync(outside, join(logs, 'linked.log'));
        expect(() => resolveContainedLogFile(dir, 'logs/linked.log')).toThrow(/escapes/u);

        expect(() => resolveContainedLogFile(dir, 'logs/missing.log')).toThrow(/not found/u);
    });
});
