/**
 * Counter rate-of-change sampling and threshold alerts.
 */
import { IllegalStateError, Deque } from '@ndigo/core';
import { FeatureMetricAggregator } from './feature-metric-aggregator';

/**
 * Represents a snapshot of a counter's rate per second for a specific feature.
 *
 * @example
 * ```ts
 * const value = {} as CounterRateSnapshot;
 * ```
 */
export interface CounterRateSnapshot {
    /** The counter's map key. */
    readonly counterKey: string;
    /** The feature the counter belongs to. */
    readonly feature: string;
    /** The observed rate per second. */
    readonly ratePerSecond: number;
}

/**
 * Represents an alert triggered when a counter's rate per second exceeds a defined threshold.
 *
 * @example
 * ```ts
 * const value = {} as CounterRateAlert;
 * ```
 */
export interface CounterRateAlert {
    /** The counter's map key. */
    readonly counterKey: string;
    /** The feature the counter belongs to. */
    readonly feature: string;
    /** The observed rate per second. */
    readonly ratePerSecond: number;
    /** The threshold that was exceeded. */
    readonly threshold: number;
}

/**
 * Options for configuring the `CounterRateResolver`.
 *
 * @example
 * ```ts
 * const value = {} as CounterRateResolverOptions;
 * ```
 */
export interface CounterRateResolverOptions {
    /** The aggregator whose counters are sampled. */
    readonly aggregator: FeatureMetricAggregator;
    /** Per-counter alert thresholds. */
    readonly thresholds?: ReadonlyMap<string, number>;
    /** Sampling window size in entries. */
    readonly windowSize?: number;
}

/**
 * Resolves and monitors the rate of change for various counters across different features.
 *
 * This class samples counter values over time and calculates their rates per second.
 * It can also trigger alerts if a counter's rate exceeds a predefined threshold.
 *
 * @example
 * ```ts
 * import { CounterRateResolver, FeatureMetricAggregator } from '@ndigo/telemetry';
 *
 * const aggregator = new FeatureMetricAggregator();
 * aggregator.incrementCounter('http', 'requests', 5);
 *
 * const resolver = new CounterRateResolver({ aggregator, windowSize: 5 });
 * resolver.setThreshold('requests', 1);
 *
 * console.log(resolver.resolve()[0]); // { counterKey: 'requests', feature: 'http', ratePerSecond: 0 }
 * console.log(resolver.resolveAlerts()); // [] — the counter has not grown since the first sample
 * ```
 */
