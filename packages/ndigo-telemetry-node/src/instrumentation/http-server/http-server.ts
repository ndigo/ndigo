/**
 * OpenTelemetry instrumentation for `HTTPServer` lifecycle + inbound requests.
 */
import {
    context as otelContext,
    propagation,
    ROOT_CONTEXT,
    SpanKind,
    SpanStatusCode,
    trace,
    type Span,
} from '@opentelemetry/api';
import { HTTPServer, NodeHTTPServerAdapter } from '@ndigo/platform-node';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { AbstractBaseInstrumentation, createLazyHistogram } from '@ndigo/telemetry';

/**
 * The semconv HTTP server request-duration metric: a histogram
 * in seconds with the semconv explicit bucket boundaries, aggregated by the
 * SDK's default explicit-bucket histogram aggregation.
 */
const REQUEST_DURATION = 'http.server.request.duration';
const REQUEST_DURATION_UNIT = 's';
const REQUEST_DURATION_DESCRIPTION = 'The duration of the server request.';
// OTel semconv (HTTP server metrics): explicit bucket boundaries in seconds.
const REQUEST_DURATION_BOUNDARIES = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10];

/**
 * Lazily resolved request-duration histogram: instruments resolve on the
 * first completed request (post-SDK-init), so a standalone instrumentation
 * used before `configureTelemetry` never captures the NoopMeter.
 */
const recordRequestDuration = createLazyHistogram({
    unit: REQUEST_DURATION_UNIT,
    description: REQUEST_DURATION_DESCRIPTION,
    boundaries: REQUEST_DURATION_BOUNDARIES,
});

/**
 * Instrumentation for `HTTPServer.listen`/`close` and per-request handling.
 *
 * @example
 * ```ts
 * import { HTTPServerInstrumentation } from '@ndigo/telemetry-node';
 *
 * const instrumentation = new HTTPServerInstrumentation();
 * instrumentation.enable();
 *
 * console.log(instrumentation.instrumentationName); // '@ndigo/instrumentation-http-server'
 * console.log(Object.prototype.toString.call(instrumentation)); // '[object HTTPServerInstrumentation]'
 *
 * instrumentation.disable();
 * ```
 */
export class HTTPServerInstrumentation extends AbstractBaseInstrumentation {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "HTTPServerInstrumentation".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object HTTPServerInstrumentation]"
     */
    get [Symbol.toStringTag](): string {
        return 'HTTPServerInstrumentation';
    }

    constructor() {
        super('http-server');
    }

    /**
     * Patches `HTTPServer#start` and `#close` to record server lifecycle spans.
     */
    enable(): void {
        // `enable()` runs from the OpenTelemetry base constructor, before this
        // subclass's field initializers, so the helpers stay TS-private rather
        // than `#private` (a brand check would fail inside `super()`).
        this.patchLifecycle();
        this.patchRequestHandling();
    }

    // `enable()` runs from the base constructor before the subclass's private
    // brand exists, so these helpers cannot use `#` names; TypeScript
    // `private` is compile-time-only and works during construction.
    /** Wraps the server lifecycle methods with INTERNAL spans. */
    private patchLifecycle(): void {
        const attributes = (instance: unknown): { 'server.port': number } => {
            // The patched `start`/`close` target is always the server.
            const server = instance as HTTPServer;
            return { 'server.port': server.port };
        };
        this._wrap(
            HTTPServer.prototype,
            'start',
            this._patch({ name: 'HTTPServer.start', kind: SpanKind.INTERNAL, attributes })
        );
        this._wrap(
            HTTPServer.prototype,
            'close',
            this._patch({ name: 'HTTPServer.close', kind: SpanKind.INTERNAL, attributes })
        );
    }

    /**
     * Wraps `handleRequest` with a SERVER span that continues a propagated
     * W3C traceparent and records the semconv request-duration histogram.
     */
    private patchRequestHandling(): void {
        // Per-request root span: every inbound HTTP request gets a SERVER span
        // that the dispatch + view-target spans nest under. When the client
        // propagated a W3C traceparent (the browser→server journey pattern),
        // the span continues the caller's trace: the extracted context
        // becomes the parent of this SERVER span.
        this._wrap(NodeHTTPServerAdapter.prototype, 'handleRequest', (original) => {
            // Must stay a function (not an arrow): the adapter invocation
            // binds `this`, and `original` relies on it (private dispatcher).
            return function (this: unknown, req: IncomingMessage, res: ServerResponse<IncomingMessage>): Promise<void> {
                const tracer = trace.getTracer('@ndigo/telemetry');
                // Continue the caller's trace: extracted traceparent
                // becomes the parent of the SERVER span.
                const parent = propagation.extract(ROOT_CONTEXT, req.headers ?? {});
                const startedAt = performance.now();
                return otelContext.with(parent, () =>
                    tracer.startActiveSpan(
                        'HTTPServer.handleRequest',
                        {
                            kind: SpanKind.SERVER,
                            attributes: {
                                'http.request.method': req.method ?? 'GET',
                                // Concrete request path (semconv `url.path`).
                                // No route template is known at this layer, so
                                // `http.route` is deliberately omitted instead
                                // of being faked from the raw request target.
                                'url.path': requestPath(req.url),
                            },
                        },
                        (span) =>
                            original
                                .apply(this, [req, res])
                                .then(() => recordRequestSuccess({ span, req, res, startedAt }))
                                .catch((error: unknown) => {
                                    recordRequestFailure({ span, req, error, startedAt });
                                    throw error;
                                })
                    )
                );
            };
        });
    }

    /**
     * Restores the original `start` and `close` methods.
     */
    disable(): void {
        this._unwrap(HTTPServer.prototype, 'start');
        this._unwrap(HTTPServer.prototype, 'close');
        this._unwrap(NodeHTTPServerAdapter.prototype, 'handleRequest');
    }
}

