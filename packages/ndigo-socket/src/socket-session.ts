/**
 * WebSocket session contract — the handler's view of a live connection
 * (moved from `ndigo-dispatcher`, which re-exports these for `@socketMapping`
 * handler signatures).
 */
/**
 * Request sources captured from the upgrade request — the same vocabulary
 * HTTP handlers use (`query`/`headers`/`cookies`), so WebSocket handlers can
 * read and validate them (e.g. `z.email().parse(session.query.user)`).
 *
 * @example
 * ```ts
 * const value = {} as SocketRequestSources;
 * ```
 */
export interface SocketRequestSources {
    /** Query parameters from the upgrade URL. */
    query: Record<string, string | string[]>;
    /** Headers from the upgrade request (lower-cased names). */
    headers: Record<string, string | string[] | undefined>;
    /** Cookies from the upgrade request. */
    cookies: Record<string, string>;
}

/**
 * A live WebSocket connection as seen by a socket handler.
 *
 * @example
 * ```ts
 * const session: SocketSession = socketSession;
 * await session.send('hello');
 * ```
 */
export interface SocketSession {
    /** The request path the socket was upgraded from (e.g. `/chat/room`). */
    readonly path: string;

    /**
     * Reserved: always `{}` on the Node adapter. `@parameters` extractors
     * (query/path/header values, validated with Zod as usual) are passed to
     * the handler as positional arguments in signature order, not stored
     * here.
     */
    readonly params: Record<string, unknown>;

    /**
     * Query parameters from the upgrade request URL
     * (`ws://host/room?room=abc&raw=1` → `{ room: 'abc', raw: '1' }`).
     * Repeated parameters are arrays, matching the HTTP path.
     */
    readonly query: Record<string, string | string[]>;

    /**
     * Headers from the upgrade request (lower-cased names).
     */
    readonly headers: Record<string, string | string[] | undefined>;

    /**
     * Cookies from the upgrade request's `Cookie` header.
     */
    readonly cookies: Record<string, string>;

    /**
     * Inbound messages from the peer, as an async iterable.
     *
     * Each value is the message payload: **a string for text frames, a
     * `Uint8Array` for binary frames** (binary payloads surface
     * byte-exact; handlers that expect text decode explicitly, e.g.
     * `new TextDecoder().decode(bytes)`). The stream completes when the
     * peer closes the connection.
     */
    readonly messages: AsyncIterable<unknown>;

    /**
     * An async iterable that completes when the socket has closed, with the
     * close code (e.g. `1000` normal).
     */
    readonly closed: AsyncIterable<number>;

    /** `true` once the peer (or server) has closed the connection. */
    readonly isClosed: boolean;

    /**
     * Per-connection state bag (Micronaut/Jakarta
     * parity). Any value may be stored; the bag lives as long as the
     * session and is never shared with other sessions.
     */
    readonly attributes: Record<string, unknown>;

    /**
     * Send a message to the peer. Text strings are sent as text frames; any
     * other value is JSON-encoded before sending.
     *
     * @param data - The payload to send.
     */
    send(data: unknown): void;

    /**
     * Close the connection.
     *
     * @param code - Close status code (default `1000` normal; `1008` policy,
     *   `1011` server error, …).
     * @param reason - Human-readable close reason.
     *
     * (Not `Closeable` — the parameters are per-session wire state, not a
     * lifecycle hook.)
     */
    close(code?: number, reason?: string): void;

    /**
     * Join a named room. Membership is registry-backed: other
     * sessions (or any service with the registry) can reach this session
     * via `broadcastTo(room, …)`. No-op once the session is closed.
     *
     * @param room - The room name.
     */
    join(room: string): void;

    /**
     * Leave a named room. No-op once the session is closed (or if the
     * session never joined).
     *
     * @param room - The room name.
     */
    leave(room: string): void;
}
