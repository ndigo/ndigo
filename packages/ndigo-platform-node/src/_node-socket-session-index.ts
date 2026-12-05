/**
 * Session index for the Node WebSocket session registry — sessions, endpoint
 * paths, transports, and liveness timestamps.
 */
import type { SocketSession } from '@ndigo/dispatcher';
import type { WebSocket } from 'ws';

/**
 * Tracks registered sessions by endpoint path and keeps the transport and
 * liveness bookkeeping that the heartbeat and delivery layers read.
 *
 * The registry owns one index for its lifetime; membership changes and the
 * pong/message liveness listeners live here so the public class only wires
 * the layers together.
 */
export class SocketSessionIndex {
    readonly #now: () => number;
    readonly #sessions: Map<SocketSession, string> = new Map();
    /** Auto-join path index: path → sessions (mirror of `#sessions`, O(n)→O(set-size)). */
    readonly #paths: Map<string, Set<SocketSession>> = new Map();
    readonly #transports: WeakMap<SocketSession, WebSocket> = new WeakMap();
    readonly #lastSeen: WeakMap<SocketSession, number> = new WeakMap();

    /**
     * Creates the index.
     *
     * @param now - Clock used for liveness timestamps.
     */
    constructor(now: () => number) {
        this.#now = now;
    }

    /** Number of tracked sessions. */
    get size(): number {
        return this.#sessions.size;
    }

    /**
     * Iterates the tracked sessions (live view; callers may remove while
     * iterating, as `closeAll` and the heartbeat sweep do).
     */
    keys(): IterableIterator<SocketSession> {
        return this.#sessions.keys();
    }

    /**
     * Sessions open at the given endpoint path (live membership set).
     *
     * @param path - The routing path.
     * @returns The matching sessions, or `undefined` when none are open.
     */
    members(path: string): ReadonlySet<SocketSession> | undefined {
        return this.#paths.get(path);
    }

    /**
     * Session snapshot at the given endpoint path.
     *
     * @param path - The routing path.
     * @returns A copy of the matching open sessions.
     */
    sessions(path: string): readonly SocketSession[] {
        return [...(this.#paths.get(path) ?? [])];
    }

    /**
     * Number of open sessions at the given endpoint path.
     *
     * @param path - The routing path.
     * @returns The session count.
     */
    count(path: string): number {
        return this.#paths.get(path)?.size ?? 0;
    }

    /**
     * The endpoint path a session was registered at.
     *
     * @param session - The session to look up.
     * @returns The path, or `undefined` when the session is not tracked.
     */
    pathOf(session: SocketSession): string | undefined {
        return this.#sessions.get(session);
    }

    /**
     * The transport registered for a session.
     *
     * @param session - The session to look up.
     * @returns The transport, or `undefined` when the session is not tracked.
     */
    transportOf(session: SocketSession): WebSocket | undefined {
        return this.#transports.get(session);
    }

    /**
     * The last traffic timestamp for a session.
     *
     * @param session - The session to look up.
     * @returns The timestamp, or `undefined` when the session is not tracked.
     */
    lastSeenOf(session: SocketSession): number | undefined {
        return this.#lastSeen.get(session);
    }

    /**
     * Track a session and its transport. Idempotent: an already-tracked or
     * closed session is ignored. Pongs and inbound traffic refresh liveness.
     *
     * @param session - The session to track.
     * @param path - The endpoint path the session was upgraded at.
     * @param transport - The underlying `ws` connection.
     * @returns `true` when the session was added.
     */
    register(session: SocketSession, path: string, transport: WebSocket): boolean {
        if (this.#sessions.has(session) || session.isClosed) {
            return false;
        }
        this.#sessions.set(session, path);
        this.#transports.set(session, transport);
        this.#lastSeen.set(session, this.#now());
        // Maintain the auto-join path index (broadcast/sessions/count read it).
        let pathMembers = this.#paths.get(path);
        if (!pathMembers) {
            pathMembers = new Set();
            this.#paths.set(path, pathMembers);
        }
        pathMembers.add(session);
        // Pongs refresh liveness; so does any inbound traffic (the option
        // docs promise "no pong (or any traffic)" semantics).
        transport.on('pong', () => this.#lastSeen.set(session, this.#now()));
        transport.on('message', () => this.#lastSeen.set(session, this.#now()));
        return true;
    }

    /**
     * Drop a session. Idempotent; prunes the path index when it empties.
     *
     * @param session - The session to remove.
     * @returns The endpoint path it was registered at, or `undefined` when it
     *   was not tracked.
     */
    remove(session: SocketSession): string | undefined {
        const path = this.#sessions.get(session);
        if (path === undefined) {
            return;
        }
        this.#sessions.delete(session);
        // Drop the session from the auto-join path index, pruning empty sets.
        const pathMembers = this.#paths.get(path);
        if (pathMembers !== undefined) {
            pathMembers.delete(session);
            if (pathMembers.size === 0) {
                this.#paths.delete(path);
            }
        }
        return path;
    }
}
