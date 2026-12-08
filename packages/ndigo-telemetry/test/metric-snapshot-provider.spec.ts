/**
 * The metric snapshot provider stack — precedence, restore-on-unregister,
 * and the merged composite — and the aggregator-backed provider projection.
 */
import { describe, test, expect, afterEach } from 'vitest';
import { FeatureMetricAggregator, FeatureMetricAggregatorProvider } from '../src/metrics/feature-metric-aggregator';
import {
    getMetricSnapshotProvider,
    registerMetricSnapshotProvider,
    setFallbackMetricSnapshotProvider,
    unregisterMetricSnapshotProvider,
    type MetricSnapshot,
    type MetricSnapshotProvider,
} from '../src/metrics/metric-snapshot';

describe('metric snapshot provider stack', () => {
    const makeProvider = (name = 'test.metric', value = 1): MetricSnapshotProvider => ({
        snapshot: async (): Promise<readonly MetricSnapshot[]> => [
            {
                name,
                description: `${name} source`,
                unit: '',
                type: 'sum',
                points: [{ attributes: {}, value: { kind: 'scalar', value } }],
            },
        ],
    });

    const currentProvider = (): MetricSnapshotProvider => {
        const provider = getMetricSnapshotProvider();
        expect(provider).toBeDefined();
        if (provider === undefined) {
            throw new Error('Expected a merged metric snapshot provider');
        }
        return provider;
    };

    afterEach(() => {
        unregisterMetricSnapshotProvider();
        setFallbackMetricSnapshotProvider(undefined);
    });

    test('with no stack and no fallback the source is undefined', () => {
        expect(getMetricSnapshotProvider()).toBeUndefined();
    });

    test('newer registrations outrank older ones in the merged snapshot', async () => {
        registerMetricSnapshotProvider(makeProvider('first.metric'));
        registerMetricSnapshotProvider(makeProvider('second.metric'));

        const snapshots = await currentProvider().snapshot();

        expect(snapshots.map((snapshot) => snapshot.name)).toEqual(['second.metric', 'first.metric']);
    });

    test('re-registering the same instance moves it to the top without duplicating it', async () => {
        const first = makeProvider('first.metric');
        registerMetricSnapshotProvider(first);
        registerMetricSnapshotProvider(makeProvider('second.metric'));
        registerMetricSnapshotProvider(first);

        expect((await currentProvider().snapshot()).map((snapshot) => snapshot.name)).toEqual([
            'first.metric',
            'second.metric',
        ]);
    });

    test('unregistering one provider removes exactly that registration and restores the previous one', async () => {
        const first = makeProvider('first.metric');
        const second = makeProvider('second.metric');
        registerMetricSnapshotProvider(first);
        registerMetricSnapshotProvider(second);

        unregisterMetricSnapshotProvider(second);
        expect((await currentProvider().snapshot()).map((snapshot) => snapshot.name)).toEqual(['first.metric']);

        unregisterMetricSnapshotProvider(first);
        expect(getMetricSnapshotProvider()).toBeUndefined();
    });

    test('unregistering an unknown provider is a no-op', async () => {
        registerMetricSnapshotProvider(makeProvider('kept.metric'));

        unregisterMetricSnapshotProvider(makeProvider('unknown.metric'));

        expect((await currentProvider().snapshot()).map((snapshot) => snapshot.name)).toEqual(['kept.metric']);
    });

    test('the no-argument unregister clears every registration', () => {
        registerMetricSnapshotProvider(makeProvider('first.metric'));
        registerMetricSnapshotProvider(makeProvider('second.metric'));

        unregisterMetricSnapshotProvider();

        expect(getMetricSnapshotProvider()).toBeUndefined();
    });

    test('the fallback sits under the stack and merges into the plane', async () => {
        setFallbackMetricSnapshotProvider(makeProvider('fallback.metric', 2));
        registerMetricSnapshotProvider(makeProvider('reader.metric', 1));

        const snapshots = await currentProvider().snapshot();

        expect(snapshots).toHaveLength(2);
        expect(snapshots.map((snapshot) => snapshot.name)).toEqual(['reader.metric', 'fallback.metric']);
        expect(snapshots[1]?.points[0]?.value).toEqual({ kind: 'scalar', value: 2 });
    });

    test('the stack wins a name collision against the fallback', async () => {
        setFallbackMetricSnapshotProvider({
            snapshot: async () => [
                {
                    name: 'shared.metric',
                    description: 'Fallback view',
                    unit: '',
                    type: 'sum',
                    points: [{ attributes: {}, value: { kind: 'scalar', value: 2 } }],
                },
            ],
        });
        registerMetricSnapshotProvider(makeProvider('shared.metric', 1));

        const snapshots = await currentProvider().snapshot();

        expect(snapshots).toHaveLength(1);
        expect(snapshots[0]?.description).toBe('shared.metric source');
        expect(snapshots[0]?.points[0]?.value).toEqual({ kind: 'scalar', value: 1 });
    });

    test('the fallback alone is served as one merged source', async () => {
        const fallback = makeProvider('fallback.metric');
        setFallbackMetricSnapshotProvider(fallback);

        expect((await currentProvider().snapshot()).map((snapshot) => snapshot.name)).toEqual(['fallback.metric']);
    });

    test('the composite provider is stable across reads', () => {
        const first = makeProvider();
        registerMetricSnapshotProvider(first);

        expect(getMetricSnapshotProvider()).toBe(getMetricSnapshotProvider());

        registerMetricSnapshotProvider(makeProvider());
        expect(getMetricSnapshotProvider()).toBe(getMetricSnapshotProvider());
    });

    test('clearing the fallback with an empty stack restores undefined', () => {
        setFallbackMetricSnapshotProvider(makeProvider());
        setFallbackMetricSnapshotProvider(undefined);

        expect(getMetricSnapshotProvider()).toBeUndefined();
    });
});

