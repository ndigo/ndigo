/**
 * In-memory memoization over the cache contract.
 */
import { CacheMiss, MemoryCache } from './cache';
import { serializeCacheKey } from './keys';

/**
 * Options for {@link memoize}.
 *
 * @example
 * ```ts
 * const options: MemoizeOptions<[string]> = { maxSize: 128, key: (id) => `id:${id}` };
 * ```
 */
export interface MemoizeOptions<A extends unknown[] = unknown[]> {
    /**
     * Entry lifetime in milliseconds (passed as the store default TTL).
     * Omitted = entries live until evicted or cleared.
     */
    ttl?: number;
    /**
     * Maximum memoized entries before eviction (see
     * {@link cache.CacheInit#maxSize | CacheInit.maxSize}).
     */
    maxSize?: number;
    /**
     * Eviction policy when `maxSize` is set — `lru` (default) or `fifo`.
     */
    eviction?: 'lru' | 'fifo';
    /**
     * Custom key function over the arguments. Defaults to JSON-serialized
     * arguments (see {@link serializeCacheKey}). The parameter tuple is typed
     * to the memoized function's own parameters.
     */
    key?: (...args: A) => string;
}

/**
 * A memoized function plus invalidation and bypass controls.
 *
 * - `invalidate(...args)` removes the entry for that argument tuple (and
 *   discards any in-flight call so its late result cannot repopulate the
 *   cache).
 * - `clear()` removes every entry and discards in-flight calls.
 * - `force(...args)` bypasses the cached entry and recomputes, replacing the
 *   cached value on success. A failed force rejects and leaves any previous
 *   cached value in place.
 *
 * @example
 * ```ts
 * import { memoize } from '@ndigo/cache';
 *
 * const load = memoize(async (id: string) => id.toUpperCase(), { ttl: 60_000 });
 * await load('u:1');
 * await load.invalidate('u:1');
 * await load.clear();
 * const fresh = await load.force('u:1');
 * ```
 */
export interface MemoizedFunction<A extends unknown[] = unknown[], R = unknown> {
    /**
     * Calls the memoized function, serving a cached settled value or sharing
     * one in-flight promise for the same key.
     *
     * @param args - The memoized function's arguments.
     * @returns The settled value.
     */
    (...args: A): Promise<Awaited<R>>;
    /**
     * Evicts the cached entry for the given arguments and discards an
     * in-flight call for that key so its late result is not cached.
     *
     * @param args - The arguments that identify the entry.
     * @returns Whether a cached entry was removed.
     */
    invalidate(...args: A): Promise<boolean>;
    /**
     * Evicts every cached entry and discards all in-flight calls.
     *
     * @returns A promise that resolves once the cache is empty.
     */
    clear(): Promise<void>;
    /**
     * Bypasses the cached entry and recomputes for the given arguments,
     * storing the fresh result on success.
     *
     * @param args - The memoized function's arguments.
     * @returns The freshly computed value.
     */
    force(...args: A): Promise<Awaited<R>>;
}

/**
 * Memoizes a function: results are cached by (serialized) arguments — the
 * client-side half of the caching story, usable in browsers and Node with no
 * DI or entries (unlike the {@link cached} decorator, which resolves a
 * {@link "cache-manager".CacheManager | CacheManager} from the instance).
 *
 * Semantics:
 * - **Async single-flight**: concurrent calls for the same key share one
 *   in-flight promise; the settled **value** is cached.
 * - **Rejections are never cached**: a rejected promise clears the in-flight
 *   slot and the next call re-invokes the function.
 * - **Invalidation and bypass**: the returned wrapper carries
 *   `invalidate(...args)`, `clear()`, and `force(...args)` (see
 *   {@link MemoizedFunction}).
 * - Always returns a promise, including for synchronous functions. Cache
 *   reads and writes are awaited; backend failures reject the call.
 *
 * @param fn - The function to memoize (documented contract: no side effects
 *   the caller relies on — results must be a pure function of the arguments
 *   plus the TTL).
 * @param options - Cache behavior, with `key` typed to the function's
 *   arguments (see {@link MemoizeOptions}).
 * @returns The memoized function with `invalidate`, `clear`, and `force`.
 *
 * @example
 * ```ts
 * import { memoize } from '@ndigo/cache';
 *
 * const loadUser = memoize(async (id: string) => id.toUpperCase(), {
 *     ttl: 60_000,
 *     key: (id) => id.trim(),
 * });
 * const a = await loadUser('u:1'); // computes
 * const b = await loadUser('u:1'); // cached
 * const fresh = await loadUser.force('u:1'); // bypasses cache and refreshes
 * ```
 */
export function memoize<A extends unknown[], R>(
    fn: (...args: A) => R,
    options: MemoizeOptions<A> = {}
): MemoizedFunction<A, R> {
    const cache = new MemoryCache<Awaited<R>>({
        defaultTTL: options.ttl,
        maxSize: options.maxSize,
        eviction: options.eviction,
    });
    const inflight = new Map<string, { token: symbol; promise: Promise<Awaited<R>> }>();
    const keyOf: (...args: A) => string = options.key ?? ((...args: A) => serializeCacheKey(...args));

    const run = (key: string, args: A, force: boolean): Promise<Awaited<R>> => {
        const token = Symbol('memoize');
        const work = Promise.resolve().then(async (): Promise<Awaited<R>> => {
            try {
                if (!force) {
                    const hit = await cache.get(key);
                    if (hit !== CacheMiss.INSTANCE) return hit as Awaited<R>;
                }
                const result = await fn(...args);
                // A newer call/invalidation may have replaced this slot while
                // the work was in flight; only the current slot may cache.
                if (inflight.get(key)?.token === token) {
                    await cache.set(key, result, options.ttl);
                }
                return result;
            } finally {
                if (inflight.get(key)?.token === token) {
                    inflight.delete(key);
                }
            }
        });
        inflight.set(key, { token, promise: work });
        return work;
    };

    return Object.assign(
        async (...args: A): Promise<Awaited<R>> => {
            const key = keyOf(...args);
            const pending = inflight.get(key);
            if (pending !== undefined) return pending.promise;
            return run(key, args, false);
        },
        {
            invalidate: async (...args: A): Promise<boolean> => {
                const key = keyOf(...args);
                inflight.delete(key);
                return cache.delete(key);
            },
            clear: async (): Promise<void> => {
                inflight.clear();
                await cache.clear();
            },
            force: (...args: A): Promise<Awaited<R>> => {
                const key = keyOf(...args);
                return run(key, args, true);
            },
        }
    );
}
