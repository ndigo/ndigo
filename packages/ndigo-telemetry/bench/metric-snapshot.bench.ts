/**
 * `@ndigo/telemetry` metric snapshot projection.
 *
 * Seeds the default caps (100 features, one duration series of 1,000 samples
 * each) and measures the `/metrics` read path (`snapshot()`, which currently
 * copies and sorts every series per call) against the write path
 * (`recordDuration` at the sample cap).
 */
import { test } from 'vitest';
import { FeatureMetricAggregator, FeatureMetricAggregatorProvider } from '../src/metrics/feature-metric-aggregator';
import { benchName, sink } from '../../../benchmarks/lib/verify';

const retain = sink;

const FEATURES = 100;
const SAMPLES = 1_000;
const SNAPSHOT_BATCH = 5;

function seeded(): { aggregator: FeatureMetricAggregator; provider: FeatureMetricAggregatorProvider } {
    const aggregator = new FeatureMetricAggregator();
    for (let feature = 0; feature < FEATURES; feature++) {
        const name = `feature-${feature}`;
        for (let sample = 0; sample < SAMPLES; sample++) {
            aggregator.recordDuration(name, 'op', (sample * 7) % 100);
        }
        aggregator.incrementCounter(name, 'calls', feature + 1);
        aggregator.setGauge(name, 'inflight', feature);
    }
    return { aggregator, provider: new FeatureMetricAggregatorProvider(aggregator) };
}

test('FeatureMetricAggregatorProvider.snapshot — 100 features × 1k samples', async ({ bench }) => {
    const { provider } = seeded();
    await bench(benchName('snapshot', SNAPSHOT_BATCH), async () => {
        for (let index = 0; index < SNAPSHOT_BATCH; index++) {
            // oxlint-disable-next-line no-await-in-loop -- sequential calls measure per-snapshot cost.
            retain((await provider.snapshot()).length);
        }
    }).run();
});

test('FeatureMetricAggregator.recordDuration — at the sample cap', async ({ bench }) => {
    const { aggregator } = seeded();
    await bench('recordDuration at cap', () => {
        aggregator.recordDuration('feature-0', 'op', 42);
    }).run();
});
