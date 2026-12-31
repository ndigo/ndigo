/**
 * Public WebSocket client contracts.
 */
import type { Signal } from '@ndigo/signals';

export type SocketStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

/**
 * The transport close event, reduced to the facts an app decides on: the
 * WHATWG close code, reason, and whether the handshake completed cleanly.
 *
 * @example
 * ```ts
 * const value = {} as SocketCloseInfo;
 * ```
 */
export interface SocketCloseInfo {
    /** Close status code (e.g. `1008` policy violation, `1006` abnormal drop). */
    readonly code: number;
    /** Human-readable close reason, when the peer sent one. */
    readonly reason: string;
    /** Whether the close handshake completed cleanly. */
    readonly wasClean: boolean;
}

/**
 * The structural WHATWG `WebSocket` subset the client depends on.
 *
 * `WebSocketClient` never touches transports outside this surface, which is
 * exactly what browsers and Node ≥24 both implement — and what the unit
 * transport doubles implement.
 *
 * @example
 * ```ts
 * import { createWebSocketTransport, type SocketTransport } from '@ndigo/socket';
 *
 * const transport: SocketTransport = createWebSocketTransport('ws://localhost:8080/ws');
 * ```
 */
export interface SocketTransport {
    /** Binary frame delivery mode. Defaults to `'arraybuffer'` in the client. */
    binaryType?: 'blob' | 'arraybuffer';
    /** Called when the connection opens. */
    onopen: ((event: unknown) => void) | null;
    /** Called for each inbound frame. */
    onmessage: ((event: { data: unknown }) => void) | null;
    /** Called when the connection closes. */
    onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null;
    /** Called on transport errors. */
    onerror: ((event: unknown) => void) | null;
    /**
     * Send a text (or binary) frame.
     *
     * @param data - The frame payload.
     */
    send(data: string | ArrayBuffer): void;
    /**
     * Initiate (or coerce) a close handshake.
     *
     * @param code - Close status code (default `1000` normal).
     * @param reason - Human-readable close reason.
     */
    close(code?: number, reason?: string): void;
}

/**
 * Exponential backoff policy for unexpected-close reconnects.
 *
 * Every field is optional: the client sanitizes each field against the
 * documented default ({@link DEFAULT_RECONNECT}), so a partial policy —
 * runtime-constructed or hand-tuned — is valid.
 *
 * @example
 * ```ts
 * import type { ReconnectPolicy } from '@ndigo/socket';
 *
 * const policy: ReconnectPolicy = { maxMs: 10_000 }; // baseMs/jitter default
 * ```
 */
export interface ReconnectPolicy {
    /** First delay in ms (default `1000`). */
    baseMs?: number;
    /** Delay ceiling in ms (default `30_000`). */
    maxMs?: number;
    /** Random jitter fraction, `0`–`1` (default `0.2` = ±20%). */
    jitter?: number;
}

/**
 * The default reconnect policy: `baseMs` `1000`, `maxMs` `30_000`, jitter
 * `0.2`. Exported so apps seed or compose their own policy from the same
 * numbers the client uses for omitted fields.
 *
 * @example
 * ```ts
 * import { DEFAULT_RECONNECT, type ReconnectPolicy } from '@ndigo/socket';
 *
 * const policy: ReconnectPolicy = { ...DEFAULT_RECONNECT, maxMs: 10_000 };
 * ```
 */
export const DEFAULT_RECONNECT: Required<ReconnectPolicy> = Object.freeze({
    baseMs: 1_000,
    maxMs: 30_000,
    jitter: 0.2,
});

/**
 * Environment wiring for an immediate retry (e.g. the browser `online`
 * event — `ndigo-platform-web` provides an implementation).
 *
 * @example
 * ```ts
 * const value = {} as ReconnectTrigger;
 * ```
 */
export interface ReconnectTrigger {
    /**
     * Subscribe to connection-relevant changes (online events, …).
     *
     * @param listener - Invoked when the environment state changes; the
     *   client reconnects immediately if it is currently reconnecting.
     * @returns An unsubscribe function.
     */
    onChange(listener: () => void): () => void;
}

/**
 * Options for `WebSocketClient`.
 *
 * @example
 * ```ts
 * const options: WebSocketClientInit = { url: 'ws://localhost:8080/ws' };
 * ```
 */
