/**
 * OpenTelemetry instrumentation for the `@ndigo/socket` client.
 */
import { WebSocketClient, type SocketStatus } from '@ndigo/socket';
import { AbstractBaseInstrumentation, createLazyCounter } from '@ndigo/telemetry';

/**
 * Instrumentation for {@link WebSocketClient}: outbound message
 * and byte counters + exactly one counted `close()` per session (a close
 * that follows a terminal drop counts; the latched repeat does not), via
 * prototype patches.
 *
 * Status/reconnect metrics are **not** patchable (the client's status
 * signal lives on app-constructed instances) — wire
 * {@link countSocketClientStatus} into the `onStatusChange` option instead.
 * Outbound bytes are exact the same way: wire {@link countSocketClientBytes}
 * into `onSend` and this instrumentation's `send` wrap skips its own
 * estimation for that client (TEL-08).
 *
 * @example
 * ```ts
 * import { WebSocketClientInstrumentation } from '@ndigo/telemetry-web';
 *
 * const instrumentation = new WebSocketClientInstrumentation();
 * instrumentation.enable();
 *
 * console.log(instrumentation.instrumentationName); // '@ndigo/instrumentation-websocket-client'
 * console.log(Object.prototype.toString.call(instrumentation)); // '[object WebSocketClientInstrumentation]'
 *
 * instrumentation.disable();
 * ```
 */
export class WebSocketClientInstrumentation extends AbstractBaseInstrumentation {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "WebSocketClientInstrumentation".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object WebSocketClientInstrumentation]"
     */
    get [Symbol.toStringTag](): string {
        return 'WebSocketClientInstrumentation';
    }

    constructor() {
        super('websocket-client');
    }

    /**
     * Patches `WebSocketClient#send` and `#close` to count outbound messages,
     * estimated bytes (when `onSend` is unwired), and terminal closes.
     */
    enable(): void {
        // `InstrumentationBase` calls `enable()` from ITS constructor and on
        // every SDK `registerInstrumentations` — a second enable must not
        // re-wrap the already-wrapped methods (browser-platform `_wrap` is
        // plain shimmer.wrap: double-wrapping would double every counter and
        // leave the inner wrapper in place after a single `disable`). That
        // latch lives once in `AbstractBaseInstrumentation`; this body runs
        // exactly once per enable cycle.
        //
        // Counters are resolved lazily on first use, not at `enable()` time:
        // `InstrumentationBase` calls `enable()` in its constructor, before
        // any SDK has registered a global MeterProvider — an eager
        // `metrics.getMeter(...).createCounter(...)` would capture the
        // NoopMeter and silently drop every datapoint. The first wrapped
        // call runs after SDK init, so the global meter is real by then.
        const counter = createLazyCounter();

        this._wrap(WebSocketClient.prototype, 'send', (original) => {
            // The compiler cannot model this runtime-guaranteed shape; the assertion is confined here.
            const send = original as unknown as (this: unknown, data: unknown) => unknown;
            return function (this: unknown, data: unknown): void {
                send.apply(this, [data]);
                counter('ndigo.socket.client.messages.sent');
                // Exact wire sizes flow through the client's `onSend` seam
                // (`countSocketClientBytes`); estimating the payload here as
                // well would double-count the bytes that seam reports
                // (TEL-08). Unwired clients keep the v2 fallback estimate.
                if ((this as WebSocketClient).onSendWired) return;
                counter('ndigo.socket.client.messages.bytes', undefined, payloadBytes(data));
            };
        });

        this._wrap(WebSocketClient.prototype, 'close', (original) => {
            return function (this: unknown, code?: number, reason?: string): void {
                // One terminal close per session. close() latches on the
                // client, so the repeat calls a defensive teardown makes are
                // no-ops that must not inflate the metric — but the first
                // call after an unexpected terminal drop *is* the session's
                // terminal close and must count, even though the status
                // signal already reads `closed`. Both cases leave the status
                // `closed`, so the status alone cannot separate them; the
                // per-client latch below does (the server instrumentation
                // likewise counts only real removals).
                const client = this as WebSocketClient;
                if (!COUNTED_CLOSES.has(client)) {
                    COUNTED_CLOSES.add(client);
                    counter('ndigo.socket.client.closes', { 'socket.close_code': code ?? 1000 });
                }
                return original.apply(this, [code, reason]);
            };
        });
    }

    /**
     * Restores the original `send` and `close` methods.
     */
    disable(): void {
        this._unwrap(WebSocketClient.prototype, 'send');
        this._unwrap(WebSocketClient.prototype, 'close');
    }
}

