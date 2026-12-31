/**
 * Imperative server-push view: streams Server-Sent Events to the HTTP.
 */
import { MediaTypes, ServerSentEvent } from '@ndigo/core';
import type { ResponseHeaders } from '@ndigo/http';
import { getRequestSignal, Route } from '@ndigo/router';
import { type ProducerView, type RenderResult } from '@ndigo/view';
import { getNodeRequest, getNodeResponse } from './node-request';

const SSE_HEADERS: ResponseHeaders = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
};

/**
 * Options accepted by {@link ServerSentEventView}.
 *
 * @example
 * ```ts
 * const init: ServerSentEventViewInit = {
 *     headers: { 'X-Accel-Buffering': 'no' },
 *     eager: true,
 * };
 * ```
 */
export interface ServerSentEventViewInit {
    /**
     * Additional response headers merged over the SSE defaults (`Content-Type`,
     * `Cache-Control`); a same-name header replaces the default
     * case-insensitively (e.g. `X-Accel-Buffering: no` to disable proxy
     * buffering).
     */
    readonly headers?: ResponseHeaders;
    /**
     * External cancellation signal. Combined with the request signal the
     * platform attaches to the route (`requestSignalValue()` / the adapter's
     * disconnect signal): aborting either one closes the event source and ends
     * the stream promptly.
     */
    readonly signal?: AbortSignal;
    /**
     * Pull and encode the first event **before** returning the `200` headers.
     * A source that fails before its first event then rejects `renderTo` while
     * headers are still un-sent, so the dispatcher's error path renders a
     * non-200 problem document (use a client-classified error such as
     * `ApplicationError` with `502 Bad Gateway` for an upstream failure).
     * Defaults to `false`: headers flush immediately and the source is pulled
     * lazily, which is what long-lived push streams need.
     */
    readonly eager?: boolean;
}

/**
 * Normalizes a yielded item into the shared event envelope: `{ event, data }`
 * -shaped values pass through, anything else becomes an unnamed data event.
 * An `id` is preserved (numbers are stringified) so the frame can carry the
 * `id:` field that `Last-Event-ID` replay depends on.
 *
 * @param item - The item yielded by the event source.
 * @returns The normalized envelope.
 */
function normalize(item: unknown): ServerSentEvent {
    if (typeof item === 'object' && item !== null && 'data' in item) {
        const id =
            'id' in item && (typeof item.id === 'string' || typeof item.id === 'number') ? String(item.id) : undefined;
        return {
            ...(id !== undefined ? { id } : {}),
            event: 'event' in item && typeof item.event === 'string' ? item.event : 'message',
            data: item.data,
        };
    }
    return { event: 'message', data: item };
}

/** Renders one source item as a complete SSE frame. */
function frameOf(item: unknown): string {
    const { id, event, data } = normalize(item);
    return `${id !== undefined ? `id: ${id}\n` : ''}${event !== undefined ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`;
}

/** Merges extra headers over the SSE defaults, replacing names case-insensitively. */
function mergeHeaders(defaults: ResponseHeaders, extra: ResponseHeaders | undefined): ResponseHeaders {
    const merged: ResponseHeaders = { ...defaults };
    if (extra === undefined) return merged;
    const canonical = new Map<string, string>();
    for (const name of Object.keys(merged)) canonical.set(name.toLowerCase(), name);
    for (const [name, value] of Object.entries(extra)) {
        const existing = canonical.get(name.toLowerCase());
        if (existing !== undefined && existing !== name) delete merged[existing];
        merged[name] = value;
        canonical.set(name.toLowerCase(), name);
    }
    return merged;
}

/** An empty body stream for early-exit renders. */
async function* emptyStream(): AsyncGenerator<never> {
    // Intentionally yields nothing.
}

/**
 * A producing view that streams an async-iterable event source as
 * `text/event-stream`, one SSE frame per yielded value.
 *
 * The source is cancelled when the client disconnects (the request signal or
 * the response `close` event aborts the internal signal), and an optional
 * `eager: true` pulls the first event before committing the `200` status so a
 * pre-stream failure becomes a normal error response.
 *
 * @example
 * ```ts
 * import { IncomingMessage, ServerResponse } from 'node:http';
 * import { Socket } from 'node:net';
 * import { NODE_RESPONSE_ATTRIBUTE, ServerSentEventView } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const res = new ServerResponse(new IncomingMessage(new Socket()));
 * const route = new PathRoute('/events');
 * route.attributes[NODE_RESPONSE_ATTRIBUTE] = res;
 * const view = new ServerSentEventView(
 *     (async function* () {
 *         yield { id: '1', event: 'greeting', data: { text: 'hi' } };
 *     })(),
 *     { headers: { 'X-Accel-Buffering': 'no' } }
 * );
 * const { body } = await view.renderTo(null, route);
 *
 * let frame = '';
 * for await (const chunk of body as AsyncIterable<string>) frame += chunk;
 * console.log(frame); // 'id: 1\nevent: greeting\ndata: {"text":"hi"}\n\n'
 * ```
 */
