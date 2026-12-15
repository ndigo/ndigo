/**
 * The metric snapshot model — the SDK-free seam between the OpenTelemetry
 * meter provider and the management HTTP surface.
 *
 * `@ndigo/telemetry` stays isomorphic: it carries neither the SDK reader
 * (`@ndigo/telemetry-node` implements {@link MetricSnapshotProvider} over
 * `MetricReader.collect()`) nor the HTTP surface (`@ndigo/management` reads
 * the registry per request).
 */
import type { AttributeValue } from '@opentelemetry/api';
import { mergeMetricSnapshots } from './_metric-snapshot-merge';

/**
 * One aggregated histogram bucket: `count` occurrences in `[low, high)`.
 *
 * @example
 * ```ts
 * const value = {} as MetricHistogramBucket;
 * ```
 */
export interface MetricHistogramBucket {
    /** Bucket occurrence count. */
    readonly count: number;
    /** Inclusive lower bound. */
    readonly low: number;
    /** Exclusive upper bound. */
    readonly high: number;
}

/**
 * The aggregated value of one metric point.
 *
 * @example
 * ```ts
 * type _Alias = MetricPointValue;
 * ```
 */
export type MetricPointValue =
    | { readonly kind: 'scalar'; readonly value: number }
    | {
          readonly kind: 'histogram';
          readonly count: number;
          readonly sum: number | undefined;
          readonly min: number | undefined;
          readonly max: number | undefined;
          readonly buckets: readonly MetricHistogramBucket[];
      };

/**
 * One aggregated point: the attribute set plus the aggregated value.
 *
 * @example
 * ```ts
 * const point: MetricPoint = { attributes: {}, value: 42 };
 * ```
 */
export interface MetricPoint {
    /** The point's attribute set. */
    readonly attributes: Record<string, AttributeValue>;
    /** The aggregated value. */
    readonly value: MetricPointValue;
}

/**
 * The aggregated shape of one metric instrument at one collection. The
 * `type` mirrors the OTel aggregation kind (`sum` — counters and
 * up-down-counters; `gauge`; `histogram`).
 *
 * @example
 * ```ts
 * const snapshot: MetricSnapshot = { name: 'requests', type: 'sum', points: [] };
 * ```
 */
export interface MetricSnapshot {
    /** The metric name. */
    readonly name: string;
    /** The metric description. */
    readonly description: string;
    /** The metric unit. */
    readonly unit: string;
    /** The aggregation kind. */
    readonly type: 'sum' | 'gauge' | 'histogram';
    /** The aggregated points. */
    readonly points: readonly MetricPoint[];
}

/**
 * A source of metric snapshots. Implemented by the SDK-backed reader in
 * `@ndigo/telemetry-node`; read by the management `/metrics` controller.
 *
 * @example
 * ```ts
 * const provider: MetricSnapshotProvider = { getSnapshots: () => [] };
 * ```
 */
export interface MetricSnapshotProvider {
    /** Collects the current aggregated snapshot of every tracked instrument. */
    snapshot(): Promise<readonly MetricSnapshot[]>;
}

// Provider stack, mirroring OTel's global-provider pattern:
// `configureTelemetry` registers the SDK reader after `sdk.start()`, and the
// `/metrics` controller reads the merged plane per request — zero wiring
// between the two auto-configurations, the same story
// `FeatureMetricAggregator` had via context tokens.
//
// Registrations stack newest-first: a later registration outranks earlier
// ones. A *fallback* slot sits underneath the whole stack:
// `ManagementAutoConfiguration` installs its feature aggregator there, so
// `/metrics` serves feature counters and merges any telemetry reader on top
// instead of hiding one behind the other.

let stack: MetricSnapshotProvider[] = [];
let fallback: MetricSnapshotProvider | undefined;

const composite: MetricSnapshotProvider = {
    async snapshot(): Promise<readonly MetricSnapshot[]> {
        const sources: MetricSnapshotProvider[] = [];

        for (let index = stack.length - 1; index >= 0; index--) {
            sources.push(stack[index]);
        }

        if (fallback !== undefined) {
            sources.push(fallback);
        }

        if (sources.length === 0) {
            return [];
        }

        return mergeMetricSnapshots(await Promise.all(sources.map(async (source) => source.snapshot())));
    },
};

/**
 * Registers a metric snapshot source on top of the provider stack: the
 * newest registration outranks earlier ones. Registering the same provider
 * instance again moves it to the top instead of duplicating it.
 *
 * @param provider - The provider to register (e.g. a bound `PrometheusMetricReader`).
 *
 * @example
 * ```ts
 * registerMetricSnapshotProvider();
 * ```
 */
export function registerMetricSnapshotProvider(provider: MetricSnapshotProvider): void {
    const index = stack.indexOf(provider);

    if (index >= 0) {
        stack.splice(index, 1);
    }

    stack.push(provider);
}

/**
 * Removes a metric snapshot source from the stack. With a provider, exactly
 * that registration is removed (an unknown provider is ignored) and the
 * previous registration becomes the highest-precedence source again;
 * without one, every registration is cleared. The fallback slot is untouched
 * either way.
 *
 * @param provider - The provider to remove, or omitted to clear the stack.
 *
 * @example
 * ```ts
 * unregisterMetricSnapshotProvider();
 * ```
 */
export function unregisterMetricSnapshotProvider(provider?: MetricSnapshotProvider): void {
    if (provider === undefined) {
        stack = [];
        return;
    }

    const index = stack.indexOf(provider);

    if (index >= 0) {
        stack.splice(index, 1);
    }
}

/**
 * Sets or clears the fallback metric snapshot source: the
 * aggregator-backed provider `ManagementAutoConfiguration` installs as the
 * lowest-precedence source. `undefined` clears.
 *
 * @param provider - The fallback provider, or `undefined` to clear.
 *
 * @example
 * ```ts
 * setFallbackMetricSnapshotProvider();
 * ```
 */
export function setFallbackMetricSnapshotProvider(provider: MetricSnapshotProvider | undefined): void {
    fallback = provider;
}

/**
 * Returns the currently installed fallback metric snapshot source, so an
 * owner (e.g. a management auto-configuration) can clear it on teardown only
 * while it still owns it.
 *
 * @returns The fallback provider, or `undefined` when none is installed.
 *
 * @example
 * ```ts
 * import { getFallbackMetricSnapshotProvider } from '@ndigo/telemetry';
 *
 * console.log(getFallbackMetricSnapshotProvider()); // undefined when none is installed
 * ```
 */
export function getFallbackMetricSnapshotProvider(): MetricSnapshotProvider | undefined {
    return fallback;
}

/**
 * Returns the merged metric snapshot source: one stable provider over the
 * active registrations (newest first) and the fallback, or `undefined` when
 * neither exists (no telemetry configured and no auto-configuration — the
 * `/metrics` endpoint answers its "no metric source" document). The provider
 * collects every source per scrape, so registrations made later are picked
 * up without fetching it again.
 *
 * @returns The merged snapshot provider, or `undefined`.
 *
 * @example
 * ```ts
 * getMetricSnapshotProvider();
 * ```
 */
export function getMetricSnapshotProvider(): MetricSnapshotProvider | undefined {
    return stack.length === 0 && fallback === undefined ? undefined : composite;
}
