/**
 * Node WebSocket session registry — tracks live connections, rooms, broadcast.
 */
import type { SocketSession, SocketSessionRegistry } from '@ndigo/dispatcher';
import type { AsyncDestroyable } from '@ndigo/factory';
import type { WebSocket } from 'ws';
import { SocketFanoutConnection } from './_node-socket-fanout-connection';
import { serializeFanout, SocketFanoutDelivery, type SocketWirePayload } from './_node-socket-fanout-delivery';
import { SocketSessionHeartbeat } from './_node-socket-session-heartbeat';
import { SocketSessionIndex } from './_node-socket-session-index';
import { SocketSessionRooms } from './_node-socket-session-rooms';
import type {
    NodeSocketSessionRegistryOptions,
    SocketBackpressureEvent,
    SocketFanoutEvent,
} from './node-socket-session-registry-options';
import { assertCloseFrame } from './node-socket-session';

export type {
    NodeSocketSessionRegistryOptions,
    SocketBackpressureEvent,
    SocketBackpressurePolicy,
    SocketFanoutEvent,
} from './node-socket-session-registry-options';
export { resolveSocketRegistryOptions } from './node-socket-session-registry-options';

/**
 * Tracks live Node WebSocket sessions and fans out to them.
 *
 * Sessions are registered by the server adapter on connection and removed on
 * close. Every session auto-joins the set keyed by its endpoint path, so
 * `broadcast('/ws/room', …)` reaches all open sessions at that path with zero
 * setup; named rooms via `SocketSession.join`/`leave` provide finer grouping.
 * `NodeAutoConfiguration` registers it as a context entry, so any service
 * can inject it and push to a room.
 *
 * @example
 * ```ts
 * import { NodeSocketSessionRegistry } from '@ndigo/platform-node';
 *
 * const registry = new NodeSocketSessionRegistry({ heartbeatIntervalMs: null });
 * await registry.broadcast('/ws/chat', { hello: 'world' });
 *
 * console.log(registry.count('/ws/chat')); // 0
 * await registry.destroy();
 * ```
 */
