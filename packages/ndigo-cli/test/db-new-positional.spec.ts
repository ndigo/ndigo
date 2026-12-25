/**
 * `ndigo db new` positional forgiveness: a bare slug lands in the `dir`
 * slot, and the journal description matches the filename style.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

/** The compiled bin — the nx lane runs build:lib before test. */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');

/** Runs the CLI in `cwd`, returning exit code + stdout/stderr. */
function runCli(args: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
    const proc = spawn(process.execPath, [BIN, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: string[] = [];
    const err: string[] = [];
    proc.stdout?.on('data', (chunk: Buffer) => out.push(String(chunk)));
    proc.stderr?.on('data', (chunk: Buffer) => err.push(String(chunk)));
    return new Promise<number>((resolveCode) => {
        proc.once('close', resolveCode);
    }).then((code) => ({ code, out: out.join(''), err: err.join('') }));
}

/** A throwaway application directory (package.json + one migration). */
async function appDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'ndigo-db-new-positional-'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true }));
    await mkdir(join(dir, 'db', 'migrations'), { recursive: true });
    await writeFile(join(dir, 'db', 'migrations', '0001-first.ts'), 'export default {}');
    return dir;
}

describe('ndigo db new positionals', () => {
    test('a bare slug scaffolds in the current application directory', async () => {
        const dir = await appDir();
        try {
            // `ndigo db new <slug>` — the slug lands in the dir slot; the
            // command forgives it instead of failing on "not an application
            // directory".
            const result = await runCli(['db', 'new', 'Add Title Column!'], dir);
            expect(result.code).toBe(0);
            expect(result.out).toContain(join(dir, 'db', 'migrations', '0002-add-title-column.ts'));

            // The journal description matches the filename style, not the
            // raw argument.
            const scaffold = await readFile(join(dir, 'db', 'migrations', '0002-add-title-column.ts'), 'utf8');
            expect(scaffold).toContain('description: "add-title-column"');
            expect(scaffold).not.toContain('Add Title Column');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('the explicit dir + slug form is unchanged', async () => {
        const dir = await appDir();
        try {
            const result = await runCli(['db', 'new', '.', 'add-index'], dir);
            expect(result.code).toBe(0);
            expect(result.out).toContain('0002-add-index.ts');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('a wrong directory with an explicit slug still fails loud', async () => {
        const dir = await appDir();
        try {
            const result = await runCli(['db', 'new', '/nonexistent-app', 'add-index'], dir);
            expect(result.code).not.toBe(0);
            expect(result.err).toContain('is not an application directory');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