/** The span + request context shared by the success/failure recorders. */
interface RequestSpanOutcome {
    readonly span: Span;
    readonly req: IncomingMessage;
    readonly startedAt: number;
}

/**
 * Records a successful request: status attribute, span status, span end, and
 * the semconv request-duration histogram.
 */
function recordRequestSuccess(outcome: RequestSpanOutcome & { res: ServerResponse<IncomingMessage> }): void {
    const { span, req, res, startedAt } = outcome;
    // OP-5: the adapter converts dispatch errors into problem responses (5xx)
    // before resolving, so `res.statusCode` — not the settle state — carries
    // the outcome. 4xx stays OK (client error, OTel HTTP semconv).
    span.setAttribute('http.response.status_code', res.statusCode);
    span.setStatus(resultStatus({ ok: res.statusCode < 500 }));
    span.end();
    // The semconv duration histogram (seconds), aggregated server-side by
    // method + status code (low cardinality — the raw path is deliberately
    // not an attribute; the span already carries it).
    recordRequestDuration(
        REQUEST_DURATION,
        {
            'http.request.method': req.method ?? 'GET',
            'http.response.status_code': res.statusCode,
        },
        (performance.now() - startedAt) / 1000
    );
}

/**
 * Records a failed request with the status the adapter would have written.
 */
function recordRequestFailure(outcome: RequestSpanOutcome & { error: unknown }): void {
    const { span, req, error, startedAt } = outcome;
    span.recordException(error as Error);
    span.setStatus(resultStatus({ ok: false }));
    span.end();
    // The adapter writes a 5xx problem response for dispatch errors, so the
    // catch path is the exceptional fall-through: record the duration with
    // the code the adapter would have written.
    recordRequestDuration(
        REQUEST_DURATION,
        {
            'http.request.method': req.method ?? 'GET',
            'http.response.status_code': 500,
        },
        (performance.now() - startedAt) / 1000
    );
}

function resultStatus(outcome: { ok: boolean }): { code: SpanStatusCode } {
    return outcome.ok ? { code: SpanStatusCode.OK } : { code: SpanStatusCode.ERROR };
}

/**
 * Extracts the concrete request path (semconv `url.path`) without ever
 * throwing.
 *
 * This runs synchronously in the shimmer wrapper — before `original.apply`
 * and outside any try/catch — so it must not throw: `new URL('http://[')` raises
 * `Invalid URL`, and Node delivers exactly that
 * request target for a raw `GET http://[ HTTP/1.1` (remote process kill).
 * Falls back to the raw target before the query string.
 *
 * @param target - The request target (`req.url`).
 * @returns The path, or `undefined` when the target is absent.
 */
function requestPath(target: string | undefined): string | undefined {
    if (target === undefined || target === '') {
        return undefined;
    }
    try {
        return new URL(target, 'http://local').pathname;
    } catch {
        const queryIndex = target.indexOf('?');
        return queryIndex === -1 ? target : target.slice(0, queryIndex);
    }
}
