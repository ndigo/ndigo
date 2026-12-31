/**
 * Bridges agent stream events onto the existing SSE write path. The yielded
 * envelopes are exactly what `ServerSentEventView` consumes and what
 * `parseServerSentEvents` returns on the client.
 */
import { toAIStreamErrorEvent, type AIStreamEvent } from './agent';

/**
 * One SSE frame produced from an {@link AIStreamEvent}.
 *
 * @example
 * ```ts
 * const value = {} as AIServerSentEvent;
 * ```
 */
export interface AIServerSentEvent {
    /** The SSE `event:` name (`text-delta`, `tool-call`, `tool-result`, `error`, `finish`). */
    readonly event: string;
    /** The JSON-serializable event payload. */
    readonly data: AIStreamEvent;
}

/**
 * Maps agent events to `ServerSentEventView` frames. A mid-stream failure
 * raised by the source (after at least one frame was emitted) becomes a
 * terminal `error` frame using {@link toAIStreamErrorEvent}; a failure before
 * the first frame is rethrown so an eager view can render a non-200 problem
 * document.
 *
 * @param events - The agent stream events.
 * @returns An async iterable of SSE envelopes.
 *
 * @example
 * ```ts
 * return new ServerSentEventView(toServerSentEvents(agent.stream(request)));
 * ```
 */
export async function* toServerSentEvents(events: AsyncIterable<AIStreamEvent>): AsyncGenerator<AIServerSentEvent> {
    let started = false;
    let sawError = false;
    try {
        for await (const event of events) {
            started = true;
            if (event.type === 'error') sawError = true;
            yield { event: event.type, data: event };
        }
    } catch (error) {
        if (!started) throw error;
        if (!sawError) yield { event: 'error', data: toAIStreamErrorEvent(error) };
    }
}
