/**
 * A {@link LockDriver} backed by the Web Locks API (`navigator.locks`),
 * available in browsers and Node 26+.
 *
 * Web Locks provides real mutual exclusion across every context of the same
 * origin/agent (tabs, workers, and Node's agent) while a request's callback is
 * pending — but the API has **no lease**: the lock is held until the callback
 * settles, and there is no TTL or token. This driver bridges the framework's
 * lease contract onto it:
 *
 * - **Non-blocking acquire** uses Web Locks' `ifAvailable`: the callback is
 *   invoked with `null` while another holder owns the lock, so `acquire()`
 *   returns `null` — the contract's waiting policies stay with the caller.
 * - **Lease** — a soft TTL releases the underlying lock when it lapses, so the
 *   next acquirer wins without a sweeper. The Web Locks API itself never
 *   expires a request; this timer is the emulation.
 * - **Fencing token** — monotonic per lock name (module scope, shared across
 *   driver instances in the same agent). While the callback is pending, Web
 *   Locks already excludes other holders; the token guards the local handle
 *   (`renew`/`release` after expiry fail) — it is not a distributed fence.
 * - **Lifetime** — `destroy()` releases only the locks this instance holds;
 *   other driver instances (and other tabs) are unaffected.
 *
 * Locks are per origin/agent; they do not survive the process.
 */
import { FrameworkError } from '@ndigo/core';
import type { LockDriver, LockHandle, LockAcquireOptions } from './lock-driver';

/**
 * Options for constructing {@link WebLocksLockDriver}.
 *
 * @example
 * ```ts
 * const options: WebLocksLockDriverOptions = { prefix: 'my-app' };
 * ```
 */
export interface WebLocksLockDriverOptions {
    /**
     * Key prefix separating independent lock namespaces sharing one origin
     * (default `'ndigo'`).
     */
    prefix?: string;
    /**
     * Injectable lock manager (defaults to `navigator.locks`). Tests supply a
     * fake; production leaves it out.
     */
    lockManager?: LockManager;
}

/** Module-scope token counters, shared by every driver in the agent. */
const TOKEN_COUNTERS = new Map<string, number>();

/**
 * Validates a lease duration.
 *
 * @param ttlMs - The lease duration in milliseconds.
 * @throws When the value is not a finite positive number.
 */
function requireTTL(ttlMs: number): void {
    if (Number.isFinite(ttlMs) && ttlMs > 0) {
        return;
    }
    throw new TypeError(`WebLocksLockDriver: ttlMs must be a finite positive number (got ${String(ttlMs)})`);
}

/**
 * The Web Locks {@link LockDriver}. See the module doc for how the lease and
 * fencing semantics map onto the API.
 *
 * @example
 * ```ts
 * import { WebLocksLockDriver } from '@ndigo/locks';
 *
 * const driver = new WebLocksLockDriver({ prefix: 'app' });
 * const handle = await driver.acquire('job:1', { ttlMs: 30_000 });
 * if (handle === null) throw new Error('job:1 is held by another tab');
 *
 * console.log(await handle.isHeld()); // true
 * console.log(await handle.release()); // true
 * ```
 */