export interface WebSocketClientInit {
    /**
     * Reconnect policy. `null` disables auto-reconnect (an unexpected
     * close ends in `closed`). Omit for the default policy.
     */
    reconnect?: ReconnectPolicy | null;
    /**
     * Opt-in bounded outbound queue for messages sent while not `open`
     * (connecting/reconnecting). Overflow drops the **oldest** message.
     * Default: no queue — messages sent while disconnected are dropped.
     */
    bufferWhileDisconnected?: { maxMessages: number };
    /**
     * Opt-in bound on the inbound `messages` stream. A consumer that stops
     * draining (hidden tab, throttled render) otherwise lets the inbound
     * queue grow without limit while the transport keeps delivering. On
     * overflow the **newest** frame is dropped and the reader enters a
     * drop-all state (mirrors the server's overflow posture) — the stream
     * keeps draining what was queued. Default: unbounded.
     */
    maxInboundMessages?: number;
    /** Immediate-retry wiring; `null` disables. */
    reconnectTrigger?: ReconnectTrigger | null;
    /**
     * Status-transition observer: invoked on every state change
     * (`connecting | open | reconnecting | closed`), never on construction
     * and not twice for the same state — the telemetry seam for status and
     * reconnect metrics (constructor-injected like `reconnectTrigger`).
     */
    onStatusChange?: (status: SocketStatus) => void;
    /**
     * Outbound-size observer: invoked with the UTF-8 byte length of every
     * payload actually written to the transport (direct sends and buffered
     * flushes alike, never for queued/dropped payloads) — the byte-counter
     * seam for telemetry, which would otherwise re-serialize each payload.
     * Constructor-injected like `onStatusChange`; a throw is isolated.
     */
    onSend?: (bytes: number) => void;
    /**
     * Close observer: invoked for every transport close — peer-initiated or
     * deliberate — with the close code and reason (`1008` policy refusal,
     * `1006` abnormal drop, …). Constructor-injected like `onStatusChange`;
     * a throw is isolated and never wedges the state machine.
     */
    onClose?: (close: SocketCloseInfo) => void;
    /**
     * Terminal-close selector: consulted on every unexpected (non-deliberate)
     * close. Return `false` to stop reconnecting — the client goes straight
     * to terminal `closed` and completes the message stream. Omitted: every
     * unexpected close reconnects while a reconnect policy is set. The
     * terminal-refusal pattern:
     * `shouldReconnect: (close) => close.code !== 1008`.
     */
    shouldReconnect?: (close: SocketCloseInfo) => boolean;
    /**
     * Transport factory for tests and non-standard runtimes. Defaults to
     * `createWebSocketTransport` — the WHATWG `WebSocket` global
     * (browser + Node ≥24); pass `{ headers }` for Node-only upgrade
     * headers (a session cookie).
     */
    transportFactory?: (url: string) => SocketTransport;
}

/**
 * The client contract — what handlers, views, and services consume.
 *
 * @example
 * ```ts
 * const client: SocketClient = new SocketClient('ws://localhost:8080/ws');
 * await client.connect();
 * ```
 */
export interface SocketClient {
    /** The endpoint URL the client connects to. */
    readonly url: string;
    /** Reactive connection state (`@ndigo/signals` signal). */
    readonly status: Signal<SocketStatus>;
    /**
     * Inbound messages as an async iterable. Text frames arrive as
     * strings; binary frames as `ArrayBuffer`s. The stream completes only
     * on a **deliberate** close — unexpected drops pause, then continue
     * after reconnect.
     */
    readonly messages: AsyncIterable<unknown>;
    /**
     * Send: strings as text frames, anything else JSON-encoded. Sent while
     * disconnected: queued (when `bufferWhileDisconnected` is set, overflow
     * drops oldest) or dropped silently.
     *
     * @param data - The payload to send.
     */
    send(data: unknown): void;
    /**
     * Deliberate close — never triggers a reconnect.
     *
     * @param code - Close status code (default `1000` normal).
     * @param reason - Human-readable close reason.
     */
    close(code?: number, reason?: string): void;
    /**
     * Whether the client reports exact wire sizes through the `onSend`
     * observer (TEL-08). Telemetry reads this to skip its own payload
     * estimation for wired clients — counting both would double the byte
     * metric.
     */
    readonly onSendWired: boolean;
}
