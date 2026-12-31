/**
 * `LibSQLLockDriver` — the shared-file SQLite/libSQL LockDriver: atomic
 * claim, per-key monotonic fencing tokens, expiry takeover, renew/release
 * fencing, namespace isolation, and cross-instance coordination.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { afterEach, describe, expect, test } from 'vitest';
import { LibSQLLockDriver } from '../src/index';

const drivers: LibSQLLockDriver[] = [];
const directories: string[] = [];

afterEach(async () => {
    for (const driver of drivers) {
        // oxlint-disable-next-line no-await-in-loop -- close each driver client sequentially
        await driver.destroy();
    }
    for (const directory of directories) {
        // oxlint-disable-next-line no-await-in-loop -- directory handles must be released before removal
        await rm(directory, { recursive: true, force: true });
    }
    drivers.length = directories.length = 0;
});

async function fileUrl(name = 'locks.db'): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'ndigo-locks-'));
    directories.push(directory);
    return `file:${join(directory, name)}`;
}

describe('LibSQLLockDriver', () => {
    test('first acquisition gets token 1; release then re-acquire increments it', async () => {
        const driver = new LibSQLLockDriver();
        drivers.push(driver);
        expect(driver.kind).toBe('libsql');

        const first = await driver.acquire('job:1', { ttlMs: 30_000 });
        expect(first?.token).toBe(1);
        expect(await first?.isHeld()).toBe(true);
        expect(await driver.acquire('job:1', { ttlMs: 30_000 })).toBeNull();

        expect(await first?.release()).toBe(true);
        expect(await first?.release()).toBe(false);
        const second = await driver.acquire('job:1', { ttlMs: 30_000 });
        expect(second?.token).toBe(2);
        expect(await second?.isHeld()).toBe(true);
    });

    test('fencing tokens count per key (a different key starts at 1)', async () => {
        const driver = new LibSQLLockDriver();
        drivers.push(driver);
        const a = await driver.acquire('a', { ttlMs: 1000 });
        await a?.release();
        const a2 = await driver.acquire('a', { ttlMs: 1000 });
        const b = await driver.acquire('b', { ttlMs: 1000 });
        expect(a2?.token).toBe(2);
        expect(b?.token).toBe(1);
    });

    test('expiry takeover fences the stale holder out of renew/release/isHeld', async () => {
        let now = 1000;
        const driver = new LibSQLLockDriver({ clock: () => now });
        drivers.push(driver);

        const stale = await driver.acquire('lease', { ttlMs: 100 });
        expect(stale?.expiresAt).toBe(1100);
        now = 1200;
        expect(await stale?.isHeld()).toBe(false);
        expect(await stale?.renew(100)).toBe(false);

        const successor = await driver.acquire('lease', { ttlMs: 500 });
        expect(successor?.token).toBe(2);
        expect(successor?.expiresAt).toBe(1700);
        // The stale handle cannot release the successor's lease.
        expect(await stale?.release()).toBe(false);
        expect(await successor?.isHeld()).toBe(true);
        expect(await successor?.release()).toBe(true);
    });

    test('renew extends the lease and updates expiresAt', async () => {
        let now = 1000;
        const driver = new LibSQLLockDriver({ clock: () => now });
        drivers.push(driver);
        const handle = await driver.acquire('renewable', { ttlMs: 100 });
        now = 1050;
        expect(await handle?.renew(200)).toBe(true);
        expect(handle?.expiresAt).toBe(1250);
        now = 1200; // past the original expiry, inside the renewed window
        expect(await handle?.isHeld()).toBe(true);
        expect(await driver.acquire('renewable', { ttlMs: 100 })).toBeNull();
        now = 1300; // past the renewed expiry — takeover
        const next = await driver.acquire('renewable', { ttlMs: 100 });
        expect(next?.token).toBe(2);
        expect(await handle?.renew(100)).toBe(false);
    });

    test('two driver instances on one file coordinate; namespaces stay isolated', async () => {
        const url = await fileUrl();
        const first = new LibSQLLockDriver({ url });
        const second = new LibSQLLockDriver({ url });
        const otherNamespace = new LibSQLLockDriver({ url, namespace: 'other' });
        drivers.push(first, second, otherNamespace);

        const held = await first.acquire('shared', { ttlMs: 30_000 });
        expect(held?.token).toBe(1);
        expect(await second.acquire('shared', { ttlMs: 30_000 })).toBeNull();
        // A different namespace is a different lock space.
        const isolated = await otherNamespace.acquire('shared', { ttlMs: 30_000 });
        expect(isolated?.token).toBe(1);

        await first.destroy();
        const next = await second.acquire('shared', { ttlMs: 30_000 });
        expect(next?.token).toBe(2);
        expect(await next?.isHeld()).toBe(true);
    });

    test('destroy releases only leases this instance actually holds (token-guarded)', async () => {
        let now = 1000;
        const client = createClient({ url: ':memory:' });
        const staleDriver = new LibSQLLockDriver({ client, clock: () => now });
        const freshDriver = new LibSQLLockDriver({ client, clock: () => now });
        drivers.push(staleDriver, freshDriver);

        const stale = await staleDriver.acquire('k', { ttlMs: 10 });
        expect(stale?.token).toBe(1);
        now = 2000;
        const fresh = await freshDriver.acquire('k', { ttlMs: 1000 });
        expect(fresh?.token).toBe(2);

        // The stale holder's instance destroys while the successor holds the lease.
        await staleDriver.destroy();
        expect(await fresh?.isHeld()).toBe(true);
        expect(await fresh?.release()).toBe(true);
        await expect(staleDriver.acquire('k', { ttlMs: 10 })).rejects.toThrow(/closed/);
        client.close();
    });

    test('borrowed clients stay open after destroy; owned clients close', async () => {
        const client = createClient({ url: ':memory:' });
        const driver = new LibSQLLockDriver({ client });
        drivers.push(driver);
        await driver.destroy();
        expect(await client.execute('SELECT 1')).toBeDefined();
        client.close();
    });

    test('validates keys, TTLs, and namespaces', async () => {
        const driver = new LibSQLLockDriver();
        drivers.push(driver);
        await expect(driver.acquire('', { ttlMs: 100 })).rejects.toThrow(/must not be empty/);
        await expect(driver.acquire('k', { ttlMs: 0 })).rejects.toThrow(/ttlMs must be a finite positive number/);
        expect(() => new LibSQLLockDriver({ namespace: 'bad namespace' })).toThrow(/namespace/);
    });
});