export class ServerSentEventView implements ProducerView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ServerSentEventView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ServerSentEventView]"
     */
    get [Symbol.toStringTag](): string {
        return 'ServerSentEventView';
    }

    readonly #source: AsyncIterable<unknown>;
    readonly #init: ServerSentEventViewInit;

    /**
     * Number of frames written to the response. Observable (public) so
     * telemetry instrumentations can report streaming totals without hooks
     * in the hot write path.
     */
    frameCount = 0;

    /**
     * Set when the stream ends because the client disconnected (the write
     * failed, the response was destroyed, or the close event fired mid-stream).
     * Observable for telemetry.
     */
    clientDisconnected = false;

    /**
     * Creates a view for the given event source.
     *
     * @param source - The async iterable of events to push.
     * @param init - Optional custom headers, cancellation signal, and eager
     *   first-pull mode.
     */
    constructor(source: AsyncIterable<unknown>, init: ServerSentEventViewInit = {}) {
        if (typeof source[Symbol.asyncIterator] !== 'function') {
            throw new TypeError('ServerSentEventView requires an async-iterable event source.');
        }
        this.#source = source;
        this.#init = init;
    }

    /**
     * The media type of the streamed response.
     */
    mediaType = MediaTypes.TEXT_EVENT_STREAM;

    /**
     * Indicates if the view has been destroyed.
     */
    destroyed = false;

    /**
     * Destroys the view; renders after destruction produce an empty stream.
     */
    destroy(): void {
        this.destroyed = true;
    }

    /**
     * Produces the streaming SSE response.
     *
     * @param _model - The data model (unused).
     * @param route - The current route.
     * @returns The streaming render result.
     */
    async renderTo(_model: unknown, route: Route): Promise<RenderResult> {
        const res = getNodeResponse(route);
        const headers = mergeHeaders(SSE_HEADERS, this.#init.headers);
        const empty = (): RenderResult => ({ status: 200, headers, body: emptyStream() });

        if (this.destroyed || !res) {
            return empty();
        }
        if (res.destroyed) {
            this.clientDisconnected = true;
            return empty();
        }

        const controller = new AbortController();
        const externalSignals = [
            ...new Set(
                [this.#init.signal, getRequestSignal(route), getNodeRequest(route)?.signal].filter(
                    (signal): signal is AbortSignal => signal !== undefined
                )
            ),
        ];
        const signalListeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
        const cleanupSignals = (): void => {
            for (const { signal, listener } of signalListeners) {
                signal.removeEventListener('abort', listener);
            }
            signalListeners.length = 0;
        };
        const onClose = (): void => {
            this.clientDisconnected = true;
            if (!controller.signal.aborted) {
                controller.abort(new DOMException('client disconnected', 'AbortError'));
            }
        };
        const cleanup = (): void => {
            res.off('close', onClose);
            cleanupSignals();
        };
        for (const signal of externalSignals) {
            if (signal.aborted) {
                controller.abort(signal.reason);
                break;
            }
            const listener = (): void => controller.abort(signal.reason);
            signal.addEventListener('abort', listener, { once: true });
            signalListeners.push({ signal, listener });
        }
        res.on('close', onClose);

        if (controller.signal.aborted) {
            cleanup();
            return empty();
        }

        const aborted = new Promise<void>((resolve) => {
            if (controller.signal.aborted) {
                resolve();
                return;
            }
            controller.signal.addEventListener('abort', () => resolve(), { once: true });
        });

        const iterator = this.#source[Symbol.asyncIterator]();
        let sourceEnded = false;
        const closeSource = (): void => {
            if (sourceEnded) return;
            sourceEnded = true;
            if (typeof iterator.return !== 'function') return;
            try {
                // A pending next() on an async generator queues return(); do
                // not block the response on a source that never settles.
                void Promise.resolve(iterator.return()).catch(() => undefined);
            } catch {
                // A throwing return() must not escape the stream teardown.
            }
        };
        const next = async (): Promise<IteratorResult<unknown> | 'aborted'> => {
            if (controller.signal.aborted) return 'aborted';
            const pending = iterator.next();
            const outcome = await Promise.race([
                pending.then((result) => ({ kind: 'next' as const, result })),
                aborted.then(() => ({ kind: 'aborted' as const })),
            ]);
            if (outcome.kind === 'aborted') {
                // The raced next() may settle later; observe its rejection so
                // it never becomes an unhandled rejection.
                void pending.catch(() => undefined);
                return 'aborted';
            }
            return outcome.result;
        };

        let firstFrame: string | undefined;
        if (this.#init.eager === true) {
            try {
                const first = await next();
                if (first === 'aborted') {
                    closeSource();
                    cleanup();
                    return empty();
                }
                if (first.done) {
                    sourceEnded = true;
                    cleanup();
                    return empty();
                }
                firstFrame = frameOf(first.value);
            } catch (error) {
                // Pre-stream failure: renderTo rejects before headers are
                // committed, so the dispatcher writes a non-200 problem doc.
                closeSource();
                cleanup();
                throw error;
            }
        }

        const onFrame = (): void => {
            this.frameCount += 1;
        };
        const body = (async function* (): AsyncGenerator<string, void, void> {
            let completed = false;
            try {
                if (firstFrame !== undefined) {
                    yield firstFrame;
                    onFrame();
                }
                for (;;) {
                    // eslint-disable-next-line no-await-in-loop -- SSE frames are produced and written strictly in order
                    const result = await next();
                    if (result === 'aborted') {
                        return;
                    }
                    if (result.done) {
                        completed = true;
                        sourceEnded = true;
                        return;
                    }
                    yield frameOf(result.value);
                    onFrame();
                }
            } finally {
                if (!completed) closeSource();
                cleanup();
            }
        })();

        return { status: 200, headers, body };
    }
}
