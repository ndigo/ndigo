/**
 * The in-memory testing seam: spans, metrics, and log records captured from
 * the framework's own bootstrap, plus the reset.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { metrics, trace } from '@opentelemetry/api';
import { configureTelemetryForTests, getTelemetryTestExports, resetTelemetryForTests } from '../src/node-config';

describe('configureTelemetryForTests', () => {
    afterEach(async () => {
        await resetTelemetryForTests();
    });

    test('captures spans and metrics in memory', async () => {
        const telemetry = await configureTelemetryForTests();

        metrics.getMeter('spec').createCounter('spec.calls').add(1);
        const resourceMetrics = await telemetry.metricReader.read();
        const names = resourceMetrics.scopeMetrics.flatMap((scope) =>
            scope.metrics.map((metric) => metric.descriptor.name)
        );
        expect(names).toContain('spec.calls');

        trace.getTracer('spec').startActiveSpan('captured-span', (span) => span.end());
        // Batched spans export on flush (the SDK's own shutdown path).
        await telemetry.flush();
        expect(telemetry.spanExporter.getFinishedSpans().map((span) => span.name)).toContain('captured-span');

        expect(getTelemetryTestExports()?.spanExporter).toBe(telemetry.spanExporter);
    });

    test('the reset clears the latch so a suite can reconfigure', async () => {
        await configureTelemetryForTests();
        await resetTelemetryForTests();

        expect(getTelemetryTestExports()).toBeNull();
        await expect(configureTelemetryForTests()).resolves.toBeDefined();
    });
});
