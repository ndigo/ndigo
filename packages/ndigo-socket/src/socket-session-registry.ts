/**
 * WebSocket session registry contract — tracks live connections and fan-out
 * (moved from `ndigo-dispatcher`, which re-exports it).
 */
import type { SocketSession } from './socket-session';
import { Constructable } from '@ndigo/core';
import { Aware, AsAware, likeAwareAnd, awareInjection } from '@ndigo/factory';
import { SOCKET_SESSION_REGISTRY } from './context-tokens';
import { like } from '@ndigo/util/types';

/**
 * Tracks live WebSocket sessions and broadcasts to them.
 *
 * Sessions auto-join the set keyed by their endpoint path
 * (`broadcast('/ws/room', …)` reaches every session upgraded at that path,
 * zero setup); finer grouping is available through named rooms via
 * {@link SocketSession.join}/{@link SocketSession.leave}.
 *
 * This is a **type-only contract**: the dispatcher's execution path never
 * references it. Implementations (e.g. the Node transport) are registered
 * as application-context entries; any service with the registry can push to
 * a room (scheduler → room, HTTP → room).
 *
 * @example
 * ```ts
 * const registry: SocketSessionRegistry = sessionRegistry;
 * registry.add(session);
 * ```
 */
export interface SocketSessionRegistry {
    /**
     * Sessions open at the given endpoint path (auto-join set, D5).
     *
     * @param path - The routing path (e.g. `/ws/room`).
     * @returns The matching open sessions.
     */
    sessions(path: string): readonly SocketSession[];

    /**
     * Number of open sessions at the given endpoint path.
     *
     * @param path - The routing path.
     * @returns The session count.
     */
    count(path: string): number;

    /**
     * Send a payload to every open session at the given endpoint path.
     *
     * Payload parity with `SocketSession.send`: strings are sent as text
     * frames; any other value is JSON-encoded. Best-effort fan-out —
     * sessions that close mid-broadcast are skipped and transport write
     * errors are tolerated.
     * Await transport acceptance when cross-node fan-out is configured;
     * backend failures reject. This does not acknowledge peer delivery.
     *
     * @param path - The routing path (e.g. `/ws/room`).
     * @param payload - The payload to send.
     *
     * @example
     * ```ts
     * await registry.broadcast('/ws/room', { type: 'notice', text: 'hello' });
     * ```
     */
    broadcast(path: string, payload: unknown): Promise<void>;

    /**
     * Send a payload to every session in the named room
     * (`session.join(room)` — D5).
     * Await acceptance; configured backend failures reject.
     *
     * @param room - The room name.
     * @param payload - The payload to send.
     *
     * @example
     * ```ts
     * await registry.broadcastTo('lobby', { type: 'notice', text: 'hello' });
     * ```
     */
    broadcastTo(room: string, payload: unknown): Promise<void>;

    /**
     * Add a session to a named room.
     *
     * @param session - The session to add.
     * @param room - The room name.
     */
    join(session: SocketSession, room: string): void;

    /**
     * Remove a session from a named room.
     *
     * @param session - The session to remove.
     * @param room - The room name.
     */
    leave(session: SocketSession, room: string): void;

    /**
     * Close every open session.
     *
     * @param code - Close status code (default `1001` going away).
     * @param reason - Human-readable close reason.
     */
    closeAll(code?: number, reason?: string): void;

    /**
     * Drop a session from the registry. Idempotent; called by the
     * transport when a connection closes (peer or server initiated).
     *
     * @param session - The session to remove.
     */
    remove(session: SocketSession): void;
}

/**
 * Marks an object that can receive a {@link SocketSessionRegistry}.
 *
 * @example
 * ```ts
 * const value = {} as SocketSessionRegistryAware;
 * ```
 */
export interface SocketSessionRegistryAware extends Aware {
    /**
     * Sets the socket session registry used by the receiver.
     *
     * @param socketSessionRegistry - The registry to attach.
     */
    setSocketSessionRegistry(socketSessionRegistry: SocketSessionRegistry): void;
}

/**
 * Mixes socket-session-registry awareness into a base class.
 *
 * @param superclass - Base class to extend.
 * @returns A subclass that can receive a socket session registry.
 */
export const AsSocketSessionRegistryAware = <T extends Constructable>(
    superclass: T
): Constructable<SocketSessionRegistryAware> & T => {
    // The declared binding rides the mixin the contract documents; the
    // marker's typed token keeps the injection compile-checked here.
    @awareInjection({ token: SOCKET_SESSION_REGISTRY, setter: 'setSocketSessionRegistry' })
    class SocketSessionRegistryAwareMixin extends AsAware(superclass) implements SocketSessionRegistryAware {
        socketSessionRegistry: SocketSessionRegistry | null = null;

        /**
         * Attaches a socket session registry to the instance.
         *
         * @param socketSessionRegistry - The registry to store.
         */
        setSocketSessionRegistry(socketSessionRegistry: SocketSessionRegistry): void {
            Reflect.defineProperty(this, 'socketSessionRegistry', {
                value: socketSessionRegistry,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    }
    return SocketSessionRegistryAwareMixin;
};

/**
 * Tests whether a value looks like socket-session-registry-aware state.
 *
 * @param value - The candidate value.
 * @returns Whether the value can receive a socket session registry.
 */
export const likeSocketSessionRegistryAware = likeAwareAnd(like({ setSocketSessionRegistry: Function })) as (
    value: unknown
) => value is SocketSessionRegistryAware;
