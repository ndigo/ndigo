/**
 * Migration lease ergonomics: skip the lease when nothing is pending, wait or
 * skip on contention, busy-resilient release, and lockStatus/releaseStaleLock.
 */
import '@tsmetadata/polyfill';
import { describe, expect, test, vi } from 'vitest';
import type { Client } from '@libsql/client';
import { DrizzleDataSource } from '../src/drizzle-data-source';
import { DrizzleMigrator, type Migration } from '../src/drizzle-migrator';

const LOCK_TABLE = '_ndigo_migration_locks';

function fresh(): { ds: DrizzleDataSource; migrator: DrizzleMigrator } {
    const ds = new DrizzleDataSource({ url: ':memory:' });
    return { ds, migrator: new DrizzleMigrator(ds) };
}

const migration = (version: number, up: Migration['up'] = () => undefined): Migration => ({
    version,
    description: `m${version}`,
    up,
});

async function holdLock(ds: DrizzleDataSource, holder = 'other-runner', expiresAt = '9999-01-01T00:00:00.000Z') {
    await ds.client.execute(
        `CREATE TABLE IF NOT EXISTS "${LOCK_TABLE}" (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          holder TEXT NOT NULL,
          expires_at TEXT NOT NULL
        )`
    );
    await ds.client.execute(
        `INSERT INTO "${LOCK_TABLE}" (id, holder, expires_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at`,
        [holder, expiresAt]
    );
}

describe('migration lease ergonomics', () => {
    test('an up-to-date database skips the lease entirely (a live holder does not block it)', async () => {
        const { ds, migrator } = fresh();
        const m1 = migration(1);
        await migrator.migrate([m1]);

        await holdLock(ds, 'live-holder');
        await expect(migrator.migrate([m1])).resolves.toBeUndefined();
        // The live holder's lease row was not read and replaced by a no-op run.
        const status = await migrator.lockStatus();
        expect(status?.holder).toBe('live-holder');

        // A genuinely pending migration still contends for the lease.
        await expect(migrator.migrate([m1, migration(2)])).rejects.toThrow(/another migration run holds the lease/);
    });

    test('lockWaitMs waits out a sibling lease and then applies the pending migration', async () => {
        const { ds, migrator } = fresh();
        await holdLock(ds, 'sibling');
        const releaseTimer = setTimeout(() => {
            void ds.client.execute(`DELETE FROM "${LOCK_TABLE}" WHERE id = 1`);
        }, 120);

        const m1 = migration(1);
        await migrator.migrate([m1], { lockWaitMs: 2000 });
        clearTimeout(releaseTimer);

        expect((await migrator.status([m1]))[0]?.state).toBe('applied');
        expect(await migrator.lockStatus()).toBeNull();
    });

    test('lockWaitMs expires with the holder details when the sibling does not release', async () => {
        const { ds, migrator } = fresh();
        await holdLock(ds, 'stuck-holder');
        const started = Date.now();
        await expect(migrator.migrate([migration(1)], { lockWaitMs: 80 })).rejects.toThrow(
            /another migration run holds the lease.*stuck-holder/
        );
        expect(Date.now() - started).toBeGreaterThanOrEqual(60);
    });

    test('skipIfLocked resolves without applying while the lease is held', async () => {
        const { ds, migrator } = fresh();
        await holdLock(ds, 'sibling');
        const m1 = migration(1);
        await expect(migrator.migrate([m1], { skipIfLocked: true })).resolves.toBeUndefined();
        expect((await migrator.status([m1]))[0]?.state).toBe('pending');
        expect((await migrator.lockStatus())?.holder).toBe('sibling');
    });

    test('lockWaitMs validates as a non-negative integer before any SQL', async () => {
        const { migrator } = fresh();
        for (const lockWaitMs of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            // oxlint-disable-next-line no-await-in-loop -- each invalid value must reject in turn
            await expect(migrator.migrate([migration(1)], { lockWaitMs })).rejects.toThrow(
                /lockWaitMs must be a non-negative integer/
            );
        }
    });

    test('lockStatus reports holder/expiry and releaseStaleLock clears only expired rows', async () => {
        const { ds, migrator } = fresh();
        // No lease table yet.
        expect(await migrator.lockStatus()).toBeNull();
        expect(await migrator.releaseStaleLock()).toBe(false);

        await holdLock(ds, 'live-holder', '9999-01-01T00:00:00.000Z');
        expect(await migrator.lockStatus()).toEqual({
            holder: 'live-holder',
            expiresAt: '9999-01-01T00:00:00.000Z',
            expired: false,
        });
        expect(await migrator.releaseStaleLock()).toBe(false);
        expect((await migrator.lockStatus())?.holder).toBe('live-holder');

        await holdLock(ds, 'crashed-holder', '2020-01-01T00:00:00.000Z');
        expect(await migrator.lockStatus()).toEqual({
            holder: 'crashed-holder',
            expiresAt: '2020-01-01T00:00:00.000Z',
            expired: true,
        });
        expect(await migrator.releaseStaleLock()).toBe(true);
        expect(await migrator.lockStatus()).toBeNull();
        expect(await migrator.releaseStaleLock()).toBe(false);
    });

    test('a transient SQLITE_BUSY on release is retried so the lease does not linger', async () => {
        const { ds, migrator } = fresh();
        const realExecute = ds.client.execute.bind(ds.client);
        let failedRelease = 0;
        vi.spyOn(ds.client, 'execute').mockImplementation(((
            stmt: Parameters<Client['execute']>[0],
            args?: Parameters<Client['execute']>[1]
        ) => {
            const sql = typeof stmt === 'string' ? stmt : String((stmt as { sql?: unknown }).sql ?? '');
            if (
                sql.startsWith(`DELETE FROM "${LOCK_TABLE}"`) &&
                sql.includes('AND holder = ?') &&
                failedRelease === 0
            ) {
                failedRelease += 1;
                return Promise.reject(
                    Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' })
                );
            }
            return realExecute(stmt, args);
        }) as Client['execute']);

        await migrator.migrate([migration(1)]);
        expect(failedRelease).toBe(1);
        expect(await migrator.lockStatus()).toBeNull();
    });

    test('a release failure never masks the original migration failure', async () => {
        const { ds, migrator } = fresh();
        const realExecute = ds.client.execute.bind(ds.client);
        vi.spyOn(ds.client, 'execute').mockImplementation(((
            stmt: Parameters<Client['execute']>[0],
            args?: Parameters<Client['execute']>[1]
        ) => {
            const sql = typeof stmt === 'string' ? stmt : String((stmt as { sql?: unknown }).sql ?? '');
            if (sql.startsWith(`DELETE FROM "${LOCK_TABLE}"`) && sql.includes('AND holder = ?')) {
                return Promise.reject(new Error('release broke'));
            }
            return realExecute(stmt, args);
        }) as Client['execute']);

        await expect(
            migrator.migrate([
                migration(1, () => {
                    throw new Error('migration kaboom');
                }),
            ])
        ).rejects.toThrow('migration kaboom');
    });
});
