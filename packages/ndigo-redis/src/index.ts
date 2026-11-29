/**
 * Public API of `@ndigo/redis` — Redis-backed capability drivers.
 *
 * @example
 * ```ts
 * import { RedisConnection } from '@ndigo/redis';
 * import { RedisCacheManager } from '@ndigo/redis/cache';
 *
 * const connection = new RedisConnection({ url: 'redis://localhost:6379' });
 * const caches = new RedisCacheManager({ url: 'redis://localhost:6379', namespace: 'app' });
 *
 * console.log(connection.lastError);        // undefined — construction never connects
 * console.log(caches.hasCache('sessions')); // false — handles are acquired on demand
 *
 * caches.getCache('sessions');
 * console.log(caches.hasCache('sessions')); // true
 * ```
 */
export { RedisConnection } from './connection';
export type { RedisClient, RedisConnectionOptions } from './connection';
