/**
 * `ndigo secrets keygen` / `ndigo secrets encrypt`: the shipped key-generation
 * and marker-encryption helpers for NDIGO_SECRET_KEY.
 */
// @vitest-environment node
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { AESGCMCipher } from '@ndigo/platform-node';

/** The compiled bin — the nx lane runs build:lib before test. */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');

/** Runs the CLI, returning exit code + stdout/stderr. */
function runCli(
    args: string[],
    env: Record<string, string | undefined> = {}
): Promise<{ code: number; out: string; err: string }> {
    const proc = spawn(process.execPath, [BIN, ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
    });
    const out: string[] = [];
    const err: string[] = [];
    proc.stdout?.on('data', (chunk: Buffer) => out.push(String(chunk)));
    proc.stderr?.on('data', (chunk: Buffer) => err.push(String(chunk)));
    return new Promise<number>((resolveCode) => {
        proc.once('close', resolveCode);
    }).then((code) => ({ code, out: out.join(''), err: err.join('') }));
}

describe('ndigo secrets', () => {
    test('keygen prints a base64url 32-byte key that AESGCMCipher accepts', async () => {
        const result = await runCli(['secrets', 'keygen']);
        expect(result.code).toBe(0);
        const key = result.out.trim();
        expect(Buffer.from(key, 'base64url')).toHaveLength(32);
        // The cipher validates and accepts the generated key.
        expect(() => new AESGCMCipher(key)).not.toThrow();
    });

    test('encrypt prints a {cipher:v1:...} marker bound to the key path', async () => {
        const key = (await runCli(['secrets', 'keygen'])).out.trim();
        const result = await runCli(['secrets', 'encrypt', 's3cret', 'db.password'], { NDIGO_SECRET_KEY: key });
        expect(result.code).toBe(0);
        const marker = result.out.trim();
        expect(marker.startsWith('{cipher:v1:')).toBe(true);

        // Decrypts with the same key and key path; a different key path fails
        // auth (AAD binding).
        const cipher = new AESGCMCipher(key);
        expect(cipher.decrypt(marker, 'db.password')).toBe('s3cret');
        expect(() => cipher.decrypt(marker, 'other.path')).toThrow(/authentication rejected/);
    });

    test('encrypt exits 1 with the reason when NDIGO_SECRET_KEY is missing', async () => {
        const result = await runCli(['secrets', 'encrypt', 'value', 'db.password'], { NDIGO_SECRET_KEY: undefined });
        expect(result.code).toBe(1);
        expect(result.err).toContain('NDIGO_SECRET_KEY is not set');
        expect(result.out).toBe('');
    });

    test('both verbs appear in the command index', async () => {
        const result = await runCli(['commands', '--json']);
        expect(result.code).toBe(0);
        const index = JSON.parse(result.out) as { commands: Array<{ command: string }> };
        const commands = index.commands.map((entry) => entry.command);
        expect(commands).toContain('secrets keygen');
        expect(commands).toContain('secrets encrypt');
    });
});
