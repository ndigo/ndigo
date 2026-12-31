/**
 * `LibSQLOutboxStore` tests — including the transactional proof: an append
 * inside a `DrizzleTransactionManager` bracket commits and rolls back with
 * the business data on the same connection.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { delay } from '@ndigo/util';
import { JobHandlerRegistry, JobOutboxPublisher, JobQueue, JobRunner, OutboxRelay } from '@ndigo/jobs';
import { DrizzleDataSource, DrizzleTransactionManager, LibSQLJobStore, LibSQLOutboxStore } from '../src/index';

const stores: Array<{ destroy(): Promise<void> }> = [];
const directories: string[] = [];
afterEach(async () => {
    for (const store of stores) {
        // oxlint-disable-next-line no-await-in-loop -- close every store before the clients it may borrow
        await store.destroy();
    }
    for (const directory of directories) {
        // oxlint-disable-next-line no-await-in-loop -- isolated file handles must be released before directory cleanup
        await rm(directory, { recursive: true, force: true });
    }
    stores.length = directories.length = 0;
});

function openStore(): LibSQLOutboxStore {
    const store = new LibSQLOutboxStore({ url: ':memory:' });
    stores.push(store);
    return store;
}

describe('LibSQLOutboxStore', () => {
    test('append → claimPending → markPublished, with an exclusive lease', async () => {
        const store = openStore();

        const entry = await store.append({ type: 'order.placed', payload: { id: 'o1' } });
        expect(await store.size()).toBe(1);

        const claimed = await store.claimPending({ limit: 10, leaseMs: 1000 });
        expect(claimed).toEqual([entry]);
        expect(await store.claimPending({ limit: 10, leaseMs: 1000 })).toHaveLength(0);

        await store.markPublished(entry.id);
        expect(await store.size()).toBe(0);
    });

    test('an expired lease re-surfaces the entry; prune removes published history', async () => {
        const store = openStore();
        const entry = await store.append({ type: 'a' });
        await store.claimPending({ limit: 10, leaseMs: 1 });

        await delay(10);
        expect(await store.claimPending({ limit: 10, leaseMs: 1000 })).toHaveLength(1);

        await store.markPublished(entry.id);
        expect(await store.prunePublished(0)).toBe(1);
        expect(await store.prunePublished(0)).toBe(0);
    });

    test('append preserves per-job maxAttempts/timeoutMs through storage and claim', async () => {
        const store = openStore();
        const entry = await store.append({
            type: 'order.placed',
            payload: { id: 'o-options' },
            maxAttempts: 4,
            timeoutMs: 1200,
        });
        expect(entry).toMatchObject({ maxAttempts: 4, timeoutMs: 1200 });
        const claimed = await store.claimPending({ limit: 10, leaseMs: 1000 });
        expect(claimed).toEqual([entry]);
        await expect(store.append({ type: 'x', maxAttempts: 0 })).rejects.toThrow(/maxAttempts/);
        await expect(store.append({ type: 'x', timeoutMs: 0 })).rejects.toThrow(/timeoutMs/);
    });

    test('an existing outbox table without the option columns is upgraded in place', async () => {
        const client = createClient({ url: ':memory:' });
        await client.execute(`CREATE TABLE ndigo_outbox (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            payload TEXT NOT NULL,
            occurred_at INTEGER NOT NULL,
            lease_expires_at INTEGER,
            published_at INTEGER
        )`);
        const store = new LibSQLOutboxStore({ client });
        stores.push(store);
        const entry = await store.append({ type: 'legacy.upgraded', payload: { ok: true }, maxAttempts: 6 });
        expect(entry.maxAttempts).toBe(6);
        const [claimed] = await store.claimPending({ leaseMs: 1000 });
        expect(claimed).toMatchObject({ type: 'legacy.upgraded', maxAttempts: 6 });
        const columns = await client.execute('PRAGMA table_info("ndigo_outbox")');
        const names = columns.rows.map((row) => String(row.name));
        expect(names).toEqual(expect.arrayContaining(['max_attempts', 'timeout_ms']));
        await store.destroy();
        client.close();
    });

    test('construction performs no SQL; initialize() provisions once and is idempotent', async () => {
        const client = createClient({ url: ':memory:' });
        const realBatch = client.batch.bind(client);
        const realExecute = client.execute.bind(client);
        let sqlCalls = 0;
        vi.spyOn(client, 'batch').mockImplementation(((...args: Parameters<Client['batch']>) => {
            sqlCalls += 1;
            return realBatch(...args);
        }) as Client['batch']);
        vi.spyOn(client, 'execute').mockImplementation(((...args: Parameters<Client['execute']>) => {
            sqlCalls += 1;
            return realExecute(...args);
        }) as Client['execute']);

        const store = new LibSQLOutboxStore({ client, autoInitialize: false });
        stores.push(store);
        expect(sqlCalls).toBe(0);

        await store.initialize();
        expect(sqlCalls).toBeGreaterThan(0);
        const afterFirst = sqlCalls;
        await store.initialize();
        expect(sqlCalls).toBe(afterFirst); // memoized — no second DDL batch

        const entry = await store.append({ type: 'lazy.ok' });
        expect(entry.type).toBe('lazy.ok');
        await store.destroy();
        client.close();
    });

    test('autoInitialize: false falls back to lazy provisioning on first operation', async () => {
        const store = new LibSQLOutboxStore({ url: ':memory:', autoInitialize: false });
        stores.push(store);
        const entry = await store.append({ type: 'lazy.first' });
        expect(entry.type).toBe('lazy.first');
        expect(await store.size()).toBe(1);
    });

    test('clock option drives occurredAt, lease expiry, publishedAt, and prune cutoffs', async () => {
        let now = 1000;
        const store = new LibSQLOutboxStore({ url: ':memory:', clock: () => now });
        stores.push(store);

        const entry = await store.append({ type: 'lease.test' });
        expect(entry.occurredAt).toBe(1000);
        expect(await store.claimPending({ leaseMs: 100 })).toHaveLength(1);
        expect(await store.claimPending({ leaseMs: 100 })).toHaveLength(0);
        now = 1100; // exact lease expiry boundary
        expect(await store.claimPending({ leaseMs: 100 })).toHaveLength(1);

        now = 2000;
        await store.markPublished(entry.id);
        expect(await store.prunePublished(500)).toBe(0); // cutoff 1500 < publishedAt 2000
        now = 2600; // cutoff 2100 >= publishedAt 2000
        expect(await store.prunePublished(500)).toBe(1);
    });

    test('concurrent initialize() calls on one file are idempotent', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'ndigo-outbox-init-'));
        directories.push(directory);
        const url = `file:${join(directory, 'app.db')}`;
        const first = new LibSQLOutboxStore({ url, autoInitialize: false });
        const second = new LibSQLOutboxStore({ url, autoInitialize: false });
        stores.push(first, second);

        await Promise.all([first.initialize(), second.initialize()]);
        await first.append({ type: 'shared' });
        expect(await second.claimPending({ leaseMs: 1000 })).toHaveLength(1);
    });

    test('append validates its input', async () => {
        const store = openStore();

        await expect(store.append({ type: '  ' })).rejects.toThrow(/non-empty string/);
    });
});

describe('transactional outbox on the application data source', () => {
    async function openTransactional(): Promise<{
        dataSource: DrizzleDataSource;
        transactionManager: DrizzleTransactionManager;
        outbox: LibSQLOutboxStore;
    }> {
        const directory = await mkdtemp(join(tmpdir(), 'ndigo-outbox-'));
        directories.push(directory);
        const dataSource = new DrizzleDataSource({ url: `file:${join(directory, 'app.db')}` });
        await dataSource.init([]);
        const outbox = new LibSQLOutboxStore({ client: dataSource.client });
        stores.push(outbox);
        return { dataSource, transactionManager: new DrizzleTransactionManager(dataSource), outbox };
    }

    test('a rolled-back transaction discards the outbox entry with the business write', async () => {
        const { dataSource, transactionManager, outbox } = await openTransactional();
        await dataSource.client.execute('CREATE TABLE orders (id TEXT NOT NULL)');

        await expect(
            transactionManager.run(async () => {
                await dataSource.client.execute("INSERT INTO orders VALUES ('o1')");
                await outbox.append({ type: 'order.placed', payload: { id: 'o1' } });
                throw new Error('payment declined');
            })
        ).rejects.toThrow('payment declined');

        const orders = await dataSource.client.execute('SELECT COUNT(*) FROM orders');
        expect(Number(orders.rows[0]?.[0])).toBe(0);
        expect(await outbox.size()).toBe(0);
    });

    test('a committed transaction leaves the entry for the relay', async () => {
        const { transactionManager, outbox } = await openTransactional();

        await transactionManager.run(async () => {
            await outbox.append({ type: 'order.placed', payload: { id: 'o2' } });
        });

        expect(await outbox.size()).toBe(1);
        const [claimed] = await outbox.claimPending({ leaseMs: 1000 });
        expect(claimed?.payload).toEqual({ id: 'o2' });
    });
});

describe('outbox → jobs end to end', () => {
    test('per-entry job policy survives LibSQLOutboxStore → JobOutboxPublisher → LibSQLJobStore', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'ndigo-outbox-policy-'));
        directories.push(directory);
        const dataSource = new DrizzleDataSource({ url: `file:${join(directory, 'app.db')}` });
        await dataSource.init([]);
        const outbox = new LibSQLOutboxStore({ client: dataSource.client });
        const jobs = new LibSQLJobStore({ url: `file:${join(directory, 'jobs.db')}` });
        stores.push(outbox, jobs);
        const queue = new JobQueue({ driver: jobs });
        const relay = new OutboxRelay({ store: outbox, publisher: new JobOutboxPublisher(queue) });
        await outbox.append({ type: 'notify', payload: { id: 'n1' }, maxAttempts: 9, timeoutMs: 5000 });
        expect(await relay.tick()).toBe(1);
        const [job] = await jobs.claim({ limit: 1, leaseMs: 1000 });
        expect(job).toMatchObject({ type: 'notify', maxAttempts: 9, timeoutMs: 5000 });
        await relay.destroy();
    });

    test('a committed outbox entry is relayed into the durable queue and executed', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'ndigo-outbox-e2e-'));
        directories.push(directory);
        const dataSource = new DrizzleDataSource({ url: `file:${join(directory, 'app.db')}` });
        await dataSource.init([]);
        const outbox = new LibSQLOutboxStore({ client: dataSource.client });
        const jobs = new LibSQLJobStore({ url: `file:${join(directory, 'jobs.db')}` });
        stores.push(outbox, jobs);
        const transactionManager = new DrizzleTransactionManager(dataSource);

        const queue = new JobQueue({ driver: jobs });
        const registry = new JobHandlerRegistry();
        const handled: unknown[] = [];
        registry.register('order.placed', (payload) => {
            handled.push(payload);
        });
        const runner = new JobRunner({ driver: jobs, registry, leaseMs: 1000 });
        const relay = new OutboxRelay({ store: outbox, publisher: new JobOutboxPublisher(queue), leaseMs: 1000 });

        await transactionManager.run(async () => {
            await outbox.append({ type: 'order.placed', payload: { id: 'o3' } });
        });

        expect(await relay.tick()).toBe(1);
        expect(await outbox.size()).toBe(0);
        expect(await jobs.size()).toBe(1);

        expect(await runner.tick()).toBe(1);
        await runner.drain();
        expect(handled).toEqual([{ id: 'o3' }]);
        expect(await jobs.size()).toBe(0);

        await relay.destroy();
        await runner.destroy();
    });
});
