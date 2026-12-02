/**
 * Imperative server-push view: streams Server-Sent Events to the HTTP.
 */
import { MediaTypes, ServerSentEvent } from '@ndigo/core';
import { Route } from '@ndigo/router';
import { type ProducerView, type RenderResult } from '@ndigo/view';
import { getNodeResponse } from './node-request';

const SSE_HEADERS: Record<string, string> = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
};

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

/**
 * A producing view that streams an async-iterable event source as
 * `text/event-stream`, one SSE frame per yielded value.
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
 * const view = new ServerSentEventView((async function* () { yield { id: '1', event: 'greeting', data: { text: 'hi' } }; })());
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

    /**
     * Number of frames written to the response. Observable (public) so
     * telemetry instrumentations can report streaming totals without hooks
     * in the hot write path.
     */
    frameCount = 0;

    /**
     * Set when the stream ends because the client disconnected (the write
     * failed or the response was destroyed mid-stream). Observable for
     * telemetry.
     */
    clientDisconnected = false;

    /**
     * Creates a view for the given event source.
     *
     * @param source - The async iterable of events to push.
     */
    constructor(source: AsyncIterable<unknown>) {
        if (typeof source[Symbol.asyncIterator] !== 'function') {
            throw new TypeError('ServerSentEventView requires an async-iterable event source.');
        }
        this.#source = source;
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

        if (this.destroyed || !res) {
            return { status: 200, headers: SSE_HEADERS, body: (async function* () {})() };
        }

        const source = this.#source;
        const aborted = () => res.destroyed;
        const onDisconnect = () => {
            this.clientDisconnected = true;
        };
        const onFrame = () => {
            this.frameCount += 1;
        };
        const onClose = (): void => {
            this.clientDisconnected = true;
        };
        res.on('close', onClose);

        return {
            status: 200,
            headers: SSE_HEADERS,
            body: (async function* () {
                try {
                    for await (const item of source) {
                        if (aborted()) {
                            onDisconnect();
                            return;
                        }
                        const { id, event, data } = normalize(item);
                        yield `${id !== undefined ? `id: ${id}\n` : ''}${event !== undefined ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`;
                        onFrame();
                    }
                } finally {
                    res.off('close', onClose);
                }
            })(),
        };
    }
}
