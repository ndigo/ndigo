/**
 * MockHTTP — in-process, socket-free integration-test client for Ndigo applications.
 */
import { toError } from '@ndigo/util';
import { likeClientProblem } from '@ndigo/core';
import { HTTPHeaders, contentTypeBase, MULTIPART_FORM_DATA, ProblemTypes, ResponseStatuses } from '@ndigo/http';
import { NodeDispatcher } from '@ndigo/platform-node';
import { getMethodNotAllowed, getInterceptorDenial, getDispatchError, isSocketMapping } from '@ndigo/dispatcher';
import {
    writeProblem,
    parseMultipart,
    parseBodyRecord,
    parseCookies,
    resolveHTTPRequestLimits,
    RequestLimitError,
    finalizeDispatchError,
    finalizeInterceptorDenial,
    type MultipartLimits,
    type NodeMultipartContext,
    type ResolvedHTTPRequestLimits,
    type HTTPRequestLimits,
} from '@ndigo/platform-node';
import { PassThrough } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { Route } from '@ndigo/router';
import { getLogger } from '@ndigo/log';
import { buildRoute, MockRequest, PreparedRoute } from './request-builder';
import { createMemoryResponse, MemoryResponse } from './memory-response';
import { CookieJar } from './cookie-jar';

const logger = getLogger('ndigo-test:mock-http');

/**
 * A dispatched mock request with a fluent response.
 *
 * @example
 * ```ts
 * const value = {} as MockResult;
 * ```
 */
export interface MockResult {
    /** The captured response. */
    response: MemoryResponse;
    /** The route that was dispatched (useful for assertions). */
    route: PreparedRoute;
    /**
     * Parse the response body as JSON.
     * @returns The parsed object, or `undefined` when the body is empty.
     */
    json(): unknown;
    /**
     * The raw response body as a string.
     * @returns The body, or an empty string when none.
     */
    text(): string;
}

function decodeBody(body: unknown): string {
    if (body === undefined || body === null) {
        return '';
    }
    // Buffer from real node:http end().
    if (typeof Buffer !== 'undefined' && body instanceof Buffer) {
        return body.toString('utf-8');
    }
    return String(body);
}

/**
 * Wrap raw multipart bytes + headers as the stream `parseMultipart` expects.
 * A `PassThrough` is a valid `IncomingMessage`-shaped source for busboy: its
 * `.headers` carry the boundary and `end()` feeds the body busboy pipes.
 */
function asIncoming(body: string | Buffer, headers: Record<string, string | string[] | undefined>): IncomingMessage {
    const stream = new PassThrough();
    // The compiler cannot model this runtime-guaranteed shape; the assertion is confined here.
    (stream as unknown as { headers: Record<string, string | string[] | undefined> }).headers = headers;
    stream.end(typeof body === 'string' ? Buffer.from(body, 'utf-8') : body);
    // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
    return stream as unknown as IncomingMessage;
}

/** Case-insensitive header read over the raw request spec's header map. */
function findHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
    if (headers === undefined) {
        return undefined;
    }
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === name) {
            return value;
        }
    }
    return undefined;
}

/** Byte size of the mock request's body, or `null` when it carries none. */
function requestBodyBytes(req: MockRequest): number | null {
    if (req.rawBody !== undefined) {
        return typeof req.rawBody === 'string' ? Buffer.byteLength(req.rawBody, 'utf-8') : req.rawBody.byteLength;
    }
    if (req.body !== undefined) {
        return Buffer.byteLength(JSON.stringify(req.body), 'utf-8');
    }
    return null;
}

/**
 * Builds a {@link MockResult} around a memory response.
 *
 * @param prepared - The prepared route and request context.
 * @param response - The captured response.
 * @returns The mock result.
 */
function toResult(prepared: PreparedRoute, response: MemoryResponse): MockResult {
    return {
        response,
        route: prepared,
        json() {
            const raw = decodeBody(response.body).trim();
            return raw ? JSON.parse(raw) : undefined;
        },
        text() {
            return decodeBody(response.body);
        },
    };
}

