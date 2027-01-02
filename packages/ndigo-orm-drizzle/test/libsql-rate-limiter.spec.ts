/**
 * `LibSQLRateLimiter` — the shared-file `RateLimiter` on libSQL/SQLite:
 * atomic fixed-window accounting, exact window anchoring, bucket identity,
 * sweep/cap bounds, failure policy, lifecycle, and shared budgets across real
 * child processes.
 */
// @vitest-environment node
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LibSQLRateLimiter, ndigoRateLimitsStatements, type LibSQLRateLimiterInit } from '../src/index';

interface Decision {
    readonly allowed: boolean;
    readonly retryAfterMs: number;
}

const WORKER = fileURLToPath(new URL('./fixtures/libsql-rate-limiter-worker.ts', import.meta.url));
// Run from the repo root so tsx does not apply the package tsconfig's
// `@ndigo/* -> src` paths (workspace imports resolve to built package libs).
const WORKER_CWD = fileURLToPath(new URL('../../..', import.meta.url));
const limiters: LibSQLRateLimiter[] = [];
const clients: Client[] = [];
const directories: string[] = [];

afterEach(async () => {
    vi.restoreAllMocks();
    for (const limiter of limiters) {
        // oxlint-disable-next-line no-await-in-loop -- close every limiter before its borrowed client
        await limiter.destroy();
    }
    for (const client of clients) client.close();
    for (const directory of directories) {
        // oxlint-disable-next-line no-await-in-loop -- isolated file handles must be released before directory cleanup
        await rm(directory, { recursive: true, force: true });
    }
    limiters.length = clients.length = directories.length = 0;
});

function memoryClient(): {
    client: Client;
    limiter: (init?: Partial<LibSQLRateLimiterInit>) => LibSQLRateLimiter;
} {
    const client = createClient({ url: ':memory:' });
    clients.push(client);
    return {
        client,
        limiter: (init = {}) => {
            const limiter = new LibSQLRateLimiter({ client, sweepIntervalMs: 0, ...init });
            limiters.push(limiter);
            return limiter;
        },
    };
}

async function fileUrl(name = 'rate-limits.db'): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'ndigo-rate-limit-'));
    directories.push(directory);
    return `file:${join(directory, name)}`;
}

function runWorker(
    url: string,
    namespace: string,
    key: string,
    limit: number,
    windowMs: number,
    count: number
): Promise<Decision[]> {
    return new Promise((resolve, reject) => {
        const child = spawn(
            process.execPath,
            ['--import', 'tsx', WORKER, url, namespace, key, String(limit), String(windowMs), String(count)],
            { cwd: WORKER_CWD, stdio: ['ignore', 'pipe', 'pipe'] }
        );
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk: string) => {
            stderr += chunk;
        });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`rate-limiter worker exited with ${String(code)}: ${stderr}`));
                return;
            }
            try {
                resolve(JSON.parse(stdout) as Decision[]);
            } catch (error) {
                reject(new Error(`rate-limiter worker printed invalid JSON: ${stdout}`, { cause: error }));
            }
        });
    });
}

