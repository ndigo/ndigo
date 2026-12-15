/**
 * Per-feature metric aggregation and snapshot projection.
 */
import { compareBy, IllegalStateError, numberComparator, stringComparator, Deque } from '@ndigo/core';
import { Constructable } from '@ndigo/core';
import { Aware, AsAware, likeAwareAnd } from '@ndigo/factory';
import { like } from '@ndigo/util/types';
import { type MetricSnapshot, type MetricSnapshotProvider } from './metric-snapshot';

interface MutableFeatureMetrics {
    counters: Map<string, number>;
    durations: Map<string, Deque<number>>;
    gauges: Map<string, number>;
    /** Cached duration summary; `null` after a write until the next read. */
    durationsSummary: ReadonlyMap<string, DurationSummary> | null;
    updatedAt: number;
}

/**
 * Represents a statistical summary of recorded durations.
 *
 * @example
 * ```ts
 * const value = {} as DurationSummary;
 * ```
 */
export interface DurationSummary {
    /** Number of retained samples. */
    readonly count: number;
    /** Largest sample. */
    readonly max: number;
    /** Arithmetic mean. */
    readonly mean: number;
    /** Smallest sample. */
    readonly min: number;
    /** Median sample. */
    readonly p50: number;
}

/**
 * Represents a collection of metrics for a specific feature.
 *
 * @example
 * ```ts
 * const metrics: FeatureMetrics = { counters: new Map(), gauges: new Map(), durations: new Map(), updatedAt: new Date() };
 * ```
 */
export interface FeatureMetrics {
    /** Counter totals by name. */
    readonly counters: ReadonlyMap<string, number>;
    /** Duration summaries by name. */
    readonly durations: ReadonlyMap<string, DurationSummary>;
    /** The feature name. */
    readonly feature: string;
    /** Gauge values by name. */
    readonly gauges: ReadonlyMap<string, number>;
    /** Last update time. */
    readonly updatedAt: Date;
}

/**
 * Options for configuring the `FeatureMetricAggregator`.
 *
 * @example
 * ```ts
 * const options: FeatureMetricAggregatorOptions = { maxFeatures: 100 };
 * ```
 */
export interface FeatureMetricAggregatorOptions {
    /** Maximum retained duration samples per series. */
    readonly maxDurationSamples?: number;
    /** Maximum tracked features. */
    readonly maxFeatures?: number;
}

/**
 * Aggregates and manages various metrics (counters, gauges, durations) for different features.
 *
 * This class provides methods to increment counters, set gauge values, and record durations,
 * organizing them by feature. It also offers a way to retrieve summarized metrics for analysis.
 *
 * @example
 * ```ts
 * import { FeatureMetricAggregator } from '@ndigo/telemetry';
 *
 * const aggregator = new FeatureMetricAggregator();
 * aggregator.incrementCounter('http', 'requests', 2);
 * aggregator.setGauge('http', 'inFlight', 3);
 *
 * const metrics = aggregator.getFeatureMetrics('http');
 * console.log(metrics?.counters.get('requests')); // 2
 * console.log(metrics?.gauges.get('inFlight')); // 3
 * ```
 */
export class FeatureMetricAggregator {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "FeatureMetricAggregator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object FeatureMetricAggregator]"
     */
    get [Symbol.toStringTag](): string {
        return 'FeatureMetricAggregator';
    }

    #featureMetricsMap: Map<string, MutableFeatureMetrics>;
    #maxDurationSamples: number;
    #maxFeatures: number;
    /** Frozen feature-name view; invalidated whenever the feature map changes. */
    #featureNames: readonly string[] | null = null;

    /**
     * Creates an instance of `FeatureMetricAggregator`.
     * @param options - Configuration options for the aggregator.
     */
    constructor(options: FeatureMetricAggregatorOptions = {}) {
        this.#featureMetricsMap = new Map();
        this.#maxDurationSamples = options.maxDurationSamples ?? 1000;
        this.#maxFeatures = options.maxFeatures ?? 100;
    }