/**
 * Fluent builder for a single mock HTTP request.
 *
 * ```ts
 * const res = await mockHTTP.get('/todos').query({ filter: 'active' }).exec();
 * expect(res.json()).toEqual([...]);
 * ```
 *
 * @example
 * ```ts
 * import { MockHTTP, MockHTTPRequestBuilder, bootNodeApp } from '@ndigo/test';
 *
 * const app = bootNodeApp([]);
 * const request = new MockHTTPRequestBuilder(new MockHTTP(app), { path: '/todos' });
 * const res = await request.query({ filter: 'active' }).exec();
 *
 * console.log(res.response.status); // 404 — no controller maps GET /todos
 *
 * app.close();
 * ```
 */
export class MockHTTPRequestBuilder {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MockHTTPRequestBuilder".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MockHTTPRequestBuilder]"
     */
    get [Symbol.toStringTag](): string {
        return 'MockHTTPRequestBuilder';
    }

    #mockHTTP: MockHTTP;
    #request: MockRequest;

    /**
     * Creates a builder for one request against `mockHTTP`.
     *
     * @param mockHTTP - The owning MockHTTP.
     * @param request - The base request spec.
     */
    constructor(mockHTTP: MockHTTP, request: MockRequest) {
        this.#mockHTTP = mockHTTP;
        this.#request = request;
    }

    /**
     * Add query parameters. Supplying a key again (or an array value)
     * accumulates: the value is promoted to an array on repeats, matching the
     * live adapter's `?a=1&a=2` multi-value contract.
     * @param query - Query parameter map.
     * @returns This builder.
     */
    query(query: Record<string, string | string[]>): this {
        // Null prototype: a `__proto__` key must stay an ordinary entry here
        // too, never swap the accumulator's prototype.
        const merged: Record<string, string | string[]> = Object.create(null);
        for (const [key, value] of Object.entries(this.#request.query ?? {})) {
            merged[key] = value;
        }
        for (const [key, value] of Object.entries(query)) {
            const existing = merged[key];
            const incoming = Array.isArray(value) ? value : [value];
            if (existing === undefined) {
                merged[key] = value;
            } else if (Array.isArray(existing)) {
                merged[key] = [...existing, ...incoming];
            } else {
                merged[key] = [existing, ...incoming];
            }
        }
        this.#request.query = merged;
        return this;
    }

    /**
     * Set the request body.
     * @param body - JSON object body.
     * @returns This builder.
     */
    body(body: Record<string, unknown>): this {
        this.#request.body = body;
        return this;
    }
    /**
     * Set a raw (unserialized) request body, sent verbatim with the given
     * Content-Type. Used for content types the JSON `.body()` cannot express,
     * most notably `multipart/form-data`: when the Content-Type is multipart the
     * bytes are streamed through the real busboy parser before dispatch.
     * @param body - Raw body string or Buffer.
     * @returns This builder.
     */
    rawBody(body: string | Buffer): this {
        this.#request.rawBody = body;
        return this;
    }

    /**
     * Simulate a client abort before the request completes — the live
     * adapter's `400` `request_aborted` problem (HTT-REV-014).
     * @returns This builder.
     */
    abort(): this {
        this.#request.transport = 'aborted';
        return this;
    }

    /**
     * Simulate a request-body timeout — the live adapter's `408`
     * `request_timeout` problem (HTT-REV-014).
     * @returns This builder.
     */
    timeout(): this {
        this.#request.transport = 'timeout';
        return this;
    }

    /**
     * Set request headers.
     * @param headers - Header map (lower-cased keys).
     * @returns This builder.
     */
    headers(headers: Record<string, string>): this {
        this.#request.headers = { ...this.#request.headers, ...headers };
        return this;
    }

    /**
     * Set the client socket address (the rate limiter's key).
     *
     * @param remoteAddress - The socket address to report.
     * @returns This builder.
     */
    remoteAddress(remoteAddress: string): this {
        this.#request.remoteAddress = remoteAddress;
        return this;
    }

    /**
     * Set cookies.
     * @param cookies - Cookie map.
     * @returns This builder.
     */
    cookies(cookies: Record<string, string>): this {
        this.#request.cookies = { ...this.#request.cookies, ...cookies };
        return this;
    }

    /**
     * Set session data.
     * @param session - Session map.
     * @returns This builder.
     */
    session(session: Record<string, unknown>): this {
        this.#request.session = { ...this.#request.session, ...session };
        return this;
    }

    /**
     * Dispatch the request through the pipeline.
     * @returns The mock result (status, headers, parsed body).
     */
    async exec(): Promise<MockResult> {
        return this.#mockHTTP.request(this.#request);
    }
}

/**
 * A socket-free mock MVC client for testing Ndigo server-side applications.
 *
 * Wraps a configured {@link NodeDispatcher} and dispatches mock requests
 * through it, capturing the resulting HTTP response in memory.
 *
 * @example
 * ```ts
 * import { MockHTTP, bootNodeApp } from '@ndigo/test';
 *
 * const app = bootNodeApp([]);
 * const mockHTTP = new MockHTTP(app);
 * const res = await mockHTTP.request({ method: 'POST', path: '/todos', body: { title: 'Buy milk' } });
 *
 * console.log(res.response.status); // 404 — no controller maps POST /todos
 *
 * app.close();
 * ```
 */
export class MockHTTP {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MockHTTP".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MockHTTP]"
     */
    get [Symbol.toStringTag](): string {
        return 'MockHTTP';
    }

