/**
 * SQLite `SQLITE_BUSY` retry, event-loop-yielding pauses, recoverable schema
 * initialization, and same-process shared-file concurrency for the libSQL
 * stores.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { delay } from '@ndigo/util';
import { isSqliteBusyError, resolveSqliteBusyRetry, withSqliteBusyRetry, SqliteBusyRetrier } from '../src/sqlite-busy';
import { LibSQLJobStore, LibSQLOutboxStore, LibSQLQueueMessageStore } from '../src/index';

const stores: Array<{ destroy?(): Promise<void> | void; dispose?(): void }> = [];
const clients: Client[] = [];
const directories: string[] = [];

afterEach(async () => {
    for (const store of stores) {
        if (store.destroy) {
            // oxlint-disable-next-line no-await-in-loop -- each store must release its client before cleanup
            await store.destroy();
        } else {
            store.dispose?.();
        }
    }
    for (const client of clients) client.close();
    for (const directory of directories) {
        // oxlint-disable-next-line no-await-in-loop -- each directory must be closed before removal
        await rm(directory, { recursive: true, force: true });
    }
    stores.length = clients.length = directories.length = 0;
});

/** A busy-shaped error with the libSQL code + message. */
function busyError(): Error & { code: string } {
    return Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' });
}

describe('SQLite busy retry helpers', () => {
    test('recognises busy/locked errors by code, message, and cause chain', () => {
        expect(isSqliteBusyError({ code: 'SQLITE_BUSY' })).toBe(true);
        expect(isSqliteBusyError({ message: 'SQLITE_BUSY: database is locked' })).toBe(true);
        expect(isSqliteBusyError(new Error('database table is locked'))).toBe(true);
        expect(isSqliteBusyError(new Error('wrapped', { cause: busyError() }))).toBe(true);
        expect(isSqliteBusyError(new Error('syntax error'))).toBe(false);
        expect(isSqliteBusyError(null)).toBe(false);
    });

    test('validates retry options', () => {
        expect(resolveSqliteBusyRetry(undefined)).toEqual({ attempts: 20, delayMs: 25 });
        expect(() => resolveSqliteBusyRetry({ attempts: 0 })).toThrow(/attempts/);
        expect(() => resolveSqliteBusyRetry({ delayMs: -1 })).toThrow(/delayMs/);
    });

    test('retries busy failures with a timer pause and gives up after attempts', async () => {
        let calls = 0;
        const result = await withSqliteBusyRetry(
            () => {
                calls += 1;
                return calls < 3 ? Promise.reject(busyError()) : Promise.resolve('ok');
            },
            { attempts: 5, delayMs: 1 }
        );
        expect(result).toBe('ok');
        expect(calls).toBe(3);

        let exhausted = 0;
        await expect(
            withSqliteBusyRetry(
                () => {
                    exhausted += 1;
                    return Promise.reject(busyError());
                },
                { attempts: 2, delayMs: 1 }
            )
        ).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
        expect(exhausted).toBe(2);
    });

    test('non-busy failures are not retried', async () => {
        let calls = 0;
        await expect(
            withSqliteBusyRetry(
                () => {
                    calls += 1;
                    return Promise.reject(new Error('syntax error'));
                },
                { attempts: 5, delayMs: 1 }
            )
        ).rejects.toThrow(/syntax error/);
        expect(calls).toBe(1);
    });

    test('the retry pause yields the event loop (a timer fires while retrying)', async () => {
        let fired = false;
        const timer = setTimeout(() => {
            fired = true;
        }, 10);
        let calls = 0;
        const value = await withSqliteBusyRetry(
            () => {
                calls += 1;
                return calls === 1 ? Promise.reject(busyError()) : Promise.resolve('done');
            },
            { attempts: 5, delayMs: 20 }
        );
        clearTimeout(timer);
        expect(value).toBe('done');
        expect(fired).toBe(true);
    });
});