export class CounterRateResolver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CounterRateResolver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CounterRateResolver]"
     */
    get [Symbol.toStringTag](): string {
        return 'CounterRateResolver';
    }

    #aggregator: FeatureMetricAggregator;
    #sampleHistory: Deque<{ timestamp: number; values: Map<string, number> }>;
    #thresholdByCounterKey: Map<string, number>;
    #windowSize: number;

    /**
     * Creates an instance of `CounterRateResolver`.
     * @param options - Configuration options for the resolver.
     */
    constructor(options: CounterRateResolverOptions) {
        this.#aggregator = options.aggregator;
        this.#sampleHistory = new Deque<{ timestamp: number; values: Map<string, number> }>();
        this.#thresholdByCounterKey = new Map(options.thresholds);
        this.#windowSize = options.windowSize ?? 1;
    }

    /**
     * Clears all previously set thresholds for counter rates.
     */
    clearThresholds(): void {
        this.#thresholdByCounterKey.clear();
    }

    /**
     * Removes a specific threshold for a given counter key.
     * @param counterKey - The key of the counter for which to remove the threshold.
     * @returns `true` if the threshold was removed, `false` otherwise.
     */
    removeThreshold(counterKey: string): boolean {
        return this.#thresholdByCounterKey.delete(counterKey);
    }

    /**
     * Resets the internal sample history, effectively clearing all past counter data.
     */
    reset(): void {
        this.#sampleHistory = new Deque<{ timestamp: number; values: Map<string, number> }>();
    }

    /**
     * Resolves the current counter rates per second for all tracked features and counters.
     *
     * This method takes a new sample of counter values, updates the internal history,
     * and calculates the rate of change based on the configured window size.
     *
     * @returns An array of `CounterRateSnapshot` objects, each representing the current rate
     *          for a specific counter and feature.
     */
    resolve(): readonly CounterRateSnapshot[] {
        const now = Date.now();
        const currentValues = new Map<string, number>();

        for (const feature of this.#aggregator.featureNames) {
            const counters = this.#aggregator.getCounterValues(feature);

            if (!counters) {
                continue;
            }

            for (const [counterKey, value] of counters.entries()) {
                currentValues.set(this.#toStorageKey(feature, counterKey), value);
            }
        }

        // Skip a sample whose counter values are unchanged since the previous
        // one: it adds no rate information but does shorten the window, so a
        // host polling resolve()/resolveAlerts() twice per scrape would report
        // spurious spikes.
        const lastSample =
            this.#sampleHistory.length > 0 ? this.#sampleHistory.get(this.#sampleHistory.length - 1) : undefined;
        if (lastSample === undefined || !sameValues(lastSample.values, currentValues)) {
            this.#sampleHistory.push({ timestamp: now, values: currentValues });

            if (this.#sampleHistory.length > this.#windowSize + 1) {
                this.#sampleHistory.shift();
            }
        }

        const snapshots: CounterRateSnapshot[] = [];

        if (this.#sampleHistory.length < 2) {
            for (const feature of this.#aggregator.featureNames) {
                const counters = this.#aggregator.getCounterValues(feature);

                if (!counters) {
                    continue;
                }

                for (const counterKey of counters.keys()) {
                    snapshots.push({
                        counterKey,
                        feature,
                        ratePerSecond: 0,
                    });
                }
            }

            return snapshots;
        }

        const oldestSample = this.#sampleHistory.peekFront() as { timestamp: number; values: Map<string, number> };
        const currentSample = this.#sampleHistory.peekBack() as { timestamp: number; values: Map<string, number> };
        const elapsedMilliseconds = currentSample.timestamp - oldestSample.timestamp;
        const elapsedSeconds = elapsedMilliseconds > 0 ? elapsedMilliseconds / 1000 : 0;

        for (const feature of this.#aggregator.featureNames) {
            const counters = this.#aggregator.getCounterValues(feature);

            if (!counters) {
                continue;
            }

            for (const counterKey of counters.keys()) {
                const storageKey = this.#toStorageKey(feature, counterKey);
                const currentValue = currentSample.values.get(storageKey) ?? 0;
                const oldestValue = oldestSample.values.get(storageKey) ?? currentValue;
                const ratePerSecond = elapsedSeconds > 0 ? (currentValue - oldestValue) / elapsedSeconds : 0;

                snapshots.push({
                    counterKey,
                    feature,
                    ratePerSecond,
                });
            }
        }

        return snapshots;
    }

    /**
     * Resolves and returns any counter rate alerts based on the provided snapshots and configured thresholds.
     * @param snapshots - Optional. An array of `CounterRateSnapshot` objects to evaluate. If not provided,
     *                    `resolve()` will be called to generate the latest snapshots.
     * @returns An array of `CounterRateAlert` objects for any counters whose rates exceed their thresholds.
     */
    resolveAlerts(snapshots: readonly CounterRateSnapshot[] = this.resolve()): readonly CounterRateAlert[] {
        return snapshots
            .map((snapshot) => {
                const threshold = this.#thresholdByCounterKey.get(snapshot.counterKey);

                if (threshold === undefined || snapshot.ratePerSecond <= threshold) {
                    return undefined;
                }

                return {
                    counterKey: snapshot.counterKey,
                    feature: snapshot.feature,
                    ratePerSecond: snapshot.ratePerSecond,
                    threshold,
                };
            })
            .filter((alert): alert is CounterRateAlert => Boolean(alert));
    }

    /**
     * Sets a threshold for a specific counter key. If the counter's rate per second
     * exceeds this threshold, an alert will be triggered by `resolveAlerts`.
     * @param counterKey - The key of the counter to set the threshold for.
     * @param threshold - The rate per second threshold. Must be a finite number.
     * @throws If the threshold is not a finite number.
     */
    setThreshold(counterKey: string, threshold: number): void {
        if (!Number.isFinite(threshold)) {
            throw new IllegalStateError('Counter rate threshold must be a finite number');
        }

        this.#thresholdByCounterKey.set(counterKey, threshold);
    }

    #toStorageKey(feature: string, counterKey: string): string {
        return `${feature}::${counterKey}`;
    }
}

/**
 * Whether two counter samples hold the same keys and values.
 *
 * @param left - The previous sample.
 * @param right - The current sample.
 * @returns `true` when nothing changed between them.
 */
function sameValues(left: Map<string, number>, right: Map<string, number>): boolean {
    if (left.size !== right.size) {
        return false;
    }
    for (const [key, value] of right) {
        if (left.get(key) !== value) {
            return false;
        }
    }
    return true;
}