    #dispatcher: NodeDispatcher;
    readonly #multipartLimits: Partial<MultipartLimits> | undefined;
    readonly #limits: ResolvedHTTPRequestLimits;
    readonly #cookies: CookieJar | null;

    /**
     * @param arg - (application dispatcher) - A configured node dispatcher, or an app with one.
     * @param init - Optional harness configuration. `multipartLimits` is
     * passed through to the multipart parser, mirroring
     * `NodeHTTPServerAdapterInit.multipart`; `limits` are the transport
     * request limits the live adapter enforces (HTT-REV-014); `cookies`
     * turns on the cookie jar (response `Set-Cookie` values are stored and
     * sent on later requests).
     */
    constructor(
        arg: NodeDispatcher | { dispatcher: NodeDispatcher },
        init: { multipartLimits?: Partial<MultipartLimits>; limits?: HTTPRequestLimits; cookies?: boolean } = {}
    ) {
        this.#dispatcher = typeof arg === 'object' && 'dispatcher' in arg ? arg.dispatcher : arg;
        this.#multipartLimits = init.multipartLimits;
        this.#limits = resolveHTTPRequestLimits(init.limits);
        this.#cookies = init.cookies ? new CookieJar() : null;
    }

    /**
     * The configured dispatcher.
     */
    get dispatcher(): NodeDispatcher {
        return this.#dispatcher;
    }

    /**
     * The cookie jar when enabled (`{ cookies: true }`), otherwise `null`.
     */
    get cookies(): CookieJar | null {
        return this.#cookies;
    }

