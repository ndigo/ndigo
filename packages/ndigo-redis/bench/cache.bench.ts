/**
 * Redis cache round-trip throughput and the key/codec cost.
 *
 * The live rows gate on `NDIGO_REDIS_TEST_URL` exactly like the package's
 * live test lane; the codec rows run everywhere (they exercise the pure JS
 * every cache op pays before a byte reaches the socket).
 *
 * Correctness is pinned before timing — `decode(encode(value))` must
 * round-trip, and a written value must read back identical.
 */
import { test } from 'vitest';
import { encode, decode } from '../src/cache/_codec';
import { RedisCacheManager } from '../src/cache';
import { assertEquivalent, benchName, sink } from '../../../benchmarks/lib/verify';

const OPS = 500;

const VALUES: readonly unknown[] = [
    'plain string',
    42,
    { name: 'Ada', roles: ['admin'], nested: { ok: true } },
    [1, 2, 3],
    { unicode: 'Λ ✅ 😀', empty: '' },
];

const PAYLOAD = { name: 'Ada', roles: ['admin'], nested: { ok: true } };

test('codec parity', () => {
    for (const value of VALUES) {
        assertEquivalent(`codec round-trip (${typeof value})`, decode(encode(value)), value);
    }
});

test('codec encode/decode round-trip', async ({ bench }) => {
    await bench(benchName('encode + decode object', OPS), () => {
        sink(decode(encode(PAYLOAD)));
    }).run();
});

const url = process.env.NDIGO_REDIS_TEST_URL;
const live = url === undefined ? test.skip : test;

live('cache set/get/delete round-trip', async ({ bench }) => {
    // The live lane only runs when the env URL is set (the skip gate above).
    const manager = new RedisCacheManager({
        url: url as string,
        namespace: `bench-${process.pid}`,
        defaults: { defaultTtl: 60_000 },
    });
    await manager.connect();
    const cache = manager.getCache<unknown>('bench');
    try {
        await cache.set('bench-key', PAYLOAD);
        assertEquivalent('cache round-trip', await cache.get('bench-key'), PAYLOAD);
        await bench(benchName('set + get + delete round-trip', OPS), async () => {
            await cache.set('bench-key', PAYLOAD);
            sink(await cache.get('bench-key'));
            await cache.delete('bench-key');
        }).run();
    } finally {
        await manager.destroy();
    }
});
