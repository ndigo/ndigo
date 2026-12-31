/**
 * The distributed-lock contract: a lease-bearing lock with a
 * fencing token, and the driver that acquires it.
 *
 * A lock is a **lease**: acquiring sets a TTL, and the holder must extend
 * (`renew`) or finish within it. The fencing token is the safety half: every
 * acquisition gets a fresh monotonic token, and only the handle holding the
 * current token can `renew` or `release` the lease. A stale holder (its
 * lease expired and another node acquired) can therefore never interfere
 * with the successor's lease — the exact double-run the feature exists to
 * prevent.
 */
import { like } from '@ndigo/util/types';
import { Constructable } from '@ndigo/core';
import { Aware, AsAware, likeAwareAnd, awareInjection } from '@ndigo/factory';
import { LOCK_DRIVER } from './context-tokens';

import type { AsyncDestroyable } from '@ndigo/factory';

/**
 * Options for acquiring a lock.
 *
 * @example
 * ```ts
 * const options: LockAcquireOptions = { ttlMs: 30_000 };
 * ```
 */
export interface LockAcquireOptions {
    /**
     * The lease duration in milliseconds. The holder must fit its work (or
     * heartbeat via {@link LockHandle.renew}) inside this window; an expired
     * lease is simply expired — the next acquirer wins.
     */
    ttlMs: number;
}

/**
 * A held (or previously held) lease. The token is checked by the backend on
 * every mutation, so a handle whose token lost the lease fails loudly rather
 * than corrupting the successor's lease.
 *
 * @example
 * ```ts
 * const handle = await driver.acquire('job:1', { ttlMs: 30_000 });
 * if (handle && await handle.isHeld()) {
 *     await handle.release();
 * }
 * ```
 */
export interface LockHandle {
    /**
     * Monotonic fence token for this acquisition — strictly increasing
     * across successive acquisitions of the same lock key and never reused.
     * The starting value is backend-defined: drivers that persist a per-key
     * counter (`RedisLockDriver`, `LibSQLLockDriver`) start at `1` and
     * increment on every acquisition; `InProcessLockDriver` issues from a
     * single process-global counter, so its values can be larger. In every
     * case `renew`/`release`/`isHeld` succeed only while this handle's token
     * is the current one.
     */
    readonly token: number;
    /**
     * The lease expiry (epoch milliseconds), captured at acquire/renew.
     */
    readonly expiresAt: number;
    /**
     * Whether this handle still holds the lease. `false` once the lease
     * expired or another acquisition took the key.
     */
    isHeld(): Promise<boolean>;
    /**
     * Extends the lease from now by `ttlMs`. Returns `false` when the token
     * is no longer the current one (lease expired and was re-acquired).
     *
     * @param ttlMs - The new lease duration in milliseconds.
     */
    renew(ttlMs: number): Promise<boolean>;
    /**
     * Atomically releases the lease if — and only if — this handle's token
     * is still the current one. Returns `false` when another holder took
     * over after our expiry (fencing guard), in which case nothing is
     * released.
     *
     * @example
     * ```ts
     * const released = await handle.release();
     * if (!released) console.warn('lease was already lost');
     * ```
     */
    release(): Promise<boolean>;
}

/**
 * The lock backend contract: lease-based, fencing-enabled,
 * crash-self-healing. Acquisition is **non-blocking** — waiting policies
 * belong to the caller (`@scheduled({ lock, lockWait })`), never to the
 * driver.
 *
 * @example
 * ```ts
 * const handle = await driver.acquire('job:1', { ttlMs: 30_000 });
 * if (handle) await handle.release();
 * ```
 */
export interface LockDriver extends AsyncDestroyable {
    /**
     * Backend identifier (`'in-process'`, `'redis'`, …), for diagnostics.
     */
    readonly kind: string;
    /**
     * Acquire `key` for `ttlMs`. Returns a fencing-token handle, or `null`
     * while another holder owns the lease. A lease that expired is simply
     * expired — the next acquirer wins, no sweeper involved.
     *
     * @param key - The lock key (namespaced by the driver).
     * @param options - Acquisition options.
     * @returns The fencing handle, or `null` when the key is held.
     *
     * @example
     * ```ts
     * const handle = await driver.acquire('job:1', { ttlMs: 30_000 });
     * if (handle) {
     *     await handle.release();
     * }
     * ```
     */
    acquire(key: string, options: LockAcquireOptions): Promise<LockHandle | null>;
    /**
     * Releases every lease this driver's handles acquired and seals it.
     * Never affects leases acquired through other driver instances.
     */
    destroy(): Promise<void>;
}

/**
 * Structural type guard for {@link LockDriver} — used where an entry or
 * option is declared as an unknown collaborator and must be verified.
 *
 * @param value - The value to test.
 * @returns Whether the value satisfies the driver contract shape.
 *
 * @example
 * ```ts
 * if (likeLockDriver(value)) {
 *     await value.acquire('job:1', { ttlMs: 30_000 });
 * }
 * ```
 */
export function likeLockDriver(value: unknown): value is LockDriver {
    return like({ kind: String, acquire: Function, destroy: Function })(value);
}

/**
 * Marks an object that can receive a {@link LockDriver}.
 *
 * @example
 * ```ts
 * const aware = new MyService(); // implements LockDriverAware
 * aware.setLockDriver(driver);
 * ```
 */
export interface LockDriverAware extends Aware {
    /**
     * Sets the lock driver used by the receiver.
     *
     * @param lockDriver - The lock driver to attach.
     */
    setLockDriver(lockDriver: LockDriver): void;
}

/**
 * Mixes lock-driver awareness into a base class.
 *
 * @param superclass - Base class to extend.
 * @returns A subclass that can receive a lock driver.
 *
 * @example
 * ```ts
 * class MyService extends AsLockDriverAware(Base) {}
 * const service = new MyService();
 * service.setLockDriver(driver);
 * ```
 */
export const AsLockDriverAware = <T extends Constructable>(superclass: T): Constructable<LockDriverAware> & T => {
    // The declared binding rides the mixin the contract documents;
    // the marker's typed token keeps the injection compile-checked here.
    @awareInjection({ token: LOCK_DRIVER, setter: 'setLockDriver' })
    class LockDriverAwareMixin extends AsAware(superclass) implements LockDriverAware {
        lockDriver: LockDriver | null = null;
        setLockDriver(lockDriver: LockDriver): void {
            Reflect.defineProperty(this, 'lockDriver', {
                value: lockDriver,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    }
    return LockDriverAwareMixin;
};

/**
 * Tests whether a value looks like lock-driver-aware state.
 *
 * @param value - The candidate value.
 * @returns Whether the value can receive a lock driver.
 *
 * @example
 * ```ts
 * if (likeLockDriverAware(value)) {
 *     value.setLockDriver(driver);
 * }
 * ```
 */
export const likeLockDriverAware = likeAwareAnd(like({ setLockDriver: Function })) as (
    value: unknown
) => value is LockDriverAware;
