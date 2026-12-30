/**
 * Subscription registry and MESSAGE routing for the STOMP client.
 */
import { IllegalStateError } from '@ndigo/core';
import { AsyncReader } from './async-reader.js';
import { bodyAsText, STOMPProtocolError, type STOMPFrame } from './stomp-frame.js';
import type { STOMPAckMode } from './stomp-broker.js';
import type { STOMPMessage, STOMPSubscription } from './stomp-client-types.js';
import type { SubscriptionEntry } from './_stomp-client-internal.js';

/** The client state the registry reads and the wire it writes through. */
export interface STOMPSubscriptionHost {
    /** Whether the STOMP session is connected (CONNECTED received). */
    readonly connected: boolean;
    /** Serialize and send one frame through the socket. */
    sendFrame(frame: STOMPFrame): void;
    /** Per-subscription queue bound (`0` = unbounded). */
    readonly maxSubscriptionMessages: number;
}

/**
 * Owns the per-session subscription map: SUBSCRIBE/UNSUBSCRIBE/ACK/NACK
 * framing, reconnect re-subscription, and MESSAGE routing.
 */
export class STOMPSubscriptionRegistry {
    readonly #entries = new Map<string, SubscriptionEntry>();

    /**
     * Registers a subscription and, when connected, subscribes on the wire.
     *
     * @param host - The session state and wire.
     * @param destination - The destination.
     * @param opts - Subscription id and ack mode.
     * @returns The subscription handle.
     * @throws When the session ended or the id is already registered.
     */
    subscribe(
        host: STOMPSubscriptionHost,
        destination: string,
        opts: { id?: string; ack?: STOMPAckMode } = {}
    ): STOMPSubscription {
        const id = opts.id ?? crypto.randomUUID();
        const ack = opts.ack ?? 'auto';
        if (this.#entries.has(id)) {
            // A duplicate id would silently orphan the first subscription's
            // stream (the server routes by id, so the new entry steals its
            // frames) — reject loudly instead.
            throw new IllegalStateError(`duplicate subscription id: ${id}`);
        }
        // Bounded per-subscription queue: a stalled consumer must not pin
        // memory; while full, the newest frame is dropped (the transport
        // overflow posture, mirroring `maxInboundMessages`). `0` = unbounded.
        const maxQueued = host.maxSubscriptionMessages === 0 ? Number.POSITIVE_INFINITY : host.maxSubscriptionMessages;
        const reader = new AsyncReader<STOMPMessage>(maxQueued);
        const readyDeferred = Promise.withResolvers<void>();
        // An unobserved `ready` rejection (a consumer that never awaits it)
        // must never surface as an unhandled rejection; awaiting consumers
        // still see the original rejection.
        readyDeferred.promise.catch(() => undefined);
        const entry: SubscriptionEntry = {
            destination,
            ack,
            reader,
            state: 'pending',
            receiptId: null,
            ready: {
                resolve: readyDeferred.resolve,
                reject: readyDeferred.reject,
                settled: false,
            },
        };
        this.#entries.set(id, entry);
        if (host.connected) {
            // Connected: the SUBSCRIBE goes out now (never buffered —
            // the resubscribe pass only touches entries still pending).
            this.#submit(host, entry, id);
        }
        const remove = (): void => {
            this.#settleReady(entry, new STOMPProtocolError('subscription unsubscribed before receipt'));
            entry.receiptId = null;
            this.#entries.delete(id);
            reader.complete();
        };
        return {
            id,
            destination,
            messages: reader.iterable(),
            ready: readyDeferred.promise,
            unsubscribe: () => {
                // Remove locally first: the reader completes and the
                // re-CONNECT path skips re-SUBSCRIBing. The wire frame is
                // only valid while connected.
                remove();
                if (host.connected) {
                    host.sendFrame({ command: 'UNSUBSCRIBE', headers: { id }, body: '' });
                }
            },
            ack: (messageId: string) => {
                // Acks are only meaningful for delivery on a live session;
                // a late ack would be a protocol violation — drop it.
                if (host.connected) {
                    host.sendFrame({ command: 'ACK', headers: { id: messageId, subscription: id }, body: '' });
                }
            },
            nack: (messageId: string) => {
                if (host.connected) {
                    host.sendFrame({ command: 'NACK', headers: { id: messageId, subscription: id }, body: '' });
                }
            },
        };
    }

