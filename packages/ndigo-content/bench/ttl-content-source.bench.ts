// oxlint-disable no-await-in-loop -- getContent is awaited sequentially to measure per-call cost.
/**
 * `@ndigo/content` TTL cache throughput.
 *
 * The warm row is the steady-state read; the churn row writes distinct keys,
 * which exercises the expiry sweep that runs alongside a write.
 */
import { test } from 'vitest';
import { TTLContentSource } from '../src/ttl';
import { benchName, sink } from '../../../benchmarks/lib/verify';

const BATCH = 1_000;
const retain = sink;

test('TTLContentSource — warm hit', async ({ bench }) => {
    const source = new TTLContentSource(async (key) => key, 60_000);
    await source.getContent('greeting', 'en');
    await bench(benchName('warm hit', BATCH), async () => {
        for (let index = 0; index < BATCH; index++) retain(await source.getContent('greeting', 'en'));
    }).run();
});

test('TTLContentSource — churn (distinct keys)', async ({ bench }) => {
    const source = new TTLContentSource(async (key) => key, 60_000);
    let next = 0;
    await bench(benchName('miss + write', BATCH), async () => {
        // Fresh map per sample: the sweep cost must be measured within one
        // 1,000-write window, not against a map grown by earlier samples.
        source.invalidate();
        for (let index = 0; index < BATCH; index++) retain(await source.getContent(`key-${next++}`, 'en'));
    }).run();
});