describe('libSQL store busy retry and recoverable schema init', () => {
    test('LibSQLJobStore retries a transient SQLITE_BUSY statement', async () => {
        const client = createClient({ url: ':memory:' });
        clients.push(client);
        const realExecute = client.execute.bind(client);
        let failuresLeft = 2;
        vi.spyOn(client, 'execute').mockImplementation(((
            stmt: Parameters<Client['execute']>[0],
            args?: Parameters<Client['execute']>[1]
        ) => {
            if (failuresLeft > 0) {
                failuresLeft -= 1;
                return Promise.reject(busyError());
            }
            return realExecute(stmt, args);
        }) as Client['execute']);

        const store = new LibSQLJobStore({ client, busyRetry: { attempts: 5, delayMs: 1 } });
        stores.push(store);
        const record = await store.enqueue({ type: 'retry.me', payload: {} });
        expect(record.type).toBe('retry.me');
        expect(await store.size()).toBe(1);
    });

    test('a transient (non-busy) schema-init failure is not sticky — the next operation retries DDL', async () => {
        const client = createClient({ url: ':memory:' });
        clients.push(client);
        const realBatch = client.batch.bind(client);
        let batchCalls = 0;
        vi.spyOn(client, 'batch').mockImplementation(((
            stmts: Parameters<Client['batch']>[0],
            mode?: Parameters<Client['batch']>[1]
        ) => {
            batchCalls += 1;
            if (batchCalls === 1) {
                return Promise.reject(new Error('transient schema failure'));
            }
            return realBatch(stmts, mode);
        }) as Client['batch']);

        const store = new LibSQLJobStore({ client, busyRetry: { attempts: 2, delayMs: 1 } });
        stores.push(store);
        await expect(store.enqueue({ type: 'first.try', payload: {} })).rejects.toThrow(/transient schema failure/);
        // The memo cleared on failure: the next operation re-runs the schema DDL.
        const record = await store.enqueue({ type: 'second.try', payload: {} });
        expect(record.type).toBe('second.try');
        expect(batchCalls).toBeGreaterThanOrEqual(2);
    });

    test('a transient SQLITE_BUSY during schema init is retried within the same call', async () => {
        const client = createClient({ url: ':memory:' });
        clients.push(client);
        const realBatch = client.batch.bind(client);
        let batchCalls = 0;
        vi.spyOn(client, 'batch').mockImplementation(((
            stmts: Parameters<Client['batch']>[0],
            mode?: Parameters<Client['batch']>[1]
        ) => {
            batchCalls += 1;
            if (batchCalls === 1) {
                return Promise.reject(busyError());
            }
            return realBatch(stmts, mode);
        }) as Client['batch']);

        const store = new LibSQLOutboxStore({ client, busyRetry: { attempts: 5, delayMs: 1 } });
        stores.push(store);
        const entry = await store.append({ type: 'order.placed', payload: { id: 1 } });
        expect(entry.type).toBe('order.placed');
        expect(batchCalls).toBe(2);
    });

    test('LibSQLOutboxStore and LibSQLQueueMessageStore retry busy statements', async () => {
        const outboxClient = createClient({ url: ':memory:' });
        const queueClient = createClient({ url: ':memory:' });
        clients.push(outboxClient, queueClient);
        for (const client of [outboxClient, queueClient]) {
            const realExecute = client.execute.bind(client);
            let failuresLeft = 1;
            vi.spyOn(client, 'execute').mockImplementation(((
                stmt: Parameters<Client['execute']>[0],
                args?: Parameters<Client['execute']>[1]
            ) => {
                if (failuresLeft > 0) {
                    failuresLeft -= 1;
                    return Promise.reject(busyError());
                }
                return realExecute(stmt, args);
            }) as Client['execute']);
        }

        const outbox = new LibSQLOutboxStore({ client: outboxClient, busyRetry: { attempts: 5, delayMs: 1 } });
        const queue = new LibSQLQueueMessageStore({ client: queueClient, busyRetry: { attempts: 5, delayMs: 1 } });
        stores.push(outbox, queue);
        await expect(outbox.append({ type: 'a', payload: {} })).resolves.toMatchObject({ type: 'a' });
        await expect(
            queue.append({ destination: '/queue/test', messageId: 'm-1', body: 'hi', headers: {} })
        ).resolves.toMatchObject({ messageId: 'm-1' });
    });

    test('concurrent same-process writers over one libSQL file yield instead of deadlocking', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'ndigo-busy-'));
        directories.push(directory);
        const url = `file:${join(directory, 'shared.db')}`;
        const first = new LibSQLJobStore({ url });
        const second = new LibSQLJobStore({ url });
        stores.push(first, second);
        // Ensure the schema exists before opening the blocking writer.
        await first.size();

        // Connection A holds a write transaction; its commit runs from a
        // 150 ms timer. Connection B's enqueue must fail SQLITE_BUSY
        // immediately (no native busy timeout), yield the event loop via the
        // JS retry pause, let A's timer commit, and then succeed.
        const writer = createClient({ url, timeout: 0 });
        clients.push(writer);
        const tx = await writer.transaction('write');
        await tx.execute({
            sql: `INSERT INTO ndigo_jobs (id, type, payload, attempts, max_attempts, run_at, created_at) VALUES ('held', 'held', '{}', 0, 1, 0, 0)`,
            args: [],
        });
        let committed = false;
        const commitTimer = setTimeout(() => {
            void tx.commit().then(() => {
                committed = true;
            });
        }, 150);

        const record = await second.enqueue({ type: 'after.commit', payload: { ok: true } });
        clearTimeout(commitTimer);
        expect(committed).toBe(true);
        expect(record.type).toBe('after.commit');
        expect(await second.size()).toBe(2);
    });
});
