/**
 * The public transport seam: a WHATWG `WebSocket` wrapped as the
 * `SocketTransport` subset `WebSocketClient` drives.
 */
import { IllegalStateError } from '@ndigo/core';
import type { SocketTransport } from './socket-client-types.js';

/**
 * Options for {@link createWebSocketTransport}.
 *
 * @example
 * ```ts
 * const init: WebSocketTransportInit = { headers: { cookie: '__Host-ndigo-session=abc' } };
 * ```
 */
export interface WebSocketTransportInit {
    /** Subprotocols offered on the upgrade (e.g. `['v1.chat']`). */
    protocols?: string | string[];
    /**
     * Extra upgrade headers — **Node ≥24 (undici) only**: the WHATWG browser
     * `WebSocket` cannot set headers (cookies ride the browser cookie jar).
     * The Node transport seam for a session cookie or an authorization
     * header; on a browser this throws an `IllegalStateError`.
     */
    headers?: Record<string, string>;
}

/**
 * Creates the default transport: the WHATWG `WebSocket` global (browser and
 * Node ≥24 both implement it).
 *
 * The wrapper exists because the DOM `WebSocket`'s own event-handler types
 * are narrower than the structural `SocketTransport` subset the client
 * touches (`onopen` expects `Event`, the subset accepts anything) — a bare
 * `new WebSocket(url)` does not assign to `SocketTransport` without a cast,
 * so the cast lives here, at the one boundary that owns it.
 *
 * @param url - The endpoint URL (e.g. `wss://host/ws/chat`).
 * @param init - Optional subprotocols and Node-only upgrade headers.
 * @returns The transport for `WebSocketClient`'s `transportFactory` default.
 * @throws `IllegalStateError` when `headers` is requested on a runtime whose
 *   WebSocket cannot carry them (a browser).
 *
 * @example
 * ```ts
 * import { createWebSocketTransport, WebSocketClient } from '@ndigo/socket';
 *
 * const token = 'session-token';
 * // `transportFactory` defaults to exactly this — override it for tests:
 * const client = new WebSocketClient('wss://host/ws/chat', {
 *     transportFactory: (url) => createWebSocketTransport(url),
 * });
 *
 * // Node tests carrying a session cookie:
 * const authed = new WebSocketClient('wss://host/ws/chat', {
 *     transportFactory: (url) =>
 *         createWebSocketTransport(url, { headers: { cookie: `__Host-ndigo-session=${token}` } }),
 * });
 * ```
 */
export function createWebSocketTransport(url: string, init: WebSocketTransportInit = {}): SocketTransport {
    if (init.headers !== undefined) {
        try {
            // undici's WHATWG WebSocket accepts an options object in the
            // protocols slot: `{ protocols?, headers?, dispatcher? }`.
            return new WebSocket(url, {
                protocols: init.protocols,
                headers: init.headers,
            } as unknown as string[]) as unknown as SocketTransport;
        } catch (error) {
            if (error instanceof TypeError) {
                throw new IllegalStateError(
                    'createWebSocketTransport: custom upgrade headers are Node-only — a browser WebSocket cannot set headers (cookies ride the browser cookie jar).',
                    { cause: error }
                );
            }
            throw error;
        }
    }
    // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
    return new WebSocket(url, init.protocols) as unknown as SocketTransport;
}
