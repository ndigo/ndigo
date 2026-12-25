/**
 */
import { trace, metrics, diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import type { Logger } from '@opentelemetry/api-logs';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BasicTracerProvider, ConsoleSpanExporter, type SpanExporter } from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    configureBrowserTelemetry,
    configureBrowserTelemetryForTests,
    shutdownOnPageHide,
} from '../src/browser-config';
import { LoggerFactory } from '@ndigo/telemetry';

// Capture the processor + exporter each span processor is built with so
// tests can assert on the processor list without reaching into the
// registered provider (DSG-1 gating + OP-14 batching).
const spanProcessors: { kind: 'simple' | 'batch'; exporter: unknown }[] = [];
vi.mock('@opentelemetry/sdk-trace-base', async (importOriginal) => {
    // vitest types the factory's importOriginal as Promise<unknown> — the
    // real module shape is needed for the class-extension spreads below.
    const actual = (await importOriginal()) as typeof import('@opentelemetry/sdk-trace-base');
    return {
        ...actual,
        SimpleSpanProcessor: class extends actual.SimpleSpanProcessor {
            constructor(exporter: SpanExporter) {
                super(exporter);
                spanProcessors.push({ kind: 'simple', exporter });
            }
        },
        BatchSpanProcessor: class extends actual.BatchSpanProcessor {
            constructor(exporter: SpanExporter) {
                super(exporter);
                spanProcessors.push({ kind: 'batch', exporter });
            }
        },
    };
});

