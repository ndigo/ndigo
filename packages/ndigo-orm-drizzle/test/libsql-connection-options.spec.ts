// @vitest-environment node
/**
 * Shared libSQL connection options (`client`/`ownsClient`, `timeout`,
 * `concurrency`) on `DrizzleDataSource` and the libSQL stores.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, describe, expect, test } from 'vitest';
import { DrizzleDataSource, LibSQLJobStore } from '../src/index';

const cleanups: Array<() => Promise<void> | void> = [];
const directories: string[] = [];

afterEach(async () => {
    while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        // oxlint-disable-next-line no-await-in-loop -- cleanups run sequentially
        await cleanup?.();
    }
    for (const directory of directories) {
        // oxlint-disable-next-line no-await-in-loop -- release files before removal
        await rm(directory, { recursive: true, force: true });
    }
    directories.length = 0;
});

async function tempUrl(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'ndigo-conn-'));
    directories.push(directory);
    return `file:${join(directory, 'app.db')}`;
}

function trackDataSource(init: ConstructorParameters<typeof DrizzleDataSource>[0] = {}): DrizzleDataSource {
    const dataSource = new DrizzleDataSource(init);
    cleanups.push(() => dataSource.destroy());
    return dataSource;
}

describe('libSQL connection options', () => {
    test('DrizzleDataSource wraps an injected client and leaves it open on destroy (borrowed)', async () => {
        const client = createClient({ url: ':memory:' });
        cleanups.push(() => client.close());
        const dataSource = trackDataSource({ client });

        await dataSource.client.execute('CREATE TABLE t (v TEXT)');
        await dataSource.client.execute({ sql: 'INSERT INTO t (v) VALUES (?)', args: ['kept'] });
        await dataSource.destroy();

        const rows = await client.execute('SELECT v FROM t');
        expect(rows.rows[0]?.[0]).toBe('kept');
        expect(client.closed).toBe(false);
    });

    test('ownsClient transfers ownership of an injected client (closed on destroy)', async () => {
        const client = createClient({ url: ':memory:' });
        const dataSource = trackDataSource({ client, ownsClient: true });
        await dataSource.destroy();
        expect(client.closed).toBe(true);
    });

    test('timeout applies to the client pool: a held write lock times out at the configured ms', async () => {
        const url = await tempUrl();
        const dataSource = trackDataSource({ url, timeout: 80, concurrency: 3 });
        await dataSource.client.execute('CREATE TABLE t (v TEXT)');

        const holder = createClient({ url, timeout: 0 });
        cleanups.push(() => holder.close());
        const tx = await holder.transaction('write');
        await tx.execute('INSERT INTO t (v) VALUES (1)');
        cleanups.push(() => tx.rollback());

        const started = Date.now();
        await expect(
            dataSource.client.execute({ sql: 'INSERT INTO t (v) VALUES (?)', args: ['blocked'] })
        ).rejects.toThrow(/SQLITE_BUSY|database is locked/);
        const elapsed = Date.now() - started;
        expect(elapsed).toBeGreaterThanOrEqual(50);
        expect(elapsed).toBeLessThan(2_000);
    });

    test('concurrency caps the connection pool', async () => {
        const url = await tempUrl();
        const dataSource = trackDataSource({ url, concurrency: 2 });
        await dataSource.client.execute('CREATE TABLE t (v TEXT)');

        const tx1 = await dataSource.client.transaction('deferred');
        const tx2 = await dataSource.client.transaction('deferred');
        cleanups.push(
            async () => {
                await tx1.rollback();
                await tx2.rollback();
            },
            () => undefined
        );

        await expect(dataSource.client.execute('SELECT 1')).rejects.toThrow(
            /All 2 of this client's connections are held by open transactions/
        );
    });

    test('libSQL stores forward timeout and concurrency to their owned client', async () => {
        const url = await tempUrl();
        const store = new LibSQLJobStore({
            url,
            timeout: 60,
            concurrency: 2,
            busyRetry: { attempts: 1 },
        });
        cleanups.push(() => store.destroy());
        await store.size(); // provision the schema before locking

        const holder = createClient({ url, timeout: 0 });
        cleanups.push(() => holder.close());
        const tx = await holder.transaction('write');
        await tx.execute(
            `INSERT INTO ndigo_jobs (id, type, payload, attempts, max_attempts, run_at, created_at)
             VALUES ('held', 'held', '{}', 0, 1, 0, 0)`
        );
        cleanups.push(() => tx.rollback());

        const started = Date.now();
        await expect(store.enqueue({ type: 'blocked', payload: {} })).rejects.toThrow(/SQLITE_BUSY|database is locked/);
        expect(Date.now() - started).toBeGreaterThanOrEqual(40);
    });
});
