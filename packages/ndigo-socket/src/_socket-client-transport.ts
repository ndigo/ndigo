/**
 * Transport-level shared bits for the WebSocket client (the byte-size
 * encoder and the default transport factory). The default reconnect policy
 * lives in `socket-client-types`.
 */
import type { SocketTransport } from './socket-client-types.js';

/** Shared encoder for the outbound byte-size observer (module-level, reused). */
export const TEXT_ENCODER = new TextEncoder();

/**
 * Default transport: the WHATWG global. The cast is deliberate — the
 * global's full surface is wider than the documented `SocketTransport`
 * subset the client touches (browser and Node ≥24 both implement it).
 */
export function defaultTransportFactory(url: string): SocketTransport {
    // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
    return new WebSocket(url) as unknown as SocketTransport;
}
