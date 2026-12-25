/**
 * Browser telemetry bootstrap: global OTel providers, console/OTLP gating,
 * once-per-process idempotency, and flush-on-unload.
 */
import { metrics, trace, DiagConsoleLogger, DiagLogLevel, diag, propagation } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import {
    BasicTracerProvider,
    SimpleSpanProcessor,
    BatchSpanProcessor,
    ConsoleSpanExporter,
    InMemorySpanExporter,
    type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
    MeterProvider,
    PeriodicExportingMetricReader,
    ConsoleMetricExporter,
    MetricReader,
    type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import {
    LoggerProvider,
    SimpleLogRecordProcessor,
    ConsoleLogRecordExporter,
    InMemoryLogRecordExporter,
    type LogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { getLogger } from '@ndigo/log';
import { LoggerFactory } from '@ndigo/telemetry';

const logger = getLogger('ndigo-telemetry-web:browser-config');

/**
 * Browser telemetry configuration: the service name reported on every signal,
 * an optional OTLP/HTTP `traceUrl`, and `useConsoleExporters` to silence the
 * console exporters in production.
 *
 * @example
 * ```ts
 * const telemetry = configureBrowserTelemetry({ serviceName: 'conduit-web' });
 * ```
 */
export interface BrowserTelemetryConfig {
    /** The service name reported as `service.name` on every signal. */
    serviceName: string;
    /**
     * OTLP/HTTP trace endpoint (e.g. a local OpenTelemetry Collector:
     * `http://localhost:4318/v1/traces`). When set, spans are exported
     * there; otherwise the console exporter is used (dev posture).
     * A configured `traceUrl` always enables trace export, even when
     * `useConsoleExporters` is `false`.
     */
    traceUrl?: string;
    /**
     * When `false`, disables the console exporters. This is NOT a global
     * "export off" switch: a configured `traceUrl` still exports spans over
     * OTLP/HTTP regardless of this flag (console and OTLP are independent).
     * No OTLP targets exist for metrics or logs, so those signals are gated
     * solely by this flag and remain console-only — and, with `false`, the
     * log pipeline is disabled entirely, so application logs are **not**
     * routed through OpenTelemetry (they stay on the console bridge).
     */
    useConsoleExporters?: boolean;
    /**
     * Minimum severity routed to the OpenTelemetry log pipeline; forwarded to
     * the logger factory's threshold. Defaults to the factory's own threshold.
     */
    minimumSeverity?: SeverityNumber;
    /** Enables OTel diagnostic logging at debug level (noisy; development only). */
    enableDiagnostics?: boolean;
}

/**
 * Handle returned by {@link configureBrowserTelemetry} — explicit lifecycle
 * for hosts that own the page (SPAs, tests).
 *
 * @example
 * ```ts
 * const telemetry = configureBrowserTelemetry({ serviceName: 'conduit-web' });
 * await telemetry.forceFlush();
 * await telemetry.shutdown();
 * ```
 */
export interface BrowserTelemetryHandle {
    /** Flush pending spans/metrics/logs without shutting the providers down. */
    forceFlush(): Promise<void>;
    /** Remove the unload listeners and shut the providers down. */
    shutdown(): Promise<void>;
}

/**
 * The tracer provider registered by the last successful
 * {@link configureBrowserTelemetry} call. The idempotency latch keys off the
 * *live* global provider: a genuine second configure (global provider still
 * ours) is ignored, while a reconfigure after an explicit `trace.disable()`
 * (tests, host teardown) proceeds. OTel itself ignores later global
 * registrations, so without this the second call would half-configure.
 */
let activeTracerProvider: BasicTracerProvider | undefined;
let activeHandle: BrowserTelemetryHandle | undefined;
/** Detaches the `pagehide`/`visibilitychange` force-flush listeners. */
let detachUnloadListeners: (() => void) | undefined;

/**
 * Metric reader that collects the SDK's metrics on demand — the test seam's
 * pull side (no periodic push, no exporter). Call {@link InMemoryMetricReader.read}
 * for the current `ResourceMetrics`.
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
 * The in-memory captures of the browser test seam, returned by
 * {@link configureBrowserTelemetryForTests}.
 *
 * @example
 * ```ts
 * const telemetry = await configureBrowserTelemetryForTests();
 * // ... drive the app ...
 * console.log(telemetry.spanExporter.getFinishedSpans().length);
 * ```
 */
export interface BrowserTelemetryTestExports {
    /** Finished spans, in export order. */
    readonly spanExporter: InMemorySpanExporter;
    /** On-demand metric collection. */
    readonly metricReader: InMemoryMetricReader;
    /** Exported log records. */
    readonly logExporter: InMemoryLogRecordExporter;
    /**
     * Flushes pending signals without tearing anything down, so assertions
     * can read again afterwards. Teardown is the handle's own `shutdown()`
     * (or the next `configureBrowserTelemetryForTests` call).
     */
    flush(): Promise<void>;
}

/**
 * Retires the live configuration: detaches the unload listeners, clears the
 * idempotency latch, and shuts the previous providers down (best-effort in
 * the sync path, awaited on the test path where a race would strand globals
 * on dead providers).
 *
 * @returns Resolved once a previous configuration's shutdown completed.
 */
async function disposeActiveConfiguration(): Promise<void> {
    detachUnloadListeners?.();
    detachUnloadListeners = undefined;
    const previous = activeHandle;
    activeHandle = undefined;
    activeTracerProvider = undefined;
    if (previous !== undefined) {
        // Best-effort: a host may call configure again while the old providers
        // wind down.
        await previous.shutdown().catch(() => undefined);
    }
}

/**
 * Registers the global OTel providers from resolved processors/readers.
 *
 * The shared core of {@link configureBrowserTelemetry} and
 * {@link configureBrowserTelemetryForTests}: callers decide the exporters,
 * the core owns the provider wiring, the log-factory gate, and the
 * lifecycle handle.
 *
 * @param config - Service identity, log gate, severity, diagnostics.
 * @param spanProcessors - The span processors to install (console, OTLP, or in-memory).
 * @param metricReaders - The metric readers to install.
 * @param logProcessors - The log record processors to install.
 * @returns The telemetry lifecycle handle.
 */
function applyBrowserProviders(
    config: BrowserTelemetryConfig,
    spanProcessors: readonly SpanProcessor[],
    metricReaders: readonly MetricReader[],
    logProcessors: readonly LogRecordProcessor[]
): BrowserTelemetryHandle {
    if (config.enableDiagnostics) {
        diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
    }

    const resource = resourceFromAttributes({
        'service.name': config.serviceName,
    });

    // Distributed tracing (browser→server journey): W3C trace context is the
    // wire protocol — the TraceHeaderHTTPInterceptor injects it into outgoing
    // requests; the server instrumentation continues the trace.
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());

    const tracerProvider = new BasicTracerProvider({
        resource,
        spanProcessors: [...spanProcessors],
    });
    trace.setGlobalTracerProvider(tracerProvider);

    const meterProvider = new MeterProvider({ resource, readers: [...metricReaders] });
    metrics.setGlobalMeterProvider(meterProvider);

    const loggerProvider = new LoggerProvider({ resource, processors: [...logProcessors] });
    logs.setGlobalLoggerProvider(loggerProvider);

    // Only switch the log factory when a log pipeline actually exists: with
    // `useConsoleExporters: false` the browser has no exporter, so routing
    // application logs through OTel would strand every record in a disabled
    // provider (TEL-04). Mirrors the node gate (`logExporter !== none`).
    if (config.useConsoleExporters !== false) {
        LoggerFactory.setType('open-telemetry');
    }
    if (config.minimumSeverity !== undefined) {
        LoggerFactory.setThreshold(config.minimumSeverity);
    }

    const forceFlush = async (): Promise<void> => {
        await Promise.all([tracerProvider.forceFlush(), meterProvider.forceFlush(), loggerProvider.forceFlush()]);
    };
    const shutdown = async (): Promise<void> => {
        detachUnloadListeners?.();
        detachUnloadListeners = undefined;
        // Clear the latch so a later configure (host restart, tests) can
        // register fresh providers instead of warning against the dead one.
        activeTracerProvider = undefined;
        activeHandle = undefined;
        await Promise.all([tracerProvider.shutdown(), meterProvider.shutdown(), loggerProvider.shutdown()]);
        // The OTel globals register once per process: without disabling
        // them, a later configure's setGlobal* calls are silently ignored
        // and the globals stay bound to the shut-down providers.
        trace.disable();
        metrics.disable();
        logs.disable();
    };

    const handle: BrowserTelemetryHandle = { forceFlush, shutdown };
    activeTracerProvider = tracerProvider;
    activeHandle = handle;
    detachUnloadListeners = registerUnloadFlush(forceFlush);

    return handle;
}

/**
 * Registers unload listeners that best-effort flush pending telemetry when
 * the page is hidden or torn down — batched spans otherwise vanish with the
 * tab (TEL-05). No-op outside a DOM (SSR / tests without jsdom).
 *
 * @param forceFlush - The flush routine to invoke on unload.
 * @returns A detach function removing both listeners.
 */
function registerUnloadFlush(forceFlush: () => Promise<void>): () => void {
    // Unload flush is best-effort: a rejecting provider (already shut down)
    // must not surface an unhandled rejection during teardown.
    const flush = (): void => {
        void forceFlush().catch(() => undefined);
    };
    const onPageHide = (): void => flush();
    const onVisibilityChange = (): void => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            flush();
        }
    };
    if (typeof window !== 'undefined') {
        window.addEventListener('pagehide', onPageHide);
    }
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
        if (typeof window !== 'undefined') {
            window.removeEventListener('pagehide', onPageHide);
        }
        if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibilityChange);
        }
    };
}