describe('FeatureMetricAggregatorProvider', () => {
    test('projects counters, gauges and durations in one snapshot stream', async () => {
        const aggregator = new FeatureMetricAggregator();
        aggregator.incrementCounter('gate', 'opens', 2);
        aggregator.setGauge('gate', 'poolSize', 4);
        aggregator.recordDuration('gate', 'latencyMs', 150);
        aggregator.recordDuration('gate', 'latencyMs', 250);

        const snapshots = await new FeatureMetricAggregatorProvider(aggregator).snapshot();

        const byName = new Map(snapshots.map((snapshot) => [snapshot.name, snapshot] as const));
        expect(byName.get('gate.opens')).toMatchObject({
            type: 'sum',
            points: [{ attributes: {}, value: { kind: 'scalar', value: 2 } }],
        });
        expect(byName.get('gate.poolSize')).toMatchObject({
            type: 'gauge',
            points: [{ attributes: {}, value: { kind: 'scalar', value: 4 } }],
        });
        const latency = byName.get('gate.latencyMs');
        expect(latency?.type).toBe('histogram');
        expect(latency?.points[0]?.value).toMatchObject({
            kind: 'histogram',
            count: 2,
            sum: 400, // mean 200 × 2 samples
            min: 150,
            max: 250,
            buckets: [],
        });
    });

    test('a counter named like a gauge keeps the first entry (wire views key by name)', async () => {
        const aggregator = new FeatureMetricAggregator();
        aggregator.setGauge('gate', 'same', 1);
        aggregator.incrementCounter('gate', 'same', 9); // collision: gauge wins

        const snapshots = await new FeatureMetricAggregatorProvider(aggregator).snapshot();

        expect(snapshots).toHaveLength(1);
        expect(snapshots[0]?.type).toBe('gauge');
        expect(snapshots[0]?.points[0]?.value).toEqual({ kind: 'scalar', value: 1 });
    });

    test('empty aggregators project nothing', async () => {
        expect(await new FeatureMetricAggregatorProvider(new FeatureMetricAggregator()).snapshot()).toEqual([]);
    });
});
