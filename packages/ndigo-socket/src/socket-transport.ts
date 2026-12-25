/**
 * The public transport seam: a WHATWG `WebSocket` wrapped as the
 * `SocketTransport` subset `WebSocketClient` drives.
 */
import type { SocketTransport } from './socket-client-types.js';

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
 * @returns The transport for `WebSocketClient`'s `transportFactory` default.
 *
 * @example
 * ```ts
 * import { createWebSocketTransport, WebSocketClient } from '@ndigo/socket';
 *
 * // `transportFactory` defaults to exactly this — override it for tests:
 * const client = new WebSocketClient('wss://host/ws/chat', {
 *     transportFactory: (url) => createWebSocketTransport(url),
 * });
 * ```
 */
export function createWebSocketTransport(url: string): SocketTransport {
    // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
    return new WebSocket(url) as unknown as SocketTransport;
}