/**
 * Shuts the telemetry handle down when the page unloads for real —
 * bfcache-safe.
 *
 * `pagehide` also fires when the page enters the back/forward cache, and a
 * persisted page returns alive: shutting the providers down there (which
 * also disables the OTel globals) would strand the restored page with dead
 * telemetry. Only a non-persisted unload (tab close, real navigation away)
 * shuts down. On a persisted entry the framework's own unload listeners
 * (installed by {@link configureBrowserTelemetry}) still flush, so nothing
 * is lost going into the cache.
 *
 * Ownership: the host owns the handle — the framework's unload listeners
 * are best-effort **flushers**, never shutdown; this helper or an explicit
 * `shutdown()` call is the shutdown path.
 *
 * @param handle - The telemetry handle to shut down on a real unload.
 * @returns A detach function removing the listener.
 *
 * @example
 * ```ts
 * const telemetry = configureBrowserTelemetry({ serviceName: 'conduit-web' });
 * const detach = shutdownOnPageHide(telemetry);
 * // …tests tear down explicitly: detach()
 * ```
 */
export function shutdownOnPageHide(handle: BrowserTelemetryHandle): () => void {
    if (typeof window === 'undefined') {
        // SSR / tests without jsdom: no unload lifecycle to attach to.
        return () => undefined;
    }
    const onPageHide = (event: PageTransitionEvent): void => {
        if (!event.persisted) {
            // A rejecting shutdown (already shut down) must not surface an
            // unhandled rejection during teardown.
            void handle.shutdown().catch(() => undefined);
        }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
        window.removeEventListener('pagehide', onPageHide);
    };
}