describe('configureBrowserTelemetry', () => {
    afterEach(() => {
        trace.disable();
        metrics.disable();
        logs.disable();
        diag.disable();
        LoggerFactory.reset();
        vi.restoreAllMocks();
    });

    it('registers trace, metrics, and logs providers', () => {
        configureBrowserTelemetry({ serviceName: 'test-app' });

        expect(trace.getTracer('test')).toBeTruthy();
        expect(metrics.getMeter('test')).toBeTruthy();
        expect(logs.getLogger('test')).toBeTruthy();
    });

    it('disables the OTel globals on shutdown so a later configure can register', async () => {
        const traceDisable = vi.spyOn(trace, 'disable');
        const metricsDisable = vi.spyOn(metrics, 'disable');
        const logsDisable = vi.spyOn(logs, 'disable');

        const handle = configureBrowserTelemetry({ serviceName: 'test-app' });
        await handle.shutdown();

        // Without this, a reconfigure's setGlobal* calls are ignored and the
        // globals stay bound to the shut-down providers.
        expect(traceDisable).toHaveBeenCalled();
        expect(metricsDisable).toHaveBeenCalled();
        expect(logsDisable).toHaveBeenCalled();
    });

    it('configures LoggerFactory to open-telemetry type', () => {
        const setTypeSpy = vi.spyOn(LoggerFactory, 'setType');

        configureBrowserTelemetry({ serviceName: 'test-app' });

        expect(setTypeSpy).toHaveBeenCalledWith('open-telemetry');
    });

    it('sets LoggerFactory threshold when minimumSeverity is provided', () => {
        const setThresholdSpy = vi.spyOn(LoggerFactory, 'setThreshold');

        configureBrowserTelemetry({ serviceName: 'test', minimumSeverity: SeverityNumber.WARN });

        expect(setThresholdSpy).toHaveBeenCalledWith(SeverityNumber.WARN);
    });

    it('does not set LoggerFactory threshold when minimumSeverity is undefined', () => {
        const setThresholdSpy = vi.spyOn(LoggerFactory, 'setThreshold');

        configureBrowserTelemetry({ serviceName: 'test' });

        expect(setThresholdSpy).not.toHaveBeenCalled();
    });

    it('enables diagnostics when configured', () => {
        const diagSpy = vi.spyOn(diag, 'setLogger').mockImplementation(() => true);

        configureBrowserTelemetry({ serviceName: 'test', enableDiagnostics: true });

        expect(diagSpy).toHaveBeenCalledWith(expect.any(DiagConsoleLogger), DiagLogLevel.DEBUG);
    });

    it('does not enable diagnostics by default', () => {
        const diagSpy = vi.spyOn(diag, 'setLogger').mockImplementation(() => true);

        configureBrowserTelemetry({ serviceName: 'test' });

        expect(diagSpy).not.toHaveBeenCalled();
    });

    it('does not switch LoggerFactory to OTel when the log pipeline is disabled (TEL-04)', () => {
        const setTypeSpy = vi.spyOn(LoggerFactory, 'setType');

        configureBrowserTelemetry({ serviceName: 'test', useConsoleExporters: false });

        // No log exporter => routing app logs through OTel would strand them
        // in a disabled provider. The factory must stay on the console bridge.
        expect(setTypeSpy).not.toHaveBeenCalled();
    });

    it('is idempotent: a second configure warns and keeps the live providers (TEL-05)', () => {
        const handle = configureBrowserTelemetry({ serviceName: 'first' });
        const provider = trace.getTracerProvider();
        // The first configure switched the logger factory to OpenTelemetry, so
        // the ignore notice is emitted through the OTel log pipeline (not the
        // console bridge). Capture it at the OTel logger seam.
        const emit = vi.fn();
        vi.spyOn(logs, 'getLogger').mockReturnValue({ emit } as unknown as Logger);

        const second = configureBrowserTelemetry({ serviceName: 'second' });

        expect(emit).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('called again') }));
        expect(trace.getTracerProvider()).toBe(provider);
        expect(second).toBe(handle);
    });

    it('force-flushes on pagehide and when the document becomes hidden (TEL-05)', () => {
        const handle = configureBrowserTelemetry({ serviceName: 'test' });
        const flushSpy = vi.spyOn(BasicTracerProvider.prototype, 'forceFlush').mockResolvedValue();

        window.dispatchEvent(new Event('pagehide'));
        expect(flushSpy).toHaveBeenCalledTimes(1);

        flushSpy.mockClear();
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        expect(flushSpy).toHaveBeenCalledTimes(1);

        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        void handle.shutdown();
    });

    it('shutdown detaches the unload listeners and shuts the providers down (TEL-05)', async () => {
        const handle = configureBrowserTelemetry({ serviceName: 'test' });
        const flushSpy = vi.spyOn(BasicTracerProvider.prototype, 'forceFlush').mockResolvedValue();

        await handle.shutdown();
        window.dispatchEvent(new Event('pagehide'));

        expect(flushSpy).not.toHaveBeenCalled();
    });

    describe('shutdownOnPageHide', () => {
        it('shuts the handle down on a real unload and keeps it alive for bfcache entries', () => {
            const handle = configureBrowserTelemetry({ serviceName: 'test' });
            const shutdownSpy = vi.spyOn(handle, 'shutdown');
            const detach = shutdownOnPageHide(handle);

            // Persisted pagehide: the page enters the back/forward cache and
            // returns alive — the providers must stay up.
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
            expect(shutdownSpy).not.toHaveBeenCalled();

            // A real unload (tab close, navigation away): shut down.
            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
            expect(shutdownSpy).toHaveBeenCalledTimes(1);

            detach();
        });

        it('a rejecting shutdown never surfaces an unhandled rejection', async () => {
            const handle = configureBrowserTelemetry({ serviceName: 'test' });
            vi.spyOn(handle, 'shutdown').mockRejectedValue(new Error('already down'));
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown): void => {
                unhandled.push(reason);
            };
            process.on('unhandledRejection', onUnhandled);

            const detach = shutdownOnPageHide(handle);
            try {
                window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
                await Promise.resolve();
                expect(unhandled).toHaveLength(0);
            } finally {
                detach();
                process.off('unhandledRejection', onUnhandled);
            }
        });

        it('the detach function removes the listener', () => {
            const handle = configureBrowserTelemetry({ serviceName: 'test' });
            const shutdownSpy = vi.spyOn(handle, 'shutdown');
            const detach = shutdownOnPageHide(handle);
            detach();

            window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
            expect(shutdownSpy).not.toHaveBeenCalled();
        });
    });

    describe('SPAN exporter gating (DSG-1)', () => {
        beforeEach(() => {
            spanProcessors.length = 0;
        });

        it('configures a BatchSpanProcessor over OTLP when traceUrl is set even with useConsoleExporters false', () => {
            configureBrowserTelemetry({
                serviceName: 'test',
                traceUrl: 'http://collector:4318/v1/traces',
                useConsoleExporters: false,
            });

            expect(spanProcessors).toHaveLength(1);
            expect(spanProcessors[0].kind).toBe('batch');
            expect(spanProcessors[0].exporter).toBeInstanceOf(OTLPTraceExporter);
        });

        it('configures no span processors when useConsoleExporters false and no traceUrl (unchanged)', () => {
            configureBrowserTelemetry({ serviceName: 'test', useConsoleExporters: false });

            expect(spanProcessors).toHaveLength(0);
        });

        it('configures a BatchSpanProcessor over OTLP when traceUrl is set and console exporters enabled', () => {
            configureBrowserTelemetry({ serviceName: 'test', traceUrl: 'http://collector:4318/v1/traces' });

            expect(spanProcessors).toHaveLength(1);
            expect(spanProcessors[0].kind).toBe('batch');
            expect(spanProcessors[0].exporter).toBeInstanceOf(OTLPTraceExporter);
        });

        it('keeps a SimpleSpanProcessor for the console exporter when no traceUrl is set', () => {
            configureBrowserTelemetry({ serviceName: 'test' });

            expect(spanProcessors).toHaveLength(1);
            expect(spanProcessors[0].kind).toBe('simple');
            expect(spanProcessors[0].exporter).toBeInstanceOf(ConsoleSpanExporter);
        });
    });
});