    /**
     * Returns a read-only array of all feature names currently being tracked by the aggregator.
     */
    get featureNames(): readonly string[] {
        return (this.#featureNames ??= Object.freeze([...this.#featureMetricsMap.keys()]));
    }

    /**
     * Clears all aggregated metrics for all features.
     */
    clear(): void {
        this.#featureMetricsMap.clear();
        this.#featureNames = null;
    }

    /**
     * Clears all aggregated metrics for a specific feature.
     * @param feature - The name of the feature to clear.
     * @returns `true` if the feature was found and cleared, `false` otherwise.
     */
    clearFeature(feature: string): boolean {
        const deleted = this.#featureMetricsMap.delete(feature);
        if (deleted) {
            this.#featureNames = null;
        }
        return deleted;
    }

    /**
     * Retrieves a read-only snapshot of all metrics for a given feature.
     * Durations are summarized into `DurationSummary` objects.
     * @param feature - The name of the feature to retrieve metrics for.
     * @returns A `FeatureMetrics` object if the feature exists, otherwise `undefined`.
     */
    getFeatureMetrics(feature: string): FeatureMetrics | undefined {
        const metrics = this.#featureMetricsMap.get(feature);

        if (!metrics) {
            return undefined;
        }

        return {
            counters: new Map(metrics.counters),
            durations:
                metrics.durationsSummary ?? (metrics.durationsSummary = this.#summarizeDurations(metrics.durations)),
            feature,
            gauges: new Map(metrics.gauges),
            updatedAt: new Date(metrics.updatedAt),
        };
    }

    /**
     * The live counter values for a feature, without cloning or summarizing.
     * Read-only by contract: consumers that only read counters (rate
     * resolution) must not pay the duration-summary cost.
     * @param feature - The name of the feature.
     * @returns The counter map, or `undefined` when the feature is unknown.
     */
    getCounterValues(feature: string): ReadonlyMap<string, number> | undefined {
        return this.#featureMetricsMap.get(feature)?.counters;
    }

    /**
     * Increments a counter for a specific feature. If the counter or feature does not exist, they will be created.
     * @param feature - The name of the feature.
     * @param name - The name of the counter.
     * @param value - The amount to increment the counter by. Defaults to 1. Must be a finite number.
     * @returns The new value of the counter.
     * @throws If the value is not a finite number or if the feature limit is reached.
     */
    incrementCounter(feature: string, name: string, value: number = 1): number {
        this.#assertMetricValue(value);

        const metrics = this.#resolveFeatureMetrics(feature);
        const currentValue = metrics.counters.get(name) ?? 0;
        const nextValue = currentValue + value;

        metrics.counters.set(name, nextValue);
        metrics.updatedAt = Date.now();

        return nextValue;
    }

    /**
     * Sets the value of a gauge for a specific feature. If the gauge or feature does not exist, they will be created.
     * @param feature - The name of the feature.
     * @param name - The name of the gauge.
     * @param value - The value to set the gauge to. Must be a finite number.
     * @throws If the value is not a finite number or if the feature limit is reached.
     */
    setGauge(feature: string, name: string, value: number): void {
        this.#assertMetricValue(value);

        const metrics = this.#resolveFeatureMetrics(feature);

        metrics.gauges.set(name, value);
        metrics.updatedAt = Date.now();
    }

    /**
     * Records a duration in milliseconds for a specific feature.
     * The aggregator maintains a history of samples up to `maxDurationSamples`.
     * @param feature - The name of the feature.
     * @param name - The name of the duration metric.
     * @param durationMs - The duration in milliseconds. Must be a non-negative finite number.
     * @throws If the duration is not a finite number, is negative, or if the feature limit is reached.
     */
    recordDuration(feature: string, name: string, durationMs: number): void {
        this.#assertMetricValue(durationMs);

        if (durationMs < 0) {
            throw new IllegalStateError('Duration must be non-negative');
        }

        const metrics = this.#resolveFeatureMetrics(feature);
        let samples = metrics.durations.get(name);

        if (!samples) {
            samples = new Deque<number>(this.#maxDurationSamples);
            metrics.durations.set(name, samples);
        }

        samples.push(durationMs);

        if (samples.length > this.#maxDurationSamples) {
            samples.shift();
        }

        metrics.durationsSummary = null;
        metrics.updatedAt = Date.now();
    }

    #assertMetricValue(value: number): void {
        if (!Number.isFinite(value)) {
            throw new IllegalStateError('Feature metric value must be a finite number');
        }
    }

    #resolveFeatureMetrics(feature: string): MutableFeatureMetrics {
        const existing = this.#featureMetricsMap.get(feature);

        if (existing) {
            return existing;
        }

        if (this.#featureMetricsMap.size >= this.#maxFeatures) {
            throw new IllegalStateError(`Feature metric limit reached (${this.#maxFeatures})`);
        }

        const created: MutableFeatureMetrics = {
            counters: new Map(),
            durations: new Map(),
            durationsSummary: new Map(),
            gauges: new Map(),
            updatedAt: Date.now(),
        };

        this.#featureMetricsMap.set(feature, created);
        this.#featureNames = null;

        return created;
    }

    #summarizeDurations(durationsMap: Map<string, Deque<number>>): ReadonlyMap<string, DurationSummary> {
        const result = new Map<string, DurationSummary>();

        for (const [name, samples] of durationsMap.entries()) {
            if (samples.length === 0) {
                continue;
            }

            const sorted = [...samples].sort(numberComparator.compare);
            const count = sorted.length;
            const min = sorted[0];
            const max = sorted[count - 1];
            const mean = sorted.reduce((sum, v) => sum + v, 0) / count;
            const p50Index = Math.floor(count / 2);
            const p50 = count % 2 === 0 ? (sorted[p50Index - 1] + sorted[p50Index]) / 2 : sorted[p50Index];

            result.set(name, { count, max, mean, min, p50 });
        }

        return result;
    }
}