describe('LibSQLRateLimiter', () => {
    test('atomically enforces the limit and anchors the window at the first request', async () => {
        let now = 1_000_000;
        const { client } = memoryClient();
        const limiter = new LibSQLRateLimiter({
            client,
            namespace: 'anchor',
            clock: () => now,
            sweepIntervalMs: 0,
        });
        limiters.push(limiter);
        const policy = { limit: 2, windowMs: 1_000 };

        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: true, retryAfterMs: 0 });
        now = 1_000_200;
        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: true, retryAfterMs: 0 });
        // The second request does not extend the window: expiry stays 1_001_000.
        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: false, retryAfterMs: 800 });
        now = 1_000_999;
        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: false, retryAfterMs: 1 });

        now = 1_001_000;
        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(await limiter.consume('/route:203.0.113.7', policy)).toEqual({ allowed: false, retryAfterMs: 1_000 });
    });

    test('stores buckets as ndigo:rl:<namespace>:<windowMs>:<key>', async () => {
        const { client, limiter } = memoryClient();
        const shared = limiter({ namespace: 'prod' });
        const policy = { limit: 1, windowMs: 60_000 };

        expect((await shared.consume('/status:203.0.113.7', policy)).allowed).toBe(true);
        const rows = await client.execute(`SELECT bucket FROM ndigo_rate_limits`);
        expect(rows.rows.map((row) => row[0])).toEqual(['ndigo:rl:prod:60000:/status:203.0.113.7']);
    });

    test('instances sharing a database enforce one budget; keys, windows, and namespaces stay independent', async () => {
        const { limiter } = memoryClient();
        const first = limiter({ namespace: 'app' });
        const second = limiter({ namespace: 'app' });
        const other = limiter({ namespace: 'other' });
        const policy = { limit: 1, windowMs: 60_000 };

        expect((await first.consume('/a:198.51.100.1', policy)).allowed).toBe(true);
        expect(await second.consume('/a:198.51.100.1', policy)).toMatchObject({ allowed: false });
        expect((await first.consume('/b:198.51.100.1', policy)).allowed).toBe(true);
        expect((await first.consume('/a:198.51.100.2', policy)).allowed).toBe(true);
        expect((await first.consume('/a:198.51.100.1', { limit: 1, windowMs: 30_000 })).allowed).toBe(true);
        expect((await other.consume('/a:198.51.100.1', policy)).allowed).toBe(true);
    });

    test('two processes share one budget: a second process is denied after the first exhausts it', async () => {
        const url = await fileUrl();
        const first = await runWorker(url, 'cluster', '/status:203.0.113.9', 3, 60_000, 2);
        expect(first).toEqual([
            { allowed: true, retryAfterMs: 0 },
            { allowed: true, retryAfterMs: 0 },
        ]);

        const second = await runWorker(url, 'cluster', '/status:203.0.113.9', 3, 60_000, 2);
        expect(second).toHaveLength(2);
        expect(second[0]).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(second[1]?.allowed).toBe(false);
        expect(second[1]?.retryAfterMs).toBeGreaterThan(0);
    });

    test('concurrent processes cannot exceed the shared limit or lose updates', async () => {
        const url = await fileUrl();
        const limit = 10;
        const [left, right] = await Promise.all([
            runWorker(url, 'cluster', '/login:203.0.113.10', limit, 60_000, 12),
            runWorker(url, 'cluster', '/login:203.0.113.10', limit, 60_000, 12),
        ]);
        const all = [...left, ...right];
        expect(all).toHaveLength(24);
        expect(all.filter((decision) => decision.allowed)).toHaveLength(limit);
        expect(all.filter((decision) => !decision.allowed)).toHaveLength(24 - limit);
        expect(all.filter((decision) => !decision.allowed).every((decision) => decision.retryAfterMs > 0)).toBe(true);
    });

    test('sweep deletes expired rows and evicts oldest-expiring live rows over maxEntries', async () => {
        let now = 1_000;
        const { client, limiter } = memoryClient();
        const shared = limiter({ clock: () => now, maxEntries: 2 });
        const policy = { limit: 10, windowMs: 1_000 };

        await shared.consume('old', policy);
        now = 1_100;
        await shared.consume('mid', policy);
        now = 1_200;
        await shared.consume('new', policy);

        expect(await shared.sweep(1_200)).toEqual({ expired: 0, evicted: 1 });
        expect(
            (await client.execute(`SELECT bucket FROM ndigo_rate_limits ORDER BY bucket`)).rows.map((r) => r[0])
        ).toEqual(['ndigo:rl:ndigo:1000:mid', 'ndigo:rl:ndigo:1000:new']);

        expect(await shared.sweep(3_000)).toEqual({ expired: 2, evicted: 0 });
        expect((await client.execute(`SELECT COUNT(*) FROM ndigo_rate_limits`)).rows[0]?.[0]).toBe(0);
    });

    test('automatic sweep runs at most once per sweepIntervalMs', async () => {
        let now = 0;
        const { client, limiter } = memoryClient();
        const shared = limiter({ clock: () => now, sweepIntervalMs: 1_000 });
        const policy = { limit: 5, windowMs: 400 };

        await shared.consume('a', policy);
        now = 600;
        await shared.consume('b', policy);
        expect((await client.execute(`SELECT bucket FROM ndigo_rate_limits`)).rows).toHaveLength(2);

        now = 1_000;
        await shared.consume('c', policy); // first sweep at t=1000 clears both expired rows
        expect((await client.execute(`SELECT bucket FROM ndigo_rate_limits`)).rows.map((r) => r[0])).toEqual([
            'ndigo:rl:ndigo:400:c',
        ]);
    });

    test('fail-closed by default; fail-open logs and allows store failures', async () => {
        const closedClient = createClient({ url: ':memory:' });
        clients.push(closedClient);
        const closed = new LibSQLRateLimiter({ client: closedClient });
        limiters.push(closed);
        await closed.consume('k', { limit: 1, windowMs: 1_000 });
        closedClient.close();
        await expect(closed.consume('k', { limit: 1, windowMs: 1_000 })).rejects.toThrow();

        const openClient = createClient({ url: ':memory:' });
        clients.push(openClient);
        const open = new LibSQLRateLimiter({ client: openClient, onError: 'fail-open', namespace: 'open' });
        limiters.push(open);
        await open.consume('k', { limit: 1, windowMs: 1_000 });
        openClient.close();
        await expect(open.consume('k', { limit: 1, windowMs: 1_000 })).resolves.toEqual({
            allowed: true,
            retryAfterMs: 0,
        });
    });

    test('validates policies, keys, and constructor options', async () => {
        const { limiter } = memoryClient();
        const shared = limiter();

        await expect(shared.consume('k', { limit: 0, windowMs: 1_000 })).rejects.toThrow(RangeError);
        await expect(shared.consume('k', { limit: 1.5, windowMs: 1_000 })).rejects.toThrow(RangeError);
        await expect(shared.consume('', { limit: 1, windowMs: 1_000 })).rejects.toThrow(/non-empty/);
        await expect(shared.consume('a b', { limit: 1, windowMs: 1_000 })).rejects.toThrow(/space-free/);
        expect(() => new LibSQLRateLimiter({ namespace: 'bad namespace' })).toThrow(/namespace/);
        expect(() => new LibSQLRateLimiter({ maxEntries: 0 })).toThrow(RangeError);
        expect(() => new LibSQLRateLimiter({ sweepIntervalMs: -1 })).toThrow(RangeError);
    });

    test('destroy seals the limiter and leaves borrowed clients usable; data survives an owned reopen', async () => {
        const { client, limiter } = memoryClient();
        const borrowed = limiter();
        await borrowed.consume('k', { limit: 1, windowMs: 1_000 });
        await borrowed.destroy();
        await borrowed.destroy();
        expect(await client.execute('SELECT 1')).toBeDefined();
        await expect(borrowed.consume('k', { limit: 1, windowMs: 1_000 })).rejects.toThrow(/destroyed/);
        await expect(borrowed.sweep()).rejects.toThrow(/destroyed/);

        const url = await fileUrl();
        const first = new LibSQLRateLimiter({ url, namespace: 'durable', sweepIntervalMs: 0 });
        expect((await first.consume('k', { limit: 1, windowMs: 60_000 })).allowed).toBe(true);
        await first.destroy();

        const reopened = new LibSQLRateLimiter({ url, namespace: 'durable', sweepIntervalMs: 0 });
        limiters.push(reopened);
        expect((await reopened.consume('k', { limit: 1, windowMs: 60_000 })).allowed).toBe(false);
    });

    test('the exported DDL statements provision the table idempotently', async () => {
        const client = createClient({ url: ':memory:' });
        clients.push(client);
        for (const sql of ndigoRateLimitsStatements()) {
            // oxlint-disable-next-line no-await-in-loop -- DDL statements run in declaration order
            await client.execute(sql);
        }
        for (const sql of ndigoRateLimitsStatements()) {
            // oxlint-disable-next-line no-await-in-loop -- second pass proves idempotence
            await client.execute(sql);
        }
        const tables = await client.execute(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ndigo_rate_limits'`
        );
        expect(tables.rows).toHaveLength(1);
    });
});