/**
 * Clients whose terminal close has already been counted. `close()` latches
 * on the client (a second call is a no-op) and the public surface exposes
 * no latch state, so the status signal cannot tell a latched repeat — the
 * status is already `closed` because a deliberate close ran — from the
 * real close a client issues after an unexpected drop. Recording the
 * first counted call puts every session in exactly one terminal bucket.
 */
const COUNTED_CLOSES = new WeakSet<WebSocketClient>();

/**
 * Status-transition metric wiring for a `WebSocketClient` — use as the
 * client's `onStatusChange` option (constructor-injected seam; the client
 * is app-constructed, so prototype patches cannot see its signal).
 *
 * Counts `ndigo.socket.client.{connecting,opened,reconnecting,closed}`
 * transitions with a `socket.status` attribute — reconnects are the
 * network-instability signal of interest.
 *
 * @example
 * ```ts
 * const count = countSocketClientStatus();
 * const chat = new WebSocketClient(url, { onStatusChange: count });
 * ```
 *
 * @returns An `onStatusChange` observer.
 */
export function countSocketClientStatus(): (status: SocketStatus) => void {
    // Lazy per-status counters (shared helper): the factory may run before
    // `configureBrowserTelemetry` registers the global MeterProvider, so an
    // eager `createCounter` would capture the NoopMeter and drop every
    // datapoint. Instruments resolve on first observation.
    const counter = createLazyCounter();
    const NAME: Record<SocketStatus, string> = {
        connecting: 'ndigo.socket.client.connecting',
        open: 'ndigo.socket.client.opened',
        reconnecting: 'ndigo.socket.client.reconnecting',
        closed: 'ndigo.socket.client.closed',
    };
    return (status: SocketStatus): void => {
        counter(NAME[status], { 'socket.status': status });
    };
}

/**
 * Exact outbound-byte wiring for a `WebSocketClient` — use as the client's
 * `onSend` option (constructor-injected; the client reports the actual bytes
 * written to the transport, buffered flushes and retried writes included).
 *
 * While wired, {@link WebSocketClientInstrumentation}'s `send` wrap skips its
 * own payload estimation for that client (TEL-08), so `ndigo.socket.client.messages.bytes` counts each wire write exactly once — no re-serialized
 * estimation, no double count.
 *
 * @example
 * ```ts
 * const chat = new WebSocketClient(url, { onSend: countSocketClientBytes() });
 * ```
 *
 * @returns An `onSend` observer feeding `ndigo.socket.client.messages.bytes`.
 */
export function countSocketClientBytes(): (bytes: number) => void {
    // Lazy counter (shared helper) — same rationale as the status factory:
    // instruments resolve on first observation, after SDK init.
    const counter = createLazyCounter();
    return (bytes: number): void => {
        counter('ndigo.socket.client.messages.bytes', undefined, bytes);
    };
}

const ENCODER = new TextEncoder();

/**
 * Payload size in bytes for the outbound byte counter: strings by UTF-8
 * length, `ArrayBuffer`/array-buffer views by `byteLength` (binary frames),
 * anything else JSON-encoded. TextEncoder is the isomorphic byte counter
 * (browser + Node).
 *
 * Binary is checked before the JSON fallback: `JSON.stringify` of an
 * `ArrayBuffer` is `'{}'` (2 bytes) and of a `Uint8Array` is an object of
 * index keys, either of which misreports the frame a binary send puts on
 * the wire.
 *
 * @param payload - The outbound payload.
 * @returns The payload's byte length.
 */
function payloadBytes(payload: unknown): number {
    if (typeof payload === 'string') {
        return ENCODER.encode(payload).length;
    }
    if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) {
        return payload.byteLength;
    }
    return ENCODER.encode(JSON.stringify(payload) ?? '').length;
}
