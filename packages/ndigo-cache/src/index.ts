/**
 * Public API of `@ndigo/cache` — cache stores, managers, and `@cached`.
 *
 * Provides cache stores, eviction policies, and the `@cached` decorator for
 * memoizing method results.
 *
 * @example
 * ```ts
 * import { MemoryCache } from '@ndigo/cache';
 *
 * const cache = new MemoryCache<number>({ defaultTtl: 60_000, maxSize: 100 });
 * cache.set('user:1', 42);
 *
 * console.log(cache.get('user:1')); // 42
 * console.log(cache.has('user:1')); // true
 * ```
 */
export * from './cache';
export * from './cache-name';
export * from './cache-manager';
export * from './cached';
export * from './keys';
export * from './memoize';
export * from './context-tokens';
