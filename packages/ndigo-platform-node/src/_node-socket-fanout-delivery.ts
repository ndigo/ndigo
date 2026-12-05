/**
 * Fan-out serialization and delivery for the Node WebSocket session registry,
 * including the backpressure guard and its observer seams.
 */
import type { SocketSession } from '@ndigo/dispatcher';
import type { SocketSessionIndex } from './_node-socket-session-index';
import type {
    SocketBackpressureEvent,
    SocketBackpressurePolicy,
    SocketFanoutEvent,
} from './node-socket-session-registry-options';

/** Serialized payload handed to every fan-out member. */
export type SocketWirePayload = string | Uint8Array | ArrayBuffer;

/** Default policy: 1 MiB watermark, close on overflow (fail-closed). */
const DEFAULT_BACKPRESSURE: SocketBackpressurePolicy = Object.freeze({
    maxBufferedBytes: 1_048_576,
    onOverflow: 'close',
});

/**
 * Sends serialized payloads to local members and applies the backpressure
 * policy to each send. Owns the overflow/fan-out observer sets so the
 * registry's public subscribe methods stay one-line delegations.
 */
export class SocketFanoutDelivery {
    readonly #index: SocketSessionIndex;
    readonly #backpressure: SocketBackpressurePolicy | null;
    readonly #onOverflow: Set<(event: SocketBackpressureEvent) => void> = new Set();
    readonly #onFanout: Set<(event: SocketFanoutEvent) => void> = new Set();
    /** Sessions already asked to close on overflow — skip re-firing while CLOSING. */
    readonly #overflowClosed: Set<SocketSession> = new Set();

    /**
     * Creates the delivery layer.
     *
     * @param index - Session/transport lookup used by the guard.
     * @param backpressure - Policy, `null` to disable, or `undefined` for the
     *   default (1 MiB watermark, close on overflow).
     * @param onOverflow - Optional constructor-time overflow observer.
     */
    constructor(
        index: SocketSessionIndex,
        backpressure: SocketBackpressurePolicy | null | undefined,
        onOverflow?: (event: SocketBackpressureEvent) => void
    ) {
        this.#index = index;
        this.#backpressure = backpressure === undefined ? DEFAULT_BACKPRESSURE : backpressure;
        if (onOverflow) {
            this.#onOverflow.add(onOverflow);
        }
    }

    /**
     * Subscribe to backpressure decisions (close or drop) after construction.
     *
     * @param observer - Invoked at each backpressure decision.
     * @returns An unsubscribe function.
     */
    addOverflowObserver(observer: (event: SocketBackpressureEvent) => void): () => void {
        this.#onOverflow.add(observer);
        return () => {
            this.#onOverflow.delete(observer);
        };
    }

    /**
     * Subscribe to fan-out events after the payload has been serialized.
     *
     * @param observer - Invoked once per fan-out.
     * @returns An unsubscribe function.
     */
    addFanoutObserver(observer: (event: SocketFanoutEvent) => void): () => void {
        this.#onFanout.add(observer);
        return () => {
            this.#onFanout.delete(observer);
        };
    }

    /**
     * Drop overflow memoization for a removed session.
     *
     * @param session - The session that left the registry.
     */
    forget(session: SocketSession): void {
        this.#overflowClosed.delete(session);
    }

    /**
     * Send a serialized payload to every open member of a path or room and
     * emit one fan-out event when at least one member received it.
     *
     * @param scope - Which index the members came from.
     * @param key - The path or room name.
     * @param members - Live membership set, or `undefined` when empty.
     * @param wire - The serialized payload.
     */
    deliver(
        scope: 'path' | 'room',
        key: string,
        members: ReadonlySet<SocketSession> | undefined,
        wire: SocketWirePayload
    ): void {
        if (!members) {
            return;
        }
        let recipients = 0;
        for (const session of members) {
            if (session.isClosed) {
                continue;
            }
            recipients += 1;
            this.#safeSend(session, wire);
        }
        if (recipients > 0) {
            this.#emitFanout({ scope, key, bytes: fanoutBytes(wire), recipients });
        }
    }

    #safeSend(session: SocketSession, payload: unknown): void {
        if (session.isClosed) {
            return;
        }
        const policy = this.#backpressure;
        if (policy !== null) {
            const transport = this.#index.transportOf(session);
            if (transport !== undefined && transport.bufferedAmount > policy.maxBufferedBytes) {
                // Already asked to close on overflow: this session's decision
                // was made and memoized — skip observers and re-close while
                // the handshake is pending (~ws closeTimeout).
                if (policy.onOverflow === 'close' && this.#overflowClosed.has(session)) {
                    return;
                }
                const event: SocketBackpressureEvent = {
                    path: this.#index.pathOf(session) ?? '',
                    action: policy.onOverflow,
                    bufferedBytes: transport.bufferedAmount,
                };
                for (const observer of this.#onOverflow) {
                    try {
                        observer(event);
                    } catch {
                        // An observer fault (telemetry, logging) must not
                        // abort the fan-out or skip the overflow decision —
                        // the send below is already the guarded path.
                    }
                }
                if (policy.onOverflow === 'close') {
                    // 1013 "try again later" — bounded memory, explicit
                    // client-visible signal; the client reconnects
                    // with backoff. Close flows through the transport's
                    // close event → registry removal (no leaks). Memoized so
                    // broadcasts while the close handshake is pending don't
                    // re-fire the decision per message.
                    this.#overflowClosed.add(session);
                    session.close(1013, 'consumer too slow');
                }
                return;
            }
        }
        try {
            session.send(payload);
        } catch {
            // Best-effort fan-out: a transport that fails mid-send
            // (raced close, buffer overrun) must not break the broadcast.
        }
    }

    #emitFanout(event: SocketFanoutEvent): void {
        for (const observer of this.#onFanout) {
            try {
                observer(event);
            } catch {
                // Observer faults never break a broadcast.
            }
        }
    }
}

/**
 * Serialize a fan-out payload for the wire, once: strings stay text frames,
 * `Uint8Array`/`ArrayBuffer` stay binary (parity with `SocketSession.send`),
 * anything else is JSON-encoded.
 *
 * @param payload - The payload to fan out.
 * @returns The wire form handed to every member.
 */
export function serializeFanout(payload: unknown): SocketWirePayload {
    if (typeof payload === 'string' || payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
        return payload;
    }
    return JSON.stringify(payload) ?? '';
}

/**
 * Wire size of a serialized fan-out payload.
 *
 * @param wire - The serialized payload.
 * @returns The size in bytes (UTF-8 octets for text frames).
 */
export function fanoutBytes(wire: SocketWirePayload): number {
    return typeof wire === 'string' ? Buffer.byteLength(wire, 'utf-8') : wire.byteLength;
}