/**
 * The tracer provider currently registered with the OTel API. The API wraps
 * the registered provider in a `ProxyTracerProvider`, so `getTracerProvider()`
 * is never reference-equal to what we set — resolve the delegate instead.
 *
 * @returns The live registered provider, or `undefined` when it is the
 *   API's Noop/default provider.
 */
function currentTracerProvider(): unknown {
    // The API's `TracerProvider` type does not expose `getDelegate`; the
    // concrete `ProxyTracerProvider` does. Widen through `unknown` (the
    // surface types have no overlap to assert directly).
    const provider = trace.getTracerProvider() as unknown as { getDelegate?: () => unknown };
    return typeof provider.getDelegate === 'function' ? provider.getDelegate() : provider;
}

/**
 * Configures the global OpenTelemetry providers for a browser process.
 *
 * Idempotent: OTel's global providers register once per process, so a repeat
 * call while the configured providers are still live warns and returns the
 * existing handle (TEL-05). The returned handle flushes stashed telemetry
 * and tears the providers down.
 *
 * @param config - Service identity, exporter gating, and diagnostics options.
 * @returns The telemetry lifecycle handle.
 *
 * @example
 * ```ts
 * const telemetry = configureBrowserTelemetry({
 *     serviceName: 'conduit-web',
 *     traceUrl: 'http://localhost:4318/v1/traces',
 * });
 * // bfcache-safe shutdown: a persisted pagehide (back/forward cache) keeps
 * // the providers alive; a real unload shuts them down.
 * const detach = shutdownOnPageHide(telemetry);
 * ```
 */
