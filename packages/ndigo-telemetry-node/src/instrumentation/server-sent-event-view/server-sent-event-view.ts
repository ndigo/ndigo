/**
 * OpenTelemetry instrumentation for `ServerSentEventView` streaming renders.
 */
import { Attributes, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { ServerSentEventView } from '@ndigo/platform-node';
import { Route } from '@ndigo/router';
import { type RenderResult } from '@ndigo/view';
import { AbstractBaseInstrumentation } from '@ndigo/telemetry';

/**
 * Instrumentation for `ServerSentEventView.renderTo` streaming.
 *
 * @example
 * ```ts
 * import { ServerSentEventViewInstrumentation } from '@ndigo/telemetry-node';
 *
 * const instrumentation = new ServerSentEventViewInstrumentation();
 * instrumentation.enable();
 *
 * console.log(instrumentation.instrumentationName); // '@ndigo/instrumentation-server-sent-event-view'
 * console.log(Object.prototype.toString.call(instrumentation)); // '[object ServerSentEventViewInstrumentation]'
 *
 * instrumentation.disable();
 * ```
 */
export class ServerSentEventViewInstrumentation extends AbstractBaseInstrumentation {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ServerSentEventViewInstrumentation".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ServerSentEventViewInstrumentation]"
     */
    get [Symbol.toStringTag](): string {
        return 'ServerSentEventViewInstrumentation';
    }

    constructor() {
        super('server-sent-event-view');
    }

    /**
     * Patches `ServerSentEventView#renderTo` to record SSE rendering spans and
     * byte counts.
     */
    enable(): void {
        this._wrap(
            ServerSentEventView.prototype,
            'renderTo',
            <This, Args extends unknown[], Return>(
                original: (this: This, ...args: Args) => Promise<Return>
            ): ((this: This, ...args: Args) => Promise<Return>) => {
                return function (this: This, ...args: Args): Promise<Return> {
                    const view = this as ServerSentEventView;
                    const route = args[1] as Route | undefined;
                    const tracer = trace.getTracer('@ndigo/telemetry');
                    // Parented implicitly: renderTo runs inside the request
                    // span's context when dispatched from HTTP handling.
                    const span = tracer.startSpan('ServerSentEventView.renderTo', {
                        // The stream render is internal view lifecycle work;
                        // the inbound HTTP request owns the SERVER boundary
                        // (TEL-11). Status is numeric semconv.
                        kind: SpanKind.INTERNAL,
                        attributes: {
                            'http.response.status_code': 200,
                            'http.route': route?.path,
                        } as Attributes,
                    });
                    const began = Date.now();

                    return Promise.resolve(original.apply(this, args))
                        .then((result) => {
                            const renderResult = result as RenderResult;
                            const body = renderResult.body;
                            const measuredBody = (async function* (this: void): AsyncGenerator<unknown> {
                                try {
                                    for await (const chunk of body) {
                                        yield chunk;
                                    }
                                } finally {
                                    // Runs when the body is drained or closed
                                    // (client abort included) — the stream
                                    // window ends there, not at renderTo.
                                    span.setAttribute('sse.frames', view.frameCount);
                                    span.setAttribute('sse.duration_ms', Date.now() - began);
                                    if (view.clientDisconnected) {
                                        span.setAttribute('sse.client_disconnected', true);
                                    }
                                    span.end();
                                }
                            })();
                            return { ...result, body: measuredBody } as Return;
                        })
                        .catch((error) => {
                            span.recordException(error as Error);
                            span.setStatus({ code: SpanStatusCode.ERROR });
                            span.end();
                            throw error;
                        });
                };
            }
        );
    }

    /**
     * Restores the original `renderTo` method.
     */
    disable(): void {
        this._unwrap(ServerSentEventView.prototype, 'renderTo');
    }
}
