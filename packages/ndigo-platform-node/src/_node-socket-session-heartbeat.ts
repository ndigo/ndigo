/**
 * Heartbeat sweep for the Node WebSocket session registry.
 */
import type { SocketSessionIndex } from './_node-socket-session-index';

/**
 * Heartbeat configuration for the registry.
 *
 * @example
 * ```ts
 * const value = {} as SocketSessionHeartbeatOptions;
 * ```
 */
type SocketSessionHeartbeatOptions = {
    /** Ping cadence in milliseconds; `null` disables the sweep. */
    intervalMs: number | null;
    /** Reap a session with no traffic for this many milliseconds. */
    idleTimeoutMs: number;
    /** Clock used for staleness checks (injectable for tests). */
    now: () => number;
    /** Whether the owning registry is closed (suppresses new timers). */
    isClosed: () => boolean;
};

/**
 * Pings live sessions on a cadence and closes sessions that stopped
 * responding. One timer per registry, started on first registration and
 * stopped when the last session goes away (or the registry is closed).
 */
export class SocketSessionHeartbeat {
    readonly #index: SocketSessionIndex;
    readonly #intervalMs: number | null;
    readonly #idleTimeoutMs: number;
    readonly #now: () => number;
    readonly #isClosed: () => boolean;
    #timer: NodeJS.Timeout | null = null;

    /**
     * Creates the sweep.
     *
     * @param index - The session index to probe.
     * @param options - Cadence, idle threshold, clock, and closed predicate.
     */
    constructor(index: SocketSessionIndex, options: SocketSessionHeartbeatOptions) {
        this.#index = index;
        this.#intervalMs = options.intervalMs;
        this.#idleTimeoutMs = options.idleTimeoutMs;
        this.#now = options.now;
        this.#isClosed = options.isClosed;
    }

    /**
     * Start the sweep when enabled, open, and not already running.
     */
    ensure(): void {
        if (this.#isClosed() || this.#intervalMs === null || this.#timer !== null) {
            return;
        }
        this.#timer = setInterval(() => this.#sweep(), this.#intervalMs);
    }

    /**
     * Stop the sweep once the last session goes away.
     */
    maybeStop(): void {
        if (this.#timer !== null && this.#index.size === 0) {
            this.stop();
        }
    }

    /**
     * Stop the heartbeat sweep. Idempotent; called on server close so no
     * timers outlive the context (graceful shutdown).
     */
    stop(): void {
        if (this.#timer !== null) {
            clearInterval(this.#timer);
            this.#timer = null;
        }
    }

    #sweep(): void {
        const now = this.#now();
        for (const session of this.#index.keys()) {
            const transport = this.#index.transportOf(session);
            // Probe liveness on the cadence: a healthy peer auto-pongs
            // (RFC 6455 requires a pong in reply to a ping), refreshing
            // its timestamp. Ping before the staleness check so a session
            // is only judged against traffic since the previous sweep.
            transport?.ping();
            const lastSeen = this.#index.lastSeenOf(session);
            if (lastSeen !== undefined && now - lastSeen >= this.#idleTimeoutMs) {
                // `close(1001, …)` is a graceful close frame — the peer sees
                // 1001, matching the documented reap behavior. Peers that
                // never finish the handshake are force-reaped by ws's own
                // `closeTimeout` (default 30s); the eventual close event
                // drops the session from the registry.
                transport?.close(1001, 'session idle');
            }
        }
    }
}
