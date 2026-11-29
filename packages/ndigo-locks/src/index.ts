/**
 * Public API of `@ndigo/locks` — distributed locks with fencing tokens.
 *
 * @example
 * ```ts
 * import { InProcessLockDriver, likeLockDriver } from '@ndigo/locks';
 *
 * const driver = new InProcessLockDriver({ prefix: 'app' });
 * const handle = await driver.acquire('job:1', { ttlMs: 30_000 });
 * if (handle === null) throw new Error('job:1 is already held');
 *
 * console.log(likeLockDriver(driver)); // true — satisfies the LockDriver contract
 * console.log(await handle.isHeld()); // true
 * await handle.release();
 * ```
 */

export {
    likeLockDriver,
    likeLockDriverAware,
    AsLockDriverAware,
    type LockAcquireOptions,
    type LockDriver,
    type LockDriverAware,
    type LockHandle,
} from './lock-driver';
export { InProcessLockDriver, type InProcessLockDriverOptions } from './in-process-lock-driver';
export { WebLocksLockDriver, type WebLocksLockDriverOptions } from './web-locks-lock-driver';
export { LOCK_DRIVER } from './context-tokens';
