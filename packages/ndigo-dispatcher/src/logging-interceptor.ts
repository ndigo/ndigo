/**
 * Logging route-handler interceptor.
 */

import { RouteHandlerInterceptor } from './route-handler-interceptor';
import { ModelAndView } from './model-and-view';
import { Route } from '@ndigo/router';

/**
 * A minimal logger interface for the {@link LoggingRouteHandlerInterceptor}.
 *
 * This interface is intentionally simple so that callers may supply any logger
 * implementation without depending on `@ndigo/telemetry`. When a `@ndigo/telemetry`
 * logger is provided, trace context (traceId, spanId) is automatically injected.
 *
 * @example
 * ```ts
 * const logger: InterceptorLogger = { info: (m, a) => logs.info(m, a), error: (m, e, a) => logs.error(m, e, a) };
 * ```
 */
export interface InterceptorLogger {
    /**
     * Log an informational message.
     *
     * @param message - The log message.
     * @param attributes - Structured attributes for the event.
     */
    info(message: string, attributes?: Record<string, unknown>): void;

    /**
     * Log an error message.
     *
     * @param message - The log message.
     * @param error - The error, if any.
     * @param attributes - Structured attributes for the event.
     */
    error(message: string, error?: unknown, attributes?: Record<string, unknown>): void;
}

/**
 * A standard interceptor that logs the execution time and outcome of a route handler.
 * Useful for performance monitoring and debugging.
 *
 * @example
 * ```ts
 * import { LoggingRouteHandlerInterceptor, ModelAndView } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const messages: string[] = [];
 * const logger = { info: (message: string) => messages.push(message), error: () => {} };
 * const interceptor = new LoggingRouteHandlerInterceptor(logger);
 * const route = new PathRoute('/orders');
 *
 * await interceptor.preHandle(route, undefined);
 * await interceptor.postHandle(route, undefined, new ModelAndView('orders/list'));
 * console.log(messages[1]); // '[Dispatcher] <- Handled route'
 * ```
 */
export class LoggingRouteHandlerInterceptor implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "LoggingRouteHandlerInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object LoggingRouteHandlerInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'LoggingRouteHandlerInterceptor';
    }

    /**
     * Route start timestamps used to compute duration.
     */
    #startTimeMap: WeakMap<Route, number>;

    /**
     * Logger used to emit interceptor events.
     */
    #logger: InterceptorLogger;

    /**
     * Create a logging interceptor.
     *
     * @param logger - Structured logger implementation.
     */
    constructor(logger: InterceptorLogger) {
        this.#startTimeMap = new WeakMap();
        this.#logger = logger;
    }

    /**
     * Record the start time and emit a "route started" log entry.
     *
     * @param route - The current route.
     * @param handler - The route handler.
     * @returns `true` to continue execution.
     */
    async preHandle(route: Route, handler: object | undefined): Promise<boolean> {
        this.#startTimeMap.set(route, Date.now());
        this.#logger.info('[Dispatcher] -> Handling route', { 'route.path': route.path });
        return true;
    }

    /**
     * Emit a completion log entry after successful handler execution.
     *
     * @param route - The current route.
     * @param handler - The route handler.
     * @param modelAndView - The model and view returned by the handler.
     * @returns A promise that resolves when the log entry is written.
     */
    async postHandle(route: Route, handler: object | undefined, modelAndView: ModelAndView): Promise<void> {
        const startTime = this.#startTimeMap.get(route);
        const duration = startTime ? Date.now() - startTime : -1;
        const viewName = modelAndView?.viewName || 'unknown';
        this.#logger.info('[Dispatcher] <- Handled route', {
            'route.path': route.path,
            'handler.duration_ms': duration,
            'view.name': viewName,
        });
    }

    /**
     * Emit a failure log entry and clear the recorded start time.
     *
     * @param route - The current route.
     * @param handler - The route handler.
     * @param error - The error thrown during execution.
     * @returns A promise that resolves when cleanup completes.
     */
    async completeHandle(route: Route, handler: object | undefined, error: Error): Promise<void> {
        if (error) {
            const startTime = this.#startTimeMap.get(route);
            const duration = startTime ? Date.now() - startTime : -1;
            this.#logger.error('[Dispatcher] x- Failed route', error, {
                'route.path': route.path,
                'handler.duration_ms': duration,
            });
        }
        this.#startTimeMap.delete(route);
    }
}
