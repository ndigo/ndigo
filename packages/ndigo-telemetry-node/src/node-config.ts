/**
 * NodeSDK configuration for `@ndigo/telemetry-node`: sampler
 * presets, per-signal exporter ergonomics, and a once-per-process guard.
 */
import { SeverityNumber } from '@opentelemetry/api-logs';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import {
    AlwaysOffSampler,
    AlwaysOnSampler,
    ConsoleSpanExporter,
    ParentBasedSampler,
    SimpleSpanProcessor,
    TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-base';
import type { ReadableSpan, Sampler, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import {
    ConsoleMetricExporter,
    MetricReader,
    PeriodicExportingMetricReader,
    type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import {
    BatchLogRecordProcessor,
    ConsoleLogRecordExporter,
    InMemoryLogRecordExporter,
    SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { Instrumentation } from '@opentelemetry/instrumentation';
import { LoggerFactory, registerMetricSnapshotProvider } from '@ndigo/telemetry';
import { SeverityFilterLogRecordProcessor } from './severity-filter-log-record-processor';
import { PrometheusMetricReader } from './metrics/prometheus-metric-reader';
import { getLogger } from '@ndigo/log';
import { FrameworkError } from '@ndigo/core';

const logger = getLogger('ndigo-telemetry-node:node-config');

/**
 * Trace sampling configuration. Presets resolve to parent-based
 * samplers so child spans inherit the root decision; a raw OTel `Sampler`
 * passes through untouched. Default: `'always'` (100% sampling — today's
 * effective behavior).
 *
 * @example
 * ```ts
 * const sampler: SamplerSpec = { ratio: 0.25 };
 * ```
 */
export type SamplerSpec = { ratio: number } | 'always' | 'off' | Sampler;

/**
 * Per-signal exporter configuration, reaching parity with
 * `@ndigo/telemetry-web`'s dev posture:
 * - `undefined`/`'console'`/`{ console: true }` — console exporter
 *   (the dev default; a missing url can no longer silently phone the
 *   default collector);
 * - `'none'` — the signal's export path is disabled;
 * - `'prometheus'` — **metric signal only**: registers the pull
 *   {@link PrometheusMetricReader} instead of the periodic push reader, and
 *   serves the meter state through `GET /metrics` in the Prometheus text
 *   exposition format (plus the JSON projection);
 * - `{ url, headers? }` — OTLP/HTTP, headers forwarded (e.g. bearer auth;
 *   never logged). A `headers`-only spec still selects OTLP (explicit
 *   intent), using the default endpoint.
 *
 * @example
 * ```ts
 * const exporter: ExporterSpec = { url: 'http://localhost:4318/v1/traces' };
 * ```
 */
export type ExporterSpec =
    | { url?: string; headers?: Record<string, string>; console?: true }
    | 'console'
    | 'none'
    | 'prometheus'
    | 'memory';

/**
 * Node telemetry configuration: the exporter chosen per signal (traces,
 * metrics, logs), an optional sampler and instrumentation list, and the minimum
 * severity applied to the log pipeline.
 *
 * @example
 * ```ts
 * const config: TelemetryConfig = {
 *     traceExporter: { url: 'http://localhost:4318/v1/traces' },
 *     sampler: { ratio: 0.1 },
 * };
 * ```
 */
export interface TelemetryConfig {
    /** Trace exporter spec; defaults to the console exporter. */
    traceExporter?: ExporterSpec;
    /** Metric exporter spec; `'prometheus'` selects the pull reader. */
    metricExporter?: ExporterSpec;
    /** Log exporter spec; defaults to the console exporter. */
    logExporter?: ExporterSpec;
    /** Trace sampler preset or raw OTel sampler; defaults to `'always'`. */
    sampler?: SamplerSpec;
    /** OTel instrumentations registered with the NodeSDK. */
    instrumentations?: Instrumentation[];
    /** Minimum severity routed to the OpenTelemetry log pipeline. */
    minimumSeverity?: SeverityNumber;
}

/**
 * The resolved export choice for one signal.
 *
 * @example
 * ```ts
 * const resolved: ResolvedExporter = { kind: 'otlp', url: 'http://localhost:4318/v1/traces' };
 * ```
 */
export type ResolvedExporter =
    | { kind: 'console' }
    | { kind: 'none' }
    | { kind: 'otlp'; url?: string; headers?: Record<string, string> }
    | { kind: 'prometheus' }
    | { kind: 'memory' };

/**
 * Resolves a per-signal exporter spec. Pure — no providers
 * are touched — so the shape table is unit-testable in one process.
 * OTLP urls fail loud here (`new URL`), naming the signal in the error.
 *
 * @param spec - The exporter spec to resolve.
 * @param signal - The signal being configured.
 * @returns The normalized export choice.
 * @throws When `'prometheus'` is used for a non-metric signal or an OTLP url is invalid.
 *
 * @example
 * ```ts
 * resolveExporter({ url: 'http://localhost:4318/v1/traces' }, 'trace');
 * // { kind: 'otlp', url: 'http://localhost:4318/v1/traces' }
 * ```
 */
export function resolveExporter(spec: ExporterSpec | undefined, signal: 'trace' | 'metric' | 'log'): ResolvedExporter {
    if (spec === undefined || spec === 'console' || (typeof spec === 'object' && spec.console === true)) {
        return { kind: 'console' };
    }
    if (spec === 'none') {
        return { kind: 'none' };
    }
    if (spec === 'memory') {
        return { kind: 'memory' };
    }
    if (spec === 'prometheus') {
        if (signal !== 'metric') {
            throw new FrameworkError(
                `TelemetryConfig: 'prometheus' is only valid for the metric exporter (requested for ${signal})`
            );
        }
        return { kind: 'prometheus' };
    }
    if (spec.url !== undefined) {
        try {
            new URL(spec.url);
        } catch {
            throw new FrameworkError(`TelemetryConfig: ${signal} exporter url is invalid: ${JSON.stringify(spec.url)}`);
        }
    }
    return { kind: 'otlp', url: spec.url, headers: spec.headers };
}

function logRecordProcessorFor(
    resolved: Exclude<ResolvedExporter, { kind: 'none' } | { kind: 'prometheus' }>,
    minimumSeverity: SeverityNumber | undefined
): BatchLogRecordProcessor | SimpleLogRecordProcessor | SeverityFilterLogRecordProcessor {
    const base =
        resolved.kind === 'console'
            ? new SimpleLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() })
            : resolved.kind === 'memory'
              ? new SimpleLogRecordProcessor({ exporter: testLogExporter })
              : new BatchLogRecordProcessor({
                    exporter: new OTLPLogExporter({ url: resolved.url, headers: resolved.headers }),
                });

    return minimumSeverity === undefined ? base : new SeverityFilterLogRecordProcessor(base, minimumSeverity);
}

function resolveSampler(spec: SamplerSpec | undefined): Sampler {
    if (spec === undefined || spec === 'always') {
        return new ParentBasedSampler({ root: new AlwaysOnSampler() });
    }
    if (spec === 'off') {
        return new ParentBasedSampler({ root: new AlwaysOffSampler() });
    }
    if (typeof spec === 'object' && 'ratio' in spec) {
        const { ratio } = spec as { ratio: number };
        if (typeof ratio !== 'number' || Number.isNaN(ratio) || ratio < 0 || ratio > 1) {
            throw new FrameworkError(
                `TelemetryConfig: sampler ratio must be a number in [0, 1], got ${JSON.stringify(ratio)}`
            );
        }
        return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) });
    }
    return spec;
}