    /**
     * Dispatch an arbitrary mock request.
     *
     * Replicates `NodeHTTPServerAdapter`'s request→dispatch contract so the
     * in-process behavior matches a real HTTP hit: an unmatched route yields
     * `404` JSON; a path whose handlers reject the method yields `405` with an
     * `Allow` header; a socket-only endpoint (`@socketMapping`) yields `404`;
     * an unmatched `OPTIONS` dispatches so interceptor-only concerns (CORS
     * preflight) can finalize, defaulting to `404` when none does; a
     * dispatcher error yields `500` JSON; an interceptor denial yields the
     * adapter's deterministic denial response (`401`/`403` problem document,
     * redirect `302` with `Location`, or an empty `<= 399` status).
     *
     * @param req - The request spec.
     * @returns The mock result.
     */
    async request(req: MockRequest): Promise<MockResult> {
        const { response, sink } = createMemoryResponse();
        // Jar cookies act as defaults; explicit per-request cookies win.
        const withJar =
            this.#cookies === null ? req : { ...req, cookies: { ...this.#cookies.toRecord(), ...req.cookies } };
        const prepared = buildRoute(withJar, sink);
        let multipart: NodeMultipartContext | undefined;

        try {
            // Transport-level failures the in-process harness cannot otherwise
            // reproduce (HTT-REV-014).
            if (req.transport === 'aborted') {
                throw new RequestLimitError(
                    ResponseStatuses.BAD_REQUEST,
                    ProblemTypes.requestAborted,
                    'Request aborted before completion'
                );
            }
            if (req.transport === 'timeout') {
                throw new RequestLimitError(
                    ResponseStatuses.REQUEST_TIMEOUT,
                    ProblemTypes.requestTimeout,
                    'Request body timed out'
                );
            }
            // Mirror NodeHTTPServerAdapter's transport limits (HTT-REV-014).
            this.#assertLimits(req);

            // Mirror NodeHTTPServerAdapter — stream raw multipart bytes through
            // busboy before dispatch and attach the parsed parts + text fields
            // so the @file() resolver sees real parts (a true byte-level
            // round-trip). Parse/limit errors land in the catch below and map
            // to the same problem responses the live adapter writes. The
            // already-folded header map is passed on so a canonical-case
            // `Content-Type` key still reaches busboy (HTT-REV-013).
            if (req.rawBody !== undefined) {
                const contentType = String(HTTPHeaders.CONTENT_TYPE.get(req.headers ?? {}) ?? '').toLowerCase();
                if (contentTypeBase(contentType) === MULTIPART_FORM_DATA) {
                    multipart = await parseMultipart(asIncoming(req.rawBody, prepared.request.headers), {
                        limits: this.#multipartLimits,
                    });
                    const nodeRequest = prepared.request;
                    nodeRequest.multipart = multipart;
                    nodeRequest.body = { ...nodeRequest.body, ...multipart.fields };
                } else {
                    // RUS-4: a non-multipart rawBody is parsed like a live
                    // body (JSON / urlencoded / raw) instead of being
                    // silently dropped.
                    const bytes = typeof req.rawBody === 'string' ? Buffer.from(req.rawBody, 'utf-8') : req.rawBody;
                    const nodeRequest = prepared.request;
                    nodeRequest.body = { ...nodeRequest.body, ...parseBodyRecord(contentType, bytes) };
                }
            }
            const chain = this.#dispatcher.getHandler(prepared.route);
            // The mapping strategy returns an empty execution chain (`handler: {}`)
            // when nothing matches — detect a real handler by its own keys.
            const noHandler = !chain?.handler || Object.keys(chain.handler).length === 0;
            // IN-5 parity with NodeHTTPServerAdapter.handleRequest: a
            // WebSocket-only endpoint (`@socketMapping`) reached over plain
            // HTTP is 404 — the path is not served by the HTTP pipeline.
            if (!noHandler && this.#hasSocketHandler(prepared.route)) {
                writeProblem(sink, {
                    type: ProblemTypes.notFound,
                    title: 'Not Found',
                    status: 404,
                    instance: prepared.route.path,
                });
                return toResult(prepared, response);
            }
            if (noHandler) {
                // RFC 9110 §15.5.6: a path whose handlers reject the request
                // method is 405 with an Allow header, not 404. Short-circuit
                // before dispatch: dispatching an unmatched route would fall
                // into the error path (a 500) instead of the correct status.
                const allowed = getMethodNotAllowed(prepared.route);
                if (allowed) {
                    writeProblem(
                        sink,
                        {
                            type: ProblemTypes.methodNotAllowed,
                            title: 'Method Not Allowed',
                            status: 405,
                            instance: prepared.route.path,
                        },
                        { Allow: allowed }
                    );
                    return toResult(prepared, response);
                }
                if (prepared.route.method !== 'OPTIONS') {
                    writeProblem(sink, {
                        type: ProblemTypes.notFound,
                        title: 'Not Found',
                        status: 404,
                        instance: prepared.route.path,
                    });
                    return toResult(prepared, response);
                }
                // OPTIONS is always allowable (RFC 9110 §9.3.7) and the
                // mapping's fallback chain carries interceptors even for
                // unmatched routes (CORS preflight), so dispatch it; the 404
                // default below applies only when nothing finalized it.
            }
            // Dispatch through the real pipeline; the handler writes to the sink.
            await this.#dispatcher.dispatch(prepared.route);
            // Mirror NodeHTTPServerAdapter.handleRequest: an interceptor denial
            // (auth guard, CSRF, CORS preflight) leaves no rendered view —
            // finalize the same deterministic denial response here too, instead
            // of returning the default empty 200. A response an interceptor
            // already ended (e.g. the CSRF guard's own problem document) is left
            // untouched, matching the adapter's ended-response skip.
            const denial = getInterceptorDenial(prepared.route);
            if (denial) {
                if (!response.completed) {
                    finalizeInterceptorDenial(sink, denial);
                }
            } else if (noHandler && !response.completed) {
                // Unmatched OPTIONS that no interceptor finalized: default 404,
                // exactly like the live adapter's post-dispatch fallback.
                writeProblem(sink, {
                    type: ProblemTypes.notFound,
                    title: 'Not Found',
                    status: 404,
                    instance: prepared.route.path,
                });
            } else if (!noHandler && !response.completed) {
                // Mirror NodeHTTPServerAdapter's getDispatchError handling: a
                // render-phase failure (e.g. NoViewFoundError, NotAcceptableError)
                // is recorded on the route, not thrown, and the live adapter
                // still writes its problem document. Finalize the same response
                // here instead of leaving an empty 200.
                const dispatchError = getDispatchError(prepared.route);
                if (dispatchError) {
                    finalizeDispatchError(sink, dispatchError);
                }
            }
        } catch (err: unknown) {
            if (!response.completed) {
                if (likeClientProblem(err)) {
                    // Mirror NodeHTTPServerAdapter.#writeErrorResponse — the
                    // error carries its own status, problem type, and detail.
                    writeProblem(sink, {
                        type: err.problemType,
                        ...(err.problemStatus.text === undefined ? {} : { title: err.problemStatus.text }),
                        status: err.problemStatus.code,
                        detail: err.message,
                    });
                } else if (err instanceof SyntaxError) {
                    // HTT-REV-012: the adapter maps a raw JSON `SyntaxError`
                    // from body parsing to the same 400 malformed-body problem,
                    // never a generic 500.
                    writeProblem(sink, {
                        type: ProblemTypes.malformedBody,
                        title: 'Bad Request',
                        status: 400,
                        detail: 'malformed_body',
                    });
                } else {
                    const message = toError(err).stack ?? toError(err).message;
                    logger.error('dispatch failure:', message);
                    writeProblem(sink, {
                        type: ProblemTypes.internalError,
                        title: 'Internal Server Error',
                        status: 500,
                    });
                }
            }
        } finally {
            // The jar follows every response, early returns included, so a
            // denial's Set-Cookie is not lost.
            const setCookie = response.headers['set-cookie'];
            if (this.#cookies && setCookie !== undefined) {
                for (const cookie of Array.isArray(setCookie) ? setCookie : [setCookie]) {
                    this.#cookies.absorb(cookie);
                }
            }
            // Mirror the live adapter — parsed multipart temp parts are
            // disposed once dispatch has finished (success or error).
            if (multipart) {
                await multipart.cleanup();
            }
        }

        return toResult(prepared, response);
    }

