/**
 * Node WebSocket session-registry options: policies, events, and env resolution.
 *
 * The option types are re-exported from `node-socket-session-registry.ts` so
 * the package surface is unchanged; the registry layers consume them without
 * importing the concrete registry class.
 */
import type { SocketFanout } from '@ndigo/socket';
import { readIntEnv } from './read-int-env';

/**
 * Server-side fan-out backpressure policy — the slow-consumer guard
 * (the `bufferSizeLimit` shape).
 *
 * A peer that stops reading (stalled tab, throttled network) accumulates
 * buffered frames in its transport buffer (`ws` `bufferedAmount`). Without a
 * watermark, the memory cost of a room is set by its slowest member.
 *
 * @example
 * ```ts
 * type _Alias = SocketBackpressurePolicy;
 * ```
 */
export type SocketBackpressurePolicy = {
    /**
     * Buffer watermark in bytes. A session whose transport has **more than
     * this many bytes queued is handled per `onOverflow`. Default
     * `1_048_576` (1 MiB).
     */
    maxBufferedBytes: number;
    /**
     * `close` (default) — close the session with `1013` ("try again later",
     * the `SESSION_NOT_RELIABLE` convention): bounded memory, an explicit
     * client-visible signal — the client reconnects automatically.
     * `drop` — silently skip fan-out to that session (ordered gaps for that
     * consumer only).
     */
    onOverflow: 'close' | 'drop';
};

/**
 * Backpressure enforcement event — the decision-point seam for telemetry
 * and logging (the private `#safeSend` decision is otherwise unobservable).
 *
 * @example
 * ```ts
 * type _Alias = SocketBackpressureEvent;
 * ```
 */
export type SocketBackpressureEvent = {
    /** Endpoint path the session belongs to (auto-join set key). */
    path: string;
    /** What the policy did: `close` (`1013`) or `drop` (silent skip). */
    action: 'close' | 'drop';
    /** Transport bytes queued at the decision point. */
    bufferedBytes: number;
};

/**
 * Fan-out event — emitted once per `broadcast`/`broadcastTo` that reached at
 * least one session, after the payload has been serialized for the wire
 * (exactly once). Telemetry and logging consume this instead of
 * re-serializing the payload to measure it — the same payload would
 * otherwise be JSON-encoded twice per broadcast. A fan-out to an empty
 * path/room (or one whose members have all closed) sends nothing and emits
 * nothing.
 *
 * @example
 * ```ts
 * type _Alias = SocketFanoutEvent;
 * ```
 */
export type SocketFanoutEvent = {
    /** Which index fanned out: the endpoint path or a named room. */
    scope: 'path' | 'room';
    /** The path or room name that was targeted. */
    key: string;
    /** Wire size of the serialized payload (UTF-8 octets for text frames,
     * raw length for binary). */
    bytes: number;
    /** Sessions the payload was handed to (closed ones excluded). */
    recipients: number;
};

/**
 * Options for `NodeSocketSessionRegistry`.
 *
 * @example
 * ```ts
 * const value = {} as NodeSocketSessionRegistryOptions;
 * ```
 */
export interface NodeSocketSessionRegistryOptions {
    /** Application-owned cross-node transport. Await `NodeSocketSessionRegistry.connect` before publishing. */
    fanout?: SocketFanout;
    /**
     * Heartbeat ping interval in milliseconds: the registry pings every open
     * session on this cadence and reaps sessions whose pong is missing past
     * `idleTimeoutMs`. `null` disables the heartbeat (enabled by
     * default at 30s).
     */
    heartbeatIntervalMs?: number | null;
    /**
     * A session is considered dead when no pong (or any traffic) has been
     * seen for this many milliseconds. Default `60_000` (~2 missed pongs).
     */
    idleTimeoutMs?: number;
    /**
     * Backpressure policy (default: 1 MiB watermark, `close` on overflow).
     * `null` disables the guard entirely — the transport's own buffering
     * remains the final backstop.
     */
    backpressure?: SocketBackpressurePolicy | null;
    /**
     * Observer invoked at each backpressure decision (close or drop), with
     * the path, action, and queued bytes. Constructor-only, like the policy
     * itself — the seam for telemetry/logging of the otherwise-private
     * decision point.
     */
    onOverflow?: (event: SocketBackpressureEvent) => void;
    /**
     * Injectable clock for deterministic tests (the TaskScheduler clock
     * precedent). Defaults to `Date.now`.
     * @internal
     */
    now?: () => number;
}

/**
 * Validates and resolves socket registry options from the environment,
 * filling defaults (mirrors `resolveHTTPRequestLimits`).
 *
 * - `NDIGO_SOCKET_HEARTBEAT_INTERVAL_MS` — ping interval; `0` disables the
 *   heartbeat, default `30000`.
 * - `NDIGO_SOCKET_IDLE_TIMEOUT_MS` — silent-session reap threshold,
 *   default `60000`.
 *
 * Invalid values throw a `RangeError` (fail fast at boot).
 *
 * @param env - Environment to read (defaults to `process.env`).
 * @returns Resolved registry options.
 *
 * @example
 * ```ts
 * resolveSocketRegistryOptions();
 * ```
 */
export function resolveSocketRegistryOptions(
    env: Readonly<Record<string, string | undefined>> = process.env
): NodeSocketSessionRegistryOptions {
    const options: NodeSocketSessionRegistryOptions = {};
    const heartbeat = readIntEnv(env, 'NDIGO_SOCKET_HEARTBEAT_INTERVAL_MS', { allowZero: true });
    if (heartbeat !== undefined) {
        // `0` explicitly disables the heartbeat.
        options.heartbeatIntervalMs = heartbeat === 0 ? null : heartbeat;
    }
    const idle = readIntEnv(env, 'NDIGO_SOCKET_IDLE_TIMEOUT_MS');
    if (idle !== undefined) {
        options.idleTimeoutMs = idle;
    }
    return options;
}
