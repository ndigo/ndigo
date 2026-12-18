// @vitest-environment node
/**
 * Real-bin specs for `ndigo docs`: shipped guide listing, offline lookup from
 * an application directory, the `--json` contract, and unknown-guide errors.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');
const ASSETS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'agent');
const GUIDES = join(ASSETS, 'guides');
const manifest = JSON.parse(readFileSync(join(ASSETS, 'guides.json'), 'utf8')) as {
    groups: { guides: { slug: string; title: string }[] }[];
    contributing?: { slug: string; title: string }[];
};
const guides = [...manifest.groups.flatMap((group) => group.guides), ...(manifest.contributing ?? [])];
const SAMPLE = 'orm-and-migrations';

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Result {
    readonly code: number;
    readonly out: string;
    readonly err: string;
}

function runCli(args: string[], cwd?: string): Promise<Result> {
    const proc = spawn(process.execPath, [BIN, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: string[] = [];
    const err: string[] = [];
    if (proc.stdout !== null) {
        void (async () => {
            for await (const chunk of proc.stdout) out.push(String(chunk));
        })().catch(() => undefined);
    }
    if (proc.stderr !== null) {
        void (async () => {
            for await (const chunk of proc.stderr) err.push(String(chunk));
        })().catch(() => undefined);
    }
    return new Promise<number>((resolveCode) => {
        proc.once('close', resolveCode);
    }).then((code) => ({ code, out: out.join(''), err: err.join('') }));
}

describe('ndigo docs', () => {
    it('lists every shipped guide with its slug and title', async () => {
        const result = await runCli(['docs']);
        expect(result.code).toBe(0);
        expect(result.err).toBe('');
        expect(result.out).toBe(guides.map((guide) => `${guide.slug}\t${guide.title}`).join('\n') + '\n');
    });

    it('prints a guide body from an application directory outside the framework checkout', async () => {
        const appDir = mkdtempSync(join(tmpdir(), 'ndigo-docs-'));
        dirs.push(appDir);
        const result = await runCli(['docs', SAMPLE], appDir);
        expect(result.code).toBe(0);
        expect(result.err).toBe('');
        expect(result.out).toBe(readFileSync(join(GUIDES, `${SAMPLE}.md`), 'utf8'));
        expect(result.out).toContain('# ORM & Migrations');
    });

    it('emits the guide list and one guide body with --json', async () => {
        const list = await runCli(['docs', '--json']);
        expect(list.code).toBe(0);
        const parsedList = JSON.parse(list.out) as {
            version: number;
            count: number;
            guides: { slug: string; title: string; url: string }[];
        };
        expect(parsedList.version).toBe(1);
        expect(parsedList.count).toBe(guides.length);
        expect(parsedList.guides[0]).toEqual({
            slug: guides[0]?.slug,
            title: guides[0]?.title,
            url: `https://ndigo.dev/guides/${guides[0]?.slug}/`,
        });

        const one = await runCli(['docs', SAMPLE, '--json']);
        expect(one.code).toBe(0);
        const parsedOne = JSON.parse(one.out) as { slug: string; title: string; url: string; content: string };
        expect(parsedOne).toEqual({
            slug: SAMPLE,
            title: 'ORM & Migrations',
            url: `https://ndigo.dev/guides/${SAMPLE}/`,
            content: readFileSync(join(GUIDES, `${SAMPLE}.md`), 'utf8'),
        });
    });

    it('rejects an unknown or path-like guide as a usage error', async () => {
        const inputs = ['not-a-guide', '../README'];
        const results = await Promise.all(inputs.map((guide) => runCli(['docs', guide])));
        for (const [index, result] of results.entries()) {
            const guide = inputs[index];
            expect(result.code).toBe(2);
            expect(result.out).toBe('');
            expect(result.err).toContain(`unknown guide '${guide}'`);
            expect(result.err).toContain('ndigo docs');
        }
    });
});
