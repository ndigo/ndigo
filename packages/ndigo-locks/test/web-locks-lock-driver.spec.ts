/**
 * Tests for the Web Locks driver. Node 24 exposes `navigator.locks`, so the
 * real lock manager is exercised (a fake manager covers the unavailable path).
 */
// @vitest-environment node
import { describe, expect, test, vi } from 'vitest';
import { WebLocksLockDriver } from '../src/web-locks-lock-driver';

/** Waits `ms` milliseconds. */
const tick = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('WebLocksLockDriver', () => {
    test('fails loud when the Web Locks API is unavailable', () => {
        vi.stubGlobal('navigator', undefined);
        try {
            expect(() => new WebLocksLockDriver()).toThrow(/unavailable/);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    test('is non-blocking: a held key returns null', async () => {
        const driver = new WebLocksLockDriver({ prefix: 'web-locks-held' });
        const handle = await driver.acquire('job:1', { ttlMs: 1_000 });
        expect(handle).not.toBeNull();

        const second = await driver.acquire('job:1', { ttlMs: 1_000 });
        expect(second).toBeNull();
        expect(await handle?.isHeld()).toBe(true);

        expect(await handle?.release()).toBe(true);
        expect(await handle?.isHeld()).toBe(false);

        const third = await driver.acquire('job:1', { ttlMs: 1_000 });
        expect(third).not.toBeNull();
        await third?.release();
        await driver.destroy();
    });

    test('expires the lease and releases the underlying Web Lock', async () => {
        const driver = new WebLocksLockDriver({ prefix: 'web-locks-expiry' });
        const handle = await driver.acquire('job:2', { ttlMs: 20 });
        expect(handle).not.toBeNull();

        await tick(40);

        expect(await handle?.isHeld()).toBe(false);
        expect(await handle?.renew(1_000)).toBe(false);
        expect(await handle?.release()).toBe(false);

        const next = await driver.acquire('job:2', { ttlMs: 1_000 });
        expect(next).not.toBeNull();
        await next?.release();
        await driver.destroy();
    });

    test('renew extends the lease past the original expiry', async () => {
        const driver = new WebLocksLockDriver({ prefix: 'web-locks-renew' });
        const handle = await driver.acquire('job:3', { ttlMs: 20 });
        expect(handle).not.toBeNull();

        await tick(10);
        expect(await handle?.renew(200)).toBe(true);
        await tick(40);

        expect(await handle?.isHeld()).toBe(true);
        expect(handle?.expiresAt).toBeGreaterThan(Date.now());

        await handle?.release();
        await driver.destroy();
    });

    test('destroy releases only this instance’s locks', async () => {
        const first = new WebLocksLockDriver({ prefix: 'web-locks-destroy' });
        const second = new WebLocksLockDriver({ prefix: 'web-locks-destroy' });
        const held = await first.acquire('job:4', { ttlMs: 1_000 });
        expect(held).not.toBeNull();

        await first.destroy();
        await expect(first.acquire('job:4', { ttlMs: 1_000 })).rejects.toThrow(/destroyed/);

        const reacquired = await second.acquire('job:4', { ttlMs: 1_000 });
        expect(reacquired).not.toBeNull();
        await reacquired?.release();
        await second.destroy();
    });

    test('validates the lease and the key', async () => {
        const driver = new WebLocksLockDriver({ prefix: 'web-locks-validate' });

        await expect(driver.acquire('job:5', { ttlMs: 0 })).rejects.toThrow(/ttlMs/);
        await expect(driver.acquire('', { ttlMs: 10 })).rejects.toThrow(/must not be empty/);

        await driver.destroy();
    });
});