    /**
     * GET request builder.
     *
     * @param path - The path, e.g. `/todos`.
     * @returns A builder for the request.
     */
    get(path: string): MockHTTPRequestBuilder {
        return this.#method('GET', path);
    }

    /**
     * POST request builder.
     *
     * @param path - The path, e.g. `/todos`.
     * @returns A builder for the request.
     */
    post(path: string): MockHTTPRequestBuilder {
        return this.#method('POST', path);
    }

    /**
     * PUT request builder.
     *
     * @param path - The path, e.g. `/todos`.
     * @returns A builder for the request.
     */
    put(path: string): MockHTTPRequestBuilder {
        return this.#method('PUT', path);
    }

    /**
     * DELETE request builder.
     *
     * @param path - The path, e.g. `/todos`.
     * @returns A builder for the request.
     */
    delete(path: string): MockHTTPRequestBuilder {
        return this.#method('DELETE', path);
    }

    /**
     * PATCH request builder.
     *
     * @param path - The path, e.g. `/todos`.
     * @returns A builder for the request.
     */
    patch(path: string): MockHTTPRequestBuilder {
        return this.#method('PATCH', path);
    }

    /**
     * QUERY (RFC 9889) request builder.
     *
     * @param path - The path, e.g. `/todos`.
     * @returns A builder for the request.
     */
    query(path: string): MockHTTPRequestBuilder {
        return this.#method('QUERY', path);
    }

