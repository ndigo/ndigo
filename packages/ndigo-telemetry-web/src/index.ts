/**
 * Browser telemetry configuration and web instrumentations.
 *
 * @example
 * ```ts
 * import { AuthClientInstrumentation, RouterInstrumentation } from '@ndigo/telemetry-web';
 *
 * const auth = new AuthClientInstrumentation();
 * const router = new RouterInstrumentation();
 * auth.enable();
 * router.enable();
 *
 * console.log(auth.instrumentationName); // '@ndigo/instrumentation-auth-client'
 * console.log(router.instrumentationName); // '@ndigo/instrumentation-router'
 *
 * auth.disable();
 * router.disable();
 * ```
 */
export {
    configureBrowserTelemetry,
    configureBrowserTelemetryForTests,
    shutdownOnPageHide,
    InMemoryMetricReader,
    type BrowserTelemetryConfig,
    type BrowserTelemetryHandle,
    type BrowserTelemetryTestExports,
} from './browser-config';
export { AuthClientInstrumentation } from './instrumentation/auth-client/auth-client';
export { RouterInstrumentation } from './instrumentation/router/router';
export { ContextInstrumentation, DispatcherInstrumentation } from '@ndigo/telemetry';
export {
    WebSocketClientInstrumentation,
    countSocketClientStatus,
    countSocketClientBytes,
} from './instrumentation/websocket-client/websocket-client';