/**
 * Span exporter that keeps finished spans in memory (the SDK no longer ships
 * one). Read them with {@link TelemetryTestExports}.
 *
 * @internal
 */
export class InMemorySpanExporter implements SpanExporter {
    readonly #spans: ReadableSpan[] = [];

    export(spans: ReadableSpan[], resultCallback: (result: ExportResult) => void): void {
        this.#spans.push(...spans);
        resultCallback({ code: ExportResultCode.SUCCESS });
    }

    getFinishedSpans(): ReadableSpan[] {
        return [...this.#spans];
    }

    reset(): void {
        this.#spans.length = 0;
    }

    async shutdown(): Promise<void> {
        // Nothing to release.
    }

    async forceFlush(): Promise<void> {
        // In-memory delivery is immediate.
    }
}

/**
 * Metric reader that collects the SDK's metrics on demand. Call `read()` for
 * the current `ResourceMetrics` (no periodic push, no exporter).
 *
 * @internal
 */
export class InMemoryMetricReader extends MetricReader {
    protected async onShutdown(): Promise<void> {
        // Nothing to release.
    }

    protected async onForceFlush(): Promise<void> {
        // Collection is on demand (`read`).
    }

    /**
     * Collects the current metrics.
     *
     * @returns The SDK's aggregated resource metrics.
     */
    async read(): Promise<ResourceMetrics> {
        const { resourceMetrics } = await this.collect();
        return resourceMetrics;
    }
}

/**
 * The in-memory captures of a `'memory'` exporter configuration, returned by
 * {@link configureTelemetryForTests} (or {@link getTelemetryTestExports}).
 *
 * @example
 * ```ts
 * const telemetry = await configureTelemetryForTests();
 * // ... drive the app ...
 * console.log(telemetry.spanExporter.getFinishedSpans().length);
 * ```
 */
export interface TelemetryTestExports {
    /** Finished spans, in export order. */
    readonly spanExporter: InMemorySpanExporter;
    /** On-demand metric collection. */
    readonly metricReader: InMemoryMetricReader;
    /** Exported log records. */
    readonly logExporter: InMemoryLogRecordExporter;
    /**
     * Flushes the batched signals (spans, logs) and shuts the SDK down.
     * Read metrics with `metricReader.read()` before flushing.
     */
    flush(): Promise<void>;
}

const testSpanExporter = new InMemorySpanExporter();
let testMetricReader = new InMemoryMetricReader();
const testLogExporter = new InMemoryLogRecordExporter();

/**
 * The in-memory captures, when the current configuration uses the `'memory'`
 * exporter. Global by necessity: the OTel providers it captures are
 * process-global too.
 *
 * @returns The captures, or `null` when no memory exporter is configured.
 *
 * @example
 * ```ts
 * const captures = getTelemetryTestExports();
 * if (captures) console.log(await captures.metricReader.read());
 * ```
 */
export function getTelemetryTestExports(): TelemetryTestExports | null {
    return configuredWithMemory
        ? {
              spanExporter: testSpanExporter,
              metricReader: testMetricReader,
              logExporter: testLogExporter,
              flush: async () => {
                  await activeSdk?.shutdown();
              },
          }
        : null;
}

let configured = false;
let configuredWithMemory = false;
/** The started SDK, for the reset seam. */
let activeSdk: NodeSDK | null = null;

/**
 * Configures the global OpenTelemetry providers for one process.
 *
 * OTel's API registers global providers once per process — later calls are
 * silently ignored — so this shim warns loudly instead: the first call wins
 * and repeated calls indicate a wiring bug (tests, hot reload, or a second
 * subsystem trying to reconfigure). Configuration validation (sampler
 * ratios, exporter urls) runs before the latch and fails loud on every
 * call.
 *
 * @param config - Exporter, sampler, instrumentation, and severity settings.
 * @returns Nothing; the providers are registered as a side effect.
 *
 * @example
 * ```ts
 * configureTelemetry({
 *     traceExporter: { url: 'http://localhost:4318/v1/traces' },
 *     sampler: { ratio: 0.1 },
 * });
 * ```
 */
export function configureTelemetry(config: TelemetryConfig) {
    // Resolve/validate before any side effects or the once-per-process latch.
    const sampler = resolveSampler(config.sampler);
    const trace = resolveExporter(config.traceExporter, 'trace');
    const metric = resolveExporter(config.metricExporter, 'metric');
    const log = resolveExporter(config.logExporter, 'log');

    if (configured) {
        logger.error(
            '[ndigo-telemetry-node] configureTelemetry called again — OpenTelemetry global providers are ' +
                'registered once per process and the first call wins; this call is being ignored.'
        );
        return;
    }
    configured = true;
    configuredWithMemory = trace.kind === 'memory' || metric.kind === 'memory' || log.kind === 'memory';

    // Traces: console/none pass explicit span processors (none = empty list,
    // so the SDK registers nothing); otlp goes through NodeSDK's own
    // batch-processor construction, preserving the previous batching.
    const traceSpanProcessors: SpanProcessor[] | undefined =
        trace.kind === 'console'
            ? [new SimpleSpanProcessor(new ConsoleSpanExporter())]
            : trace.kind === 'none'
              ? []
              : undefined;

    // Metrics: the reader list is always explicit (as before). The
    // `'prometheus'` spec swaps the periodic push reader for the
    // pull reader; the same process cannot push and pull (one reader slot —
    // combining them is a future `metricReaders` knob).
    let prometheusReader: PrometheusMetricReader | undefined;
    let metricReaders: MetricReader[] = [];
    if (metric.kind === 'prometheus') {
        prometheusReader = new PrometheusMetricReader();
        metricReaders = [prometheusReader];
    } else if (metric.kind === 'memory') {
        // A reader binds to one MeterProvider, so every configuration gets a fresh one.
        testMetricReader = new InMemoryMetricReader();
        metricReaders = [testMetricReader];
    } else if (metric.kind !== 'none') {
        metricReaders = [
            new PeriodicExportingMetricReader({
                exporter:
                    metric.kind === 'console'
                        ? new ConsoleMetricExporter()
                        : new OTLPMetricExporter({ url: metric.url, headers: metric.headers }),
            }),
        ];
    }

    // `'prometheus'` cannot reach here: `resolveExporter` throws for the log
    // signal above, before the once-per-process latch. The filter keeps the
    // union honest so an invalid spec can never build a log pipeline.
    const logRecordProcessors =
        log.kind === 'none' || log.kind === 'prometheus' ? [] : [logRecordProcessorFor(log, config.minimumSeverity)];

    const sdk = new NodeSDK({
        // Parent-based sampler presets preserve the SDK default
        // (parentbased always-on) unless configured otherwise.
        sampler,
        ...(trace.kind === 'otlp'
            ? { traceExporter: new OTLPTraceExporter({ url: trace.url, headers: trace.headers }) }
            : trace.kind === 'memory'
              ? // The SDK's normal exporter path (batch processor): flush before reading.
                { traceExporter: testSpanExporter }
              : { spanProcessors: traceSpanProcessors as SpanProcessor[] }),
        // OTel SDK 2.x: plural option — the singular `metricReader` is
        // deprecated in favor of `metricReaders` (Otel 2.x sweep, 2026-09-15).
        metricReaders,
        logRecordProcessors,
        instrumentations: config.instrumentations ?? [],
    });

    sdk.start();
    activeSdk = sdk;

    // The pull reader joins the process's metric snapshot stack — the newest
    // registration outranks earlier ones, and `@ndigo/management`'s
    // `/metrics` endpoint merges it with the feature-aggregator fallback per
    // request with zero wiring.
    if (prometheusReader !== undefined) {
        registerMetricSnapshotProvider(prometheusReader);
    }

    // OP-8: the log processor is inert until app loggers emit through the
    // OpenTelemetry API. Web parity: once an explicit `logExporter` is
    // configured, route `LoggerFactory` output through the OTel logger.
    // `'none'` deliberately means "no log pipeline" — app logs stay on the
    // console bridge rather than silently vanishing into a disabled provider.
    if (config.logExporter !== undefined && log.kind !== 'none') {
        LoggerFactory.setType('open-telemetry');
    }

    return sdk;
}

/**
 * Tears down the SDK started by this module and clears the once-per-process
 * latch so a suite can configure telemetry again.
 *
 * OTel providers are process-global: use this only in a suite that owns its
 * process (Vitest isolates by file by default), not in shared runtime code.
 * The SDK shutdown unregisters what it can; a provider another subsystem
 * already captured keeps working.
 *
 * @returns Resolves once the SDK has shut down and the configuration latch is cleared.
 *
 * @example
 * ```ts
 * await resetTelemetryForTests();
 * ```
 */
export async function resetTelemetryForTests(): Promise<void> {
    const sdk = activeSdk;
    activeSdk = null;
    configured = false;
    configuredWithMemory = false;
    testSpanExporter.reset();
    testLogExporter.reset();
    if (sdk !== null) {
        await sdk.shutdown();
    }
}

/**
 * Configures telemetry with in-memory captures for a test suite: spans,
 * metrics, and log records are kept in memory instead of exported.
 *
 * Resets any previous configuration first (see
 * {@link resetTelemetryForTests}). Any other `TelemetryConfig` field
 * (sampler, instrumentations) can be passed to override the memory defaults.
 *
 * @param config - Optional overrides for the memory defaults.
 * @returns The in-memory captures.
 *
 * @example
 * ```ts
 * const telemetry = await configureTelemetryForTests({ instrumentations: [new BootInstrumentation()] });
 * // ... drive the app ...
 * telemetry.spanExporter.getFinishedSpans();
 * await telemetry.metricReader.read();
 * await resetTelemetryForTests();
 * ```
 */
export async function configureTelemetryForTests(config: TelemetryConfig = {}): Promise<TelemetryTestExports> {
    await resetTelemetryForTests();
    configureTelemetry({
        traceExporter: 'memory',
        metricExporter: 'memory',
        logExporter: 'memory',
        ...config,
    });
    return {
        spanExporter: testSpanExporter,
        metricReader: testMetricReader,
        logExporter: testLogExporter,
        flush: async () => {
            await activeSdk?.shutdown();
        },
    };
}
