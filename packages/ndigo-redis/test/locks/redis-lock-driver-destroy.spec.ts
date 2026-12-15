/**
 * RedisLockDriver.destroy: a failed lease release still seals the driver.
 *
 * Unit-level fake connection (the live lane in redis-lock-driver.spec.ts
 * requires a standalone Redis).
 */
import { describe, expect, test } from 'vitest';
import { RedisLockDriver } from '../../src/locks';
import type { RedisConnection } from '../../src';

/** A connection whose `run` forwards a scripted eval to the callback. */
function connectionStub(evalImpl: (script: string) => unknown): RedisConnection {
    return {
        run: async (fn: (client: { eval: (script: string) => Promise<unknown> }) => unknown) =>
            fn({ eval: async (script: string) => evalImpl(script) }),
    } as unknown as RedisConnection;
}

describe('RedisLockDriver.destroy', () => {
    test('seals the driver even when a lease release fails', async () => {
        let acquired = false;
        const connection = connectionStub(() => {
            if (!acquired) {
                acquired = true;
                return 1; // the acquire script's token
            }
            throw new Error('release failed');
        });
        const driver = new RedisLockDriver({ connection, namespace: 'unit' });

        const handle = await driver.acquire('k', { ttlMs: 1_000 });
        expect(handle).not.toBeNull();

        // Pre-fix the release rejection escaped destroy() and left the driver
        // open with an emptied lease ledger.
        await expect(driver.destroy()).resolves.toBeUndefined();
        await expect(driver.acquire('k2', { ttlMs: 1_000 })).rejects.toThrow(/closed/u);
    });
});