describe('configureBrowserTelemetryForTests', () => {
    afterEach(() => {
        trace.disable();
        metrics.disable();
        logs.disable();
        diag.disable();
        LoggerFactory.reset();
        vi.restoreAllMocks();
    });

    it('captures spans, metrics, and logs in memory without a console spy', async () => {
        const telemetry = await configureBrowserTelemetryForTests();

        trace.getTracer('app').startSpan('unit.work').end();
        const counter = metrics.getMeter('app').createCounter('unit.hits');
        counter.add(3);
        logs.getLogger('app').emit({ body: 'hello' });

        // Spans land immediately (a simple processor over the memory exporter).
        const spans = telemetry.spanExporter.getFinishedSpans();
        expect(spans.map((span) => span.name)).toContain('unit.work');

        const collected = await telemetry.metricReader.read();
        const points = collected.scopeMetrics.flatMap((scope) => scope.metrics);
        expect(points.some((metric) => metric.descriptor.name === 'unit.hits')).toBe(true);

        expect(telemetry.logExporter.getFinishedLogRecords().some((record) => record.eventName === undefined)).toBe(
            true
        );

        await telemetry.flush();
    });

    it('flush is repeatable and spans survive it', async () => {
        const telemetry = await configureBrowserTelemetryForTests();
        trace.getTracer('app').startSpan('again').end();
        await telemetry.flush();
        await telemetry.flush();

        expect(telemetry.spanExporter.getFinishedSpans().map((span) => span.name)).toEqual(['again']);
    });

    it('a second call reconfigures cleanly — no once-per-process warning', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const first = await configureBrowserTelemetryForTests();
        trace.getTracer('app').startSpan('first').end();
        await first.flush();
        expect(first.spanExporter.getFinishedSpans().map((span) => span.name)).toEqual(['first']);

        // Retiring the first configuration shuts its memory exporter down —
        // read its captures before reconfiguring.
        const second = await configureBrowserTelemetryForTests();
        trace.getTracer('app').startSpan('second').end();
        await second.flush();

        expect(second.spanExporter.getFinishedSpans().map((span) => span.name)).toEqual(['second']);
        expect(errorSpy).not.toHaveBeenCalled();
    });

    it('retires a live production configuration before installing the memory one', async () => {
        const handle = configureBrowserTelemetry({ serviceName: 'app' });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const telemetry = await configureBrowserTelemetryForTests();

        expect(errorSpy).not.toHaveBeenCalled();
        trace.getTracer('app').startSpan('after').end();
        expect(telemetry.spanExporter.getFinishedSpans().map((span) => span.name)).toEqual(['after']);
        await handle.shutdown();
    });
});