/**
 * The aggregator as a {@link MetricSnapshotProvider}: projects the
 * tracked features into the snapshot model the `/metrics` endpoint serves.
 * Installed by `ManagementAutoConfiguration` as the *fallback* snapshot
 * source, so feature counters are merged into `/metrics` even when no
 * telemetry pipeline (pull reader) is configured.
 *
 * Projection rules:
 * - counters → `sum` snapshots, gauges → `gauge` snapshots, both named
 *   `{feature}.{metric}` with empty attributes;
 * - durations → `histogram` snapshots (count/sum/min/max, no buckets — the
 *   raw samples are summarized, not bucketed), so the Prometheus view
 *   projects the `_count` counter + `_sum` gauge pair;
 * - name collisions within this provider (same feature + metric name across
 *   two kinds) keep the first entry — the registry's merge is what combines
 *   names across providers; within one projection a duplicate series would
 *   otherwise repeat in the merged plane.
 *
 * @example
 * ```ts
 * import { FeatureMetricAggregator, FeatureMetricAggregatorProvider } from '@ndigo/telemetry';
 *
 * const aggregator = new FeatureMetricAggregator();
 * aggregator.incrementCounter('http', 'requests', 3);
 *
 * const provider = new FeatureMetricAggregatorProvider(aggregator);
 * const snapshots = await provider.snapshot();
 *
 * console.log(snapshots[0]?.name); // 'http.requests'
 * console.log(snapshots[0]?.type); // 'sum'
 * ```
 */
export class FeatureMetricAggregatorProvider implements MetricSnapshotProvider {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "FeatureMetricAggregatorProvider".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object FeatureMetricAggregatorProvider]"
     */
    get [Symbol.toStringTag](): string {
        return 'FeatureMetricAggregatorProvider';
    }

    readonly #aggregator: FeatureMetricAggregator;

    /**
     * Creates the provider over an aggregator.
     *
     * @param aggregator - The aggregator to project (bound by the caller).
     */
    constructor(aggregator: FeatureMetricAggregator) {
        this.#aggregator = aggregator;
    }

    /**
     * Projects every tracked feature into snapshot form.
     *
     * @returns The snapshots, feature-sorted.
     */
    async snapshot(): Promise<readonly MetricSnapshot[]> {
        const snapshots: MetricSnapshot[] = [];
        const names = new Set<string>();

        for (const feature of [...this.#aggregator.featureNames].sort()) {
            const metrics = this.#aggregator.getFeatureMetrics(feature);
            if (!metrics) continue;

            const push = (
                name: string,
                type: 'sum' | 'gauge' | 'histogram',
                value: MetricSnapshot['points'][number]['value']
            ): void => {
                if (names.has(name)) return; // first wins — see the module docs
                names.add(name);
                snapshots.push({
                    name,
                    description: '',
                    unit: '',
                    type,
                    points: [{ attributes: {}, value }],
                });
            };

            const gauges = [...metrics.gauges.entries()].sort(compareBy(([key]) => key, stringComparator.compare));
            for (const [name, value] of gauges) {
                push(`${feature}.${name}`, 'gauge', { kind: 'scalar', value });
            }
            const counters = [...metrics.counters.entries()].sort(compareBy(([key]) => key, stringComparator.compare));
            for (const [name, value] of counters) {
                push(`${feature}.${name}`, 'sum', { kind: 'scalar', value });
            }
            const durations = [...metrics.durations.entries()].sort(
                compareBy(([key]) => key, stringComparator.compare)
            );
            for (const [name, summary] of durations) {
                push(`${feature}.${name}`, 'histogram', {
                    kind: 'histogram',
                    count: summary.count,
                    sum: summary.mean * summary.count,
                    min: summary.min,
                    max: summary.max,
                    buckets: [],
                });
            }
        }

        return snapshots;
    }
}

/**
 * Marks an object that can receive a {@link FeatureMetricAggregator}.
 *
 * @example
 * ```ts
 * const value = {} as FeatureMetricAggregatorAware;
 * ```
 */
export interface FeatureMetricAggregatorAware extends Aware {
    /**
     * Sets the feature metric aggregator used by the receiver.
     *
     * @param featureMetricAggregator - The aggregator to attach.
     */
    setFeatureMetricAggregator(featureMetricAggregator: FeatureMetricAggregator): void;
}

/**
 * Mixes feature-metric-aggregator awareness into a base class.
 *
 * @param superclass - Base class to extend.
 * @returns A subclass that can receive a feature metric aggregator.
 */
export const AsFeatureMetricAggregatorAware = <T extends Constructable>(
    superclass: T
): Constructable<FeatureMetricAggregatorAware> & T =>
    class extends AsAware(superclass) implements FeatureMetricAggregatorAware {
        featureMetricAggregator: FeatureMetricAggregator | null = null;
        setFeatureMetricAggregator(featureMetricAggregator: FeatureMetricAggregator): void {
            Reflect.defineProperty(this, 'featureMetricAggregator', {
                value: featureMetricAggregator,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    };

/**
 * Tests whether a value looks like feature-metric-aggregator-aware state.
 *
 * @param value - The candidate value.
 * @returns Whether the value can receive a feature metric aggregator.
 */
export const likeFeatureMetricAggregatorAware = likeAwareAnd(like({ setFeatureMetricAggregator: Function })) as (
    value: unknown
) => value is FeatureMetricAggregatorAware;
