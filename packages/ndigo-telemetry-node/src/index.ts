/**
 * NodeSDK configuration and the Node platform instrumentations.
 *
 * @example
 * ```ts
 * import { BootInstrumentation, configureTelemetry } from '@ndigo/telemetry-node';
 *
 * const boot = new BootInstrumentation();
 * configureTelemetry({
 *     traceExporter: 'none',
 *     metricExporter: 'none',
 *     logExporter: 'none',
 *     instrumentations: [boot],
 * });
 *
 * console.log(boot.instrumentationName); // '@ndigo/instrumentation-boot'
 * ```
 */
export {
    configureTelemetry,
    configureTelemetryForTests,
    getTelemetryTestExports,
    resetTelemetryForTests,
    resolveExporter,
    InMemoryMetricReader,
    InMemorySpanExporter,
    type TelemetryConfig,
    type TelemetryTestExports,
    type SamplerSpec,
    type ExporterSpec,
    type ResolvedExporter,
} from './node-config';
export { AggregationTemporality, MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
export { AuthServerInstrumentation } from './instrumentation/auth-server/auth-server';
export { BootInstrumentation } from './instrumentation/boot/boot';
export { ClusterInstrumentation } from './instrumentation/cluster/cluster';
export { DrizzleInstrumentation } from './instrumentation/drizzle/drizzle';
export { HTTPServerInstrumentation } from './instrumentation/http-server/http-server';
export { RedisInstrumentation } from './instrumentation/redis/redis';
export { HTTPResponseViewTargetInstrumentation } from './instrumentation/http-response-view-target/http-response-view-target';
export { ServerSentEventViewInstrumentation } from './instrumentation/server-sent-event-view/server-sent-event-view';
export {
    WebSocketServerInstrumentation,
    type WebSocketServerInstrumentationInit,
} from './instrumentation/websocket-server/websocket-server';
export { ContextInstrumentation } from '@ndigo/telemetry';
export { PrometheusMetricReader } from './metrics/prometheus-metric-reader';
export { SeverityFilterLogRecordProcessor } from './severity-filter-log-record-processor';