export function configureBrowserTelemetry(config: BrowserTelemetryConfig): BrowserTelemetryHandle {
    if (activeTracerProvider !== undefined && currentTracerProvider() === activeTracerProvider) {
        logger.error(
            '[ndigo-telemetry-web] configureBrowserTelemetry called again — OpenTelemetry global providers are ' +
                'registered once per process and the first call wins; this call is being ignored.'
        );
        return activeHandle as BrowserTelemetryHandle;
    }

    // Reconfigure after an explicit `trace.disable()` (tests, host teardown):
    // retire the previous providers so their export timers/listeners stop,
    // then drop any stale unload listeners so they cannot flush a dead
    // provider.
    void disposeActiveConfiguration();

    // OpenTelemetry SDK 2.x: processors/readers are constructor options and
    // global registration uses the API registry (providers no longer self-register).
    // Console exporters are gated by `useConsoleExporters`, but OTLP trace
    // export is independent: a configured `traceUrl` always exports spans.
    const spanExportEnabled = config.useConsoleExporters !== false || config.traceUrl !== undefined;
    // OTLP spans are batched — one POST per flush window instead of one per
    // span (OP-14). Console stays on the SimpleSpanProcessor so dev spans
    // appear immediately.
    const traceProcessors: SpanProcessor[] = spanExportEnabled
        ? [
              config.traceUrl
                  ? new BatchSpanProcessor(new OTLPTraceExporter({ url: config.traceUrl }))
                  : new SimpleSpanProcessor(new ConsoleSpanExporter()),
          ]
        : [];
    const metricReaders =
        config.useConsoleExporters === false
            ? []
            : [
                  new PeriodicExportingMetricReader({
                      exporter: new ConsoleMetricExporter(),
                      exportIntervalMillis: 10000,
                  }),
              ];
    const logProcessors =
        config.useConsoleExporters === false
            ? []
            : [new SimpleLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() })];

    return applyBrowserProviders(config, traceProcessors, metricReaders, logProcessors);
}

/**
 * Configures the global OpenTelemetry providers for a browser process with
 * in-memory captures — the browser twin of the Node package's
 * `configureTelemetryForTests`: spans land immediately (a simple processor),
 * metrics collect on `metricReader.read()`, and log records accumulate in
 * the in-memory exporter. No console spy, no network endpoint.
 *
 * Any live configuration is shut down first, so a suite that owns its process
 * (Vitest isolates by file) can configure freely; the browser-parallel of the
 * Node seam's `resetTelemetryForTests` is simply calling this again or the
 * handle's `shutdown()`.
 *
 * @param config - Optional service name override (default `'browser-test'`).
 * @returns The in-memory captures and a repeatable flush.
 *
 * @example
 * ```ts
 * const telemetry = await configureBrowserTelemetryForTests();
 * // ... drive the app (route changes, dispatches) ...
 * await telemetry.flush();
 * console.log(telemetry.spanExporter.getFinishedSpans().map((span) => span.name));
 * console.log((await telemetry.metricReader.read()).scopeMetrics);
 * await handleOfPage.shutdown();
 * ```
 */
export async function configureBrowserTelemetryForTests(
    config: { serviceName?: string } = {}
): Promise<BrowserTelemetryTestExports> {
    // A test owns its process: retire the live configuration fully (awaited,
    // so the OTel globals are released before the fresh registration) instead
    // of tripping the once-per-process warning.
    await disposeActiveConfiguration();

    const spanExporter = new InMemorySpanExporter();
    const metricReader = new InMemoryMetricReader();
    const logExporter = new InMemoryLogRecordExporter();
    const handle = applyBrowserProviders(
        { serviceName: config.serviceName ?? 'browser-test', useConsoleExporters: true },
        // Simple processor: spans land the moment they end, no flush needed.
        [new SimpleSpanProcessor(spanExporter)],
        [metricReader],
        [new SimpleLogRecordProcessor({ exporter: logExporter })]
    );

    return {
        spanExporter,
        metricReader,
        logExporter,
        flush: async () => {
            await handle.forceFlush();
        },
    };
}