export class NodeSocketSessionRegistry implements SocketSessionRegistry, AsyncDestroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NodeSocketSessionRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NodeSocketSessionRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'NodeSocketSessionRegistry';
    }

    readonly #index: SocketSessionIndex;
    readonly #rooms: SocketSessionRooms;
    readonly #heartbeat: SocketSessionHeartbeat;
    readonly #connection: SocketFanoutConnection;
    readonly #delivery: SocketFanoutDelivery;

    /**
     * Creates the registry.
     *
     * @param options - Heartbeat/backpressure knobs and clock.
     */
    constructor(options: NodeSocketSessionRegistryOptions = {}) {
        const now = options.now ?? Date.now;
        // `0` disables the heartbeat, matching `resolveSocketRegistryOptions`
        // (env `NDIGO_SOCKET_HEARTBEAT_INTERVAL_MS=0` → null). Treating 0 as
        // a real interval would spin a busy `setInterval(fn, 0)`; an
        // explicit `null` must also disable (not fall through `??` to the
        // default).
        this.#index = new SocketSessionIndex(now);
        this.#rooms = new SocketSessionRooms();
        this.#connection = new SocketFanoutConnection(options.fanout, (scope, key, body) => {
            this.#deliver(scope, key, body);
        });
        this.#heartbeat = new SocketSessionHeartbeat(this.#index, {
            intervalMs:
                options.heartbeatIntervalMs === 0 || options.heartbeatIntervalMs === null
                    ? null
                    : (options.heartbeatIntervalMs ?? 30_000),
            idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
            now,
            isClosed: () => this.#connection.isClosed,
        });
        this.#delivery = new SocketFanoutDelivery(this.#index, options.backpressure, options.onOverflow);
    }

    /**
     * Subscribe both registry scopes once. With a configured transport, callers
     * must await this before publishing. A failed connection rolls back partial
     * subscriptions and remains observable on subsequent connect calls.
     *
     * @returns A promise that resolves once connected.
     */
    connect(): Promise<void> {
        return this.#connection.connect();
    }

    /**
     * Release registry subscriptions and heartbeat, not the application-owned transport.
     *
     * @returns A promise that resolves once closed.
     */
    destroy(): Promise<void> {
        this.#heartbeat.stop();
        return this.#connection.destroy();
    }

    /**
     * Subscribe to backpressure decisions (close or drop) after construction —
     * the dynamic seam for telemetry that enables after the registry exists.
     *
     * @param observer - Invoked at each backpressure decision.
     * @returns An unsubscribe function.
     */
    addOverflowObserver(observer: (event: SocketBackpressureEvent) => void): () => void {
        return this.#delivery.addOverflowObserver(observer);
    }

    /**
     * Subscribe to fan-out events after the payload has been serialized —
     * the size seam for telemetry, without re-serializing to measure it.
     *
     * @param observer - Invoked once per fan-out.
     * @returns An unsubscribe function.
     */
    addFanoutObserver(observer: (event: SocketFanoutEvent) => void): () => void {
        return this.#delivery.addFanoutObserver(observer);
    }

    /**
     * Start tracking a session. Adapter hook: registers the transport for
     * heartbeat pings, attaches pong bookkeeping, and auto-joins the endpoint
     * path. Idempotent.
     *
     * @param session - The session to track.
     * @param path - The endpoint path the session was upgraded at.
     * @param transport - The underlying `ws` connection.
     */
    register(session: SocketSession, path: string, transport: WebSocket): void {
        if (this.#index.register(session, path, transport)) {
            this.#heartbeat.ensure();
        }
    }

    /**
     * Sessions open at the given endpoint path (auto-join set, D5).
     *
     * @param path - The routing path (e.g. `/ws/room`).
     * @returns The matching open sessions.
     */
    sessions(path: string): readonly SocketSession[] {
        return this.#index.sessions(path);
    }

    /**
     * Number of open sessions at the given endpoint path.
     *
     * @param path - The routing path.
     * @returns The session count.
     */
    count(path: string): number {
        return this.#index.count(path);
    }

    /**
     * Send a payload to every open session at the given endpoint path.
     *
     * Strings are sent as text frames, `Uint8Array`/`ArrayBuffer` as binary
     * frames, any other value is JSON-encoded — parity with
     * `SocketSession.send`. Best-effort: closed sessions are skipped and
     * transport write errors are tolerated. Serialized once per fan-out;
     * {@link addFanoutObserver} sees the wire size without re-serializing.
     *
     * @param path - The routing path (e.g. `/ws/room`).
     * @param payload - The payload to send.
     * @returns Transport acceptance followed by best-effort local delivery.
     */
    async broadcast(path: string, payload: unknown): Promise<void> {
        await this.#fanoutTo('path', path, payload);
    }

    /**
     * Send a payload to every session in the named room
     * (`session.join(room)`).
     *
     * @param room - The room name.
     * @param payload - The payload to send.
     * @returns Transport acceptance followed by best-effort local delivery.
     */
    async broadcastTo(room: string, payload: unknown): Promise<void> {
        await this.#fanoutTo('room', room, payload);
    }

    /**
     * Add a session to a named room.
     *
     * @param session - The session to add.
     * @param room - The room name — must be a non-empty string.
     */
    join(session: SocketSession, room: string): void {
        this.#rooms.join(session, room);
    }

    /**
     * Remove a session from a named room. Prunes empty rooms.
     *
     * @param session - The session to remove.
     * @param room - The room name — must be a non-empty string.
     */
    leave(session: SocketSession, room: string): void {
        this.#rooms.leave(session, room);
    }

    /**
     * Close every open session (default `1001` going away). Removal happens
     * through each connection's close event.
     *
     * Invalid close frames throw a `RangeError` before any session is
     * touched; the fan-out itself is best-effort — one session whose
     * transport rejects the close mid-handshake cannot abort the loop.
     *
     * @param code - Close status code (default `1001`).
     * @param reason - Human-readable close reason.
     */
    closeAll(code: number = 1001, reason: string = 'server shutting down'): void {
        assertCloseFrame(code, reason);
        for (const session of this.#index.keys()) {
            try {
                session.close(code, reason);
            } catch {
                // Best-effort: a session that refuses the close (e.g. its
                // transport is already CLOSING) must not abort the sweep.
            }
        }
    }

    /**
     * Drop a session from the registry. Idempotent; called by the
     * transport on connection close (peer or server initiated). Also stops
     * the heartbeat sweep when the last session goes away.
     *
     * @param session - The session to remove.
     * @param closeCode - WebSocket close status code when known. The
     *   registry does not consume it; it is the observability seam for
     *   wrappers (telemetry counters and span attributes).
     */
    remove(session: SocketSession, closeCode?: number): void {
        void closeCode;
        const path = this.#index.remove(session);
        if (path === undefined) {
            return;
        }
        this.#delivery.forget(session);
        this.#rooms.removeSession(session);
        this.#heartbeat.maybeStop();
    }

    /**
     * Stop the heartbeat sweep. Idempotent; called on server close so no
     * timers outlive the context (graceful shutdown).
     */
    stop(): void {
        this.#heartbeat.stop();
    }

    #deliver(scope: 'path' | 'room', key: string, wire: SocketWirePayload): void {
        this.#delivery.deliver(scope, key, this.#lookup(scope, key), wire);
    }

    #lookup(scope: 'path' | 'room', key: string): ReadonlySet<SocketSession> | undefined {
        return scope === 'path' ? this.#index.members(key) : this.#rooms.members(key);
    }

    async #fanoutTo(scope: 'path' | 'room', key: string, payload: unknown): Promise<void> {
        this.#connection.assertPublishing();
        if (!this.#connection.hasFanout && !this.#lookup(scope, key)) {
            return;
        }
        const wire = serializeFanout(payload);
        await this.#connection.publish(scope, key, wire);
        if (!this.#connection.isClosed) {
            this.#delivery.deliver(scope, key, this.#lookup(scope, key), wire);
        }
    }
}