    /**
     * Resolves a subscription's `ready` when its SUBSCRIBE is receipted.
     *
     * @param receiptId - The `receipt-id` of the RECEIPT frame.
     * @returns `true` when the id belonged to a pending SUBSCRIBE.
     */
    resolveReceipt(receiptId: string): boolean {
        for (const entry of this.#entries.values()) {
            if (entry.receiptId === receiptId) {
                entry.receiptId = null;
                this.#settleReady(entry);
                return true;
            }
        }
        return false;
    }

    /**
     * Marks every entry pending for re-subscription on the new connection.
     */
    markPending(): void {
        for (const entry of this.#entries.values()) {
            entry.state = 'pending';
            // The dropped connection's in-flight receipt can never arrive on
            // the new STOMP session; the resubscribe generates a fresh one.
            entry.receiptId = null;
        }
    }

    /**
     * Re-subscribes every pending entry after CONNECTED. Entries whose
     * SUBSCRIBE cannot be framed are dropped and completed so no iterator
     * hangs.
     *
     * @param host - The session state and wire.
     */
    resubscribe(host: STOMPSubscriptionHost): void {
        for (const [id, entry] of this.#entries) {
            if (entry.state !== 'pending') {
                continue;
            }
            try {
                this.#submit(host, entry, id);
            } catch {
                this.#settleReady(entry, new STOMPProtocolError('subscription could not be re-subscribed'));
                this.#entries.delete(id);
                entry.reader.complete();
            }
        }
    }

    /**
     * Routes a MESSAGE frame to its subscription, when it is live.
     *
     * @param frame - The MESSAGE frame.
     */
    route(frame: STOMPFrame): void {
        const subscription = this.#entries.get(frame.headers['subscription'] ?? '');
        if (subscription === undefined || subscription.state === 'pending') {
            return; // unknown/resubscribe-pending subscription — dropped
        }
        subscription.reader.push({
            destination: frame.headers['destination'] ?? '',
            messageId: frame.headers['message-id'] ?? '',
            subscription: frame.headers['subscription'] ?? '',
            headers: frame.headers,
            body: frame.body,
            json: () => {
                try {
                    return JSON.parse(bodyAsText(frame.body)) as unknown;
                } catch {
                    return null;
                }
            },
        });
    }

    /**
     * Completes every subscription stream and drops the registry; a `ready`
     * still awaiting its receipt is rejected (the session can never confirm
     * it).
     */
    completeAll(): void {
        for (const entry of this.#entries.values()) {
            this.#settleReady(entry, new STOMPProtocolError('session ended before the subscription was receipted'));
            entry.reader.complete();
        }
        this.#entries.clear();
    }

    /**
     * Registers a subscription on the wire (idempotent per connection).
     *
     * @param host - The session state and wire.
     * @param entry - The subscription entry.
     * @param id - The subscription id.
     */
    #submit(host: STOMPSubscriptionHost, entry: SubscriptionEntry, id: string): void {
        if (entry.state === 'live') {
            return;
        }
        // Always request a receipt: STOMP 1.2 §1.6 makes the server answer a
        // receipt header with a RECEIPT, which is what settles `ready` — the
        // subscription is provably registered server-side.
        const receiptId = `sub-${crypto.randomUUID()}`;
        host.sendFrame({
            command: 'SUBSCRIBE',
            headers: { destination: entry.destination, id, ack: entry.ack, receipt: receiptId },
            body: '',
        });
        entry.state = 'live';
        entry.receiptId = receiptId;
    }

    /**
     * Settles one entry's `ready` once: resolution when omitted, rejection
     * with `error` otherwise.
     *
     * @param entry - The subscription entry.
     * @param error - The rejection reason; omit to resolve.
     */
    #settleReady(entry: SubscriptionEntry, error?: Error): void {
        if (entry.ready.settled) {
            return;
        }
        entry.ready.settled = true;
        if (error === undefined) {
            entry.ready.resolve();
        } else {
            entry.ready.reject(error);
        }
    }
}