export class WebLocksLockDriver implements LockDriver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "WebLocksLockDriver".
     */
    get [Symbol.toStringTag](): string {
        return 'WebLocksLockDriver';
    }

    /** Backend identifier for diagnostics. */
    readonly kind = 'web-locks';

    readonly #locks: LockManager;
    readonly #prefix: string;
    /** Held locks this instance owns: lock name → its release control. */
    readonly #held = new Map<string, () => void>();
    #destroyed = false;

    /**
     * @param options - Prefix and lock-manager overrides (see the interface).
     * @throws When the Web Locks API is unavailable and no manager is injected.
     */
    constructor(options: WebLocksLockDriverOptions = {}) {
        const manager = options.lockManager ?? (globalThis.navigator as Navigator | undefined)?.locks;
        if (manager === undefined || typeof manager.request !== 'function') {
            throw new FrameworkError(
                'WebLocksLockDriver: the Web Locks API is unavailable — use it in a browser or Node 26+, ' +
                    'or inject a lock manager for tests.'
            );
        }
        this.#locks = manager;
        this.#prefix = options.prefix ?? 'ndigo';
    }

    /**
     * Acquires the lock or returns `null` while another holder owns it.
     *
     * @param key - The lock key.
     * @param options - Lease options; `ttlMs` releases the lock when it lapses.
     * @returns The lock handle, or `null` when the key is held.
     */
    acquire(key: string, options: LockAcquireOptions): Promise<LockHandle | null> {
        return Promise.resolve().then(() => this.#acquireNow(key, options));
    }

    /**
     * Validates and performs the acquisition (the async body of `acquire`).
     *
     * @param key - The lock key.
     * @param options - Lease options.
     * @returns The handle, or `null` when the key is held.
     */
    #acquireNow(key: string, options: LockAcquireOptions): Promise<LockHandle | null> {
        requireTTL(options.ttlMs);
        if (key.length === 0) {
            throw new FrameworkError('WebLocksLockDriver: lock key must not be empty');
        }
        if (this.#destroyed) {
            throw new FrameworkError('WebLocksLockDriver: driver has been destroyed');
        }

        const lockName = `${this.#prefix}:${key}`;
        return new Promise<LockHandle | null>((resolve, reject) => {
            this.#locks
                .request(lockName, { ifAvailable: true }, async (lock) => {
                    if (lock === null) {
                        resolve(null);
                        return;
                    }
                    resolve(this.#hold(lockName, options.ttlMs));
                    // Keep the request (and so the Web Lock) pending until the
                    // lease is released, renewed past expiry, or the driver is
                    // destroyed.
                    await new Promise<void>((release) => {
                        this.#held.set(lockName, release);
                    });
                })
                .catch((error: unknown) => {
                    reject(error);
                });
        });
    }

    /**
     * Builds the handle for a held lock and arms its lease timer.
     *
     * @param lockName - The namespaced Web Locks name.
     * @param ttlMs - The lease duration.
     * @returns The fencing handle.
     */
    #hold(lockName: string, ttlMs: number): LockHandle {
        const token = (TOKEN_COUNTERS.get(lockName) ?? 0) + 1;
        TOKEN_COUNTERS.set(lockName, token);

        let expiresAt = Date.now() + ttlMs;
        let held = true;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const clearTimer = (): void => {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
        };
        const settle = (): void => {
            clearTimer();
            const release = this.#held.get(lockName);
            this.#held.delete(lockName);
            release?.();
        };
        const arm = (): void => {
            clearTimer();
            timer = setTimeout(
                () => {
                    // Soft expiry: release the Web Lock so the next acquirer wins.
                    held = false;
                    settle();
                },
                Math.max(0, expiresAt - Date.now())
            );
            // Node timers keep the event loop alive; a held lease is not a
            // reason to pin the process. Browsers return a number (no unref).
            (timer as { unref?: () => void }).unref?.();
        };
        arm();

        return {
            token,
            get expiresAt(): number {
                return expiresAt;
            },
            isHeld: (): Promise<boolean> => Promise.resolve(held && this.#held.has(lockName)),
            renew: (nextTTLMs: number): Promise<boolean> => {
                requireTTL(nextTTLMs);
                if (!held || !this.#held.has(lockName)) {
                    return Promise.resolve(false);
                }
                expiresAt = Date.now() + nextTTLMs;
                arm();
                return Promise.resolve(true);
            },
            release: (): Promise<boolean> => {
                if (!held || !this.#held.has(lockName)) {
                    return Promise.resolve(false);
                }
                held = false;
                settle();
                return Promise.resolve(true);
            },
        };
    }

    /**
     * Releases every lock this driver holds and seals it.
     *
     * @returns A promise that resolves once the locks are released.
     */
    destroy(): Promise<void> {
        return Promise.resolve().then(() => {
            this.#destroyed = true;
            for (const [lockName, release] of this.#held) {
                this.#held.delete(lockName);
                release();
            }
        });
    }
}
