/**
 * Ndigo Socket — isomorphic WebSocket domain.
 *
 * Owns the socket contracts (`SocketSession`, `SocketSessionRegistry` —
 * moved from `ndigo-dispatcher`, which re-exports them for handler
 * signatures) and the client story: `SocketClient`/`WebSocketClient` on
 * the WHATWG `WebSocket` global, with signal-based status and reconnect.
 *
 * @example
 * ```ts
 * import { InMemoryQueueMessageStore, STOMPBroker } from '@ndigo/socket';
 *
 * const store = new InMemoryQueueMessageStore({ maxMessagesPerDestination: 10 });
 * const broker = new STOMPBroker({ queueStore: store });
 * await broker.connect();
 *
 * const stored = await broker.publish('/queue/jobs', 'job-1');
 *
 * console.log(stored?.body); // 'job-1'
 * console.log(await store.has('/queue/jobs')); // true
 * await broker.close();
 * ```
 */
export * from './socket-session';
export * from './socket-session-registry';
export * from './context-tokens';
export * from './socket-client';
export * from './socket-transport';
export * from './stomp-frame';
export * from './stomp-broker';
export * from './stomp-client';
export * from './message-store';
export { AsyncReader } from './async-reader';
export * from './socket-fanout';