    #method(method: string, path: string): MockHTTPRequestBuilder {
        return new MockHTTPRequestBuilder(this, { method, path });
    }

    /**
     * Rejects a request that exceeds the transport limits the live adapter
     * enforces (HTT-REV-014): the `Cookie` header bounds (431) and the body
     * byte cap (413). Multipart bodies are bounded by their own parser limits
     * instead, matching `NodeHTTPServerAdapter`.
     *
     * @param req - The request spec to check.
     */
    #assertLimits(req: MockRequest): void {
        const cookieHeader = findHeader(req.headers, 'cookie');
        if (cookieHeader !== undefined) {
            if (Buffer.byteLength(cookieHeader, 'utf-8') > this.#limits.maxHeaderBytes) {
                throw new RequestLimitError(
                    ResponseStatuses.REQUEST_HEADER_FIELDS_TOO_LARGE,
                    ProblemTypes.headersTooLarge,
                    'Cookie header exceeds the configured limit'
                );
            }
            try {
                parseCookies(cookieHeader);
            } catch (error) {
                if (error instanceof RangeError) {
                    throw new RequestLimitError(
                        ResponseStatuses.REQUEST_HEADER_FIELDS_TOO_LARGE,
                        ProblemTypes.headersTooLarge,
                        'Cookie header exceeds the configured limit'
                    );
                }
                throw error;
            }
        }

        const contentType = String(HTTPHeaders.CONTENT_TYPE.get(req.headers ?? {}) ?? '').toLowerCase();
        if (contentTypeBase(contentType) === MULTIPART_FORM_DATA) {
            return;
        }
        const bodyBytes = requestBodyBytes(req);
        if (bodyBytes !== null && bodyBytes > this.#limits.maxBodyBytes) {
            throw new RequestLimitError(
                ResponseStatuses.PAYLOAD_TOO_LARGE,
                ProblemTypes.payloadTooLarge,
                'Request body exceeds the configured limit'
            );
        }
    }

    /**
     * IN-5 parity with `NodeHTTPServerAdapter`'s `#hasSocketHandler` probe: a
     * method-less mapping lookup tells a `@socketMapping`-only path (404 over
     * plain HTTP) from a real HTTP route. The adapter memoizes the probe per
     * static path; the mock re-probes per request — negligible for in-process
     * test dispatch.
     *
     * @param route - The matched request route.
     * @returns Whether the path resolves to a socket handler.
     */
    #hasSocketHandler(route: Route): boolean {
        const probe: Route = {
            length: 0,
            id: crypto.randomUUID(),
            path: route.path,
            raw: route.raw,
            data: {},
            params: null,
            attributes: {},
        };
        const chain = this.#dispatcher.getHandler(probe);
        // The chain's handler is a RouteHandlerMethod wrapping the controller
        // instance + the selected method name (same shape the adapter probes).
        const candidate = chain?.handler as { handler: object; method: string } | undefined;
        const controller = candidate?.handler;
        const methodName = candidate?.method;
        return (
            !!controller &&
            typeof methodName === 'string' &&
            isSocketMapping(Object.getPrototypeOf(controller), methodName)
        );
    }
}
