/**
 * The metric snapshot merge: precedence, point merging, metadata ownership,
 * and the documented kind conflict.
 */
import { describe, expect, test } from 'vitest';
import { mergeMetricSnapshots } from '../src/metrics/_metric-snapshot-merge';
import type { MetricSnapshot } from '../src/metrics/metric-snapshot';

const scalar = (value: number) => ({ kind: 'scalar', value }) as const;

const histogram = (count: number, sum: number) =>
    ({
        kind: 'histogram',
        count,
        sum,
        min: 0,
        max: 1,
        buckets: [],
    }) as const;

const snapshot = (overrides: Partial<MetricSnapshot> & Pick<MetricSnapshot, 'name' | 'type'>): MetricSnapshot => ({
    description: '',
    unit: '',
    points: [],
    ...overrides,
});

describe('mergeMetricSnapshots', () => {
    test('distinct names keep source order with their own metadata', () => {
        const merged = mergeMetricSnapshots([
            [snapshot({ name: 'reader.requests', type: 'sum', description: 'Reader', points: [] })],
            [snapshot({ name: 'feature.opens', type: 'gauge', unit: 'By', points: [] })],
        ]);

        expect(merged.map((item) => item.name)).toEqual(['reader.requests', 'feature.opens']);
        expect(merged[0]).toMatchObject({ description: 'Reader', unit: '', type: 'sum' });
        expect(merged[1]).toMatchObject({ description: '', unit: 'By', type: 'gauge' });
    });

    test('a repeated name merges distinct attribute series and keeps higher-precedence metadata', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'http.requests',
                    type: 'sum',
                    description: 'Reader view',
                    unit: 'By',
                    points: [{ attributes: { method: 'GET' }, value: scalar(3) }],
                }),
            ],
            [
                snapshot({
                    name: 'http.requests',
                    type: 'sum',
                    description: 'Feature view',
                    unit: '',
                    points: [
                        { attributes: { method: 'POST' }, value: scalar(7) },
                        { attributes: { method: 'GET' }, value: scalar(9) },
                    ],
                }),
            ],
        ]);

        expect(merged).toHaveLength(1);
        expect(merged[0]).toMatchObject({ description: 'Reader view', unit: 'By', type: 'sum' });
        expect(merged[0]?.points).toEqual([
            { attributes: { method: 'GET' }, value: scalar(3) },
            { attributes: { method: 'POST' }, value: scalar(7) },
        ]);
    });

    test('an exact duplicate series keeps the higher-precedence value regardless of key order', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'queue.depth',
                    type: 'gauge',
                    points: [{ attributes: { queue: 'jobs', shard: 'a' }, value: scalar(1) }],
                }),
            ],
            [
                snapshot({
                    name: 'queue.depth',
                    type: 'gauge',
                    points: [{ attributes: { shard: 'a', queue: 'jobs' }, value: scalar(2) }],
                }),
            ],
        ]);

        expect(merged[0]?.points).toEqual([{ attributes: { queue: 'jobs', shard: 'a' }, value: scalar(1) }]);
    });

    test('attribute values of different JSON types stay distinct series', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'typed.value',
                    type: 'gauge',
                    points: [{ attributes: { label: 1 }, value: scalar(1) }],
                }),
            ],
            [
                snapshot({
                    name: 'typed.value',
                    type: 'gauge',
                    points: [
                        { attributes: { label: '1' }, value: scalar(2) },
                        { attributes: { label: true }, value: scalar(3) },
                    ],
                }),
            ],
        ]);

        expect(merged[0]?.points).toHaveLength(3);
    });

    test('sum and gauge merge as scalars, with the higher-precedence type', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'mixed.kind',
                    type: 'gauge',
                    points: [{ attributes: { source: 'reader' }, value: scalar(5) }],
                }),
            ],
            [
                snapshot({
                    name: 'mixed.kind',
                    type: 'sum',
                    points: [{ attributes: { source: 'feature' }, value: scalar(8) }],
                }),
            ],
        ]);

        expect(merged[0]?.type).toBe('gauge');
        expect(merged[0]?.points).toHaveLength(2);
    });

    test('histograms merge by attribute series', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'http.duration',
                    type: 'histogram',
                    points: [{ attributes: { method: 'GET' }, value: histogram(2, 0.5) }],
                }),
            ],
            [
                snapshot({
                    name: 'http.duration',
                    type: 'histogram',
                    points: [
                        { attributes: { method: 'GET' }, value: histogram(99, 99) },
                        { attributes: { method: 'POST' }, value: histogram(1, 0.25) },
                    ],
                }),
            ],
        ]);

        expect(merged[0]?.points).toEqual([
            { attributes: { method: 'GET' }, value: histogram(2, 0.5) },
            { attributes: { method: 'POST' }, value: histogram(1, 0.25) },
        ]);
    });

    test('a scalar/histogram conflict keeps the higher-precedence kind and drops the incompatible points', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'conflict.metric',
                    type: 'histogram',
                    points: [{ attributes: {}, value: histogram(4, 1.5) }],
                }),
            ],
            [
                snapshot({
                    name: 'conflict.metric',
                    type: 'sum',
                    description: 'Lower source',
                    points: [{ attributes: {}, value: scalar(10) }],
                }),
            ],
        ]);

        expect(merged[0]?.type).toBe('histogram');
        expect(merged[0]?.description).toBe('');
        expect(merged[0]?.points).toEqual([{ attributes: {}, value: histogram(4, 1.5) }]);
    });

    test('a scalar winner keeps only scalar points from lower histogram sources', () => {
        const merged = mergeMetricSnapshots([
            [
                snapshot({
                    name: 'conflict.metric',
                    type: 'sum',
                    points: [{ attributes: {}, value: scalar(10) }],
                }),
            ],
            [
                snapshot({
                    name: 'conflict.metric',
                    type: 'histogram',
                    points: [{ attributes: {}, value: histogram(4, 1.5) }],
                }),
            ],
        ]);

        expect(merged[0]?.type).toBe('sum');
        expect(merged[0]?.points).toEqual([{ attributes: {}, value: scalar(10) }]);
    });

    test('empty sources and empty snapshots merge to nothing', () => {
        expect(mergeMetricSnapshots([])).toEqual([]);
        expect(mergeMetricSnapshots([[], []])).toEqual([]);
    });

    test('never mutates the source arrays, snapshots, or points', () => {
        const readerPoints = [{ attributes: { source: 'reader' }, value: scalar(1) }];
        const featurePoints = [{ attributes: { source: 'feature' }, value: scalar(2) }];
        const reader = [snapshot({ name: 'shared.metric', type: 'sum', points: readerPoints })];
        const feature = [snapshot({ name: 'shared.metric', type: 'sum', points: featurePoints })];
        const sources = [reader, feature] as const;

        mergeMetricSnapshots(sources);

        expect(reader).toHaveLength(1);
        expect(feature).toHaveLength(1);
        expect(reader[0]?.points).toBe(readerPoints);
        expect(feature[0]?.points).toBe(featurePoints);
        expect(readerPoints).toEqual([{ attributes: { source: 'reader' }, value: scalar(1) }]);
        expect(featurePoints).toEqual([{ attributes: { source: 'feature' }, value: scalar(2) }]);
    });
});
