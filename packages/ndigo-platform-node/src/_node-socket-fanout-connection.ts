/**
 * Cross-node fan-out subscription lifecycle for the Node WebSocket session
 * registry: connect/destroy, subscription rollback, and publish readiness.
 */
import { IllegalStateError } from '@ndigo/core';
import type { SocketFanout } from '@ndigo/socket';
import type { SocketWirePayload } from './_node-socket-fanout-delivery';

/** Receives a serialized fan-out message once the connection is established. */
type SocketFanoutReceive = (scope: 'path' | 'room', key: string, body: string | Uint8Array) => void;

/**
 * Owns the application-owned transport for one registry instance.
 *
 * With a configured transport, publishing is only legal after `connect()`
 * resolves; without one, `publish` is a no-op and the registry fans out
 * locally. A failed connection rolls back partial subscriptions and stays
 * observable on subsequent `connect` calls.
 */
export class SocketFanoutConnection {
    readonly #fanout: SocketFanout | undefined;
    readonly #receive: SocketFanoutReceive;
    #connectPromise: Promise<void> | undefined;
    #closePromise: Promise<void> | undefined;
    #connected = false;
    #closed = false;
    #unsubscribe: Array<() => Promise<void>> = [];

    /**
     * Creates the connection layer.
     *
     * @param fanout - Application-owned transport, if any.
     * @param receive - Invoked for each message received after connecting.
     */
    constructor(fanout: SocketFanout | undefined, receive: SocketFanoutReceive) {
        this.#fanout = fanout;
        this.#receive = receive;
    }

    /** Whether a cross-node transport is configured. */
    get hasFanout(): boolean {
        return this.#fanout !== undefined;
    }

    /** Whether the owning registry has been closed. */
    get isClosed(): boolean {
        return this.#closed;
    }

    /**
     * Subscribe both fan-out scopes once. Callers must await this before
     * publishing when a transport is configured.
     *
     * @returns A promise that resolves once connected.
     */
    connect(): Promise<void> {
        if (this.#closed) {
            return Promise.reject(new IllegalStateError('Socket session registry is closed'));
        }
        return (this.#connectPromise ??= Promise.resolve().then(() => this.#connect()));
    }

    /**
     * Publish a serialized payload to the cross-node transport, if one is
     * configured. Resolves after backend acceptance.
     *
     * @param scope - The fan-out scope (path or room).
     * @param key - The path or room name.
     * @param wire - The serialized payload.
     */
    async publish(scope: 'path' | 'room', key: string, wire: SocketWirePayload): Promise<void> {
        if (!this.#fanout) {
            return;
        }
        await this.#fanout.publish(scope, {
            key,
            body: wire instanceof ArrayBuffer ? new Uint8Array(wire) : wire,
        });
    }

    /**
     * Mark the registry closed and release subscriptions. Idempotent.
     *
     * @returns A promise that resolves once closed.
     */
    destroy(): Promise<void> {
        if (this.#closePromise) {
            return this.#closePromise;
        }
        this.#closed = true;
        this.#connected = false;
        return (this.#closePromise = this.#close());
    }

    /**
     * Guard for publish entry points: reject after close and before the
     * transport connection completed.
     */
    assertPublishing(): void {
        if (this.#closed) {
            throw new IllegalStateError('Socket session registry is closed');
        }
        if (this.#fanout && !this.#connected) {
            throw new IllegalStateError('Await Socket session registry connect() before publishing');
        }
    }

    async #connect(): Promise<void> {
        if (this.#closed) {
            throw new IllegalStateError('Socket session registry is closed');
        }
        if (!this.#fanout) {
            return;
        }
        try {
            const unsubscribePath = await this.#fanout.subscribe('path', (message) => {
                if (this.#connected && !this.#closed) {
                    this.#receive('path', message.key, message.body);
                }
            });
            this.#unsubscribe.push(unsubscribePath);
            if (this.#closed) {
                throw new IllegalStateError('Socket session registry is closed');
            }
            const unsubscribeRoom = await this.#fanout.subscribe('room', (message) => {
                if (this.#connected && !this.#closed) {
                    this.#receive('room', message.key, message.body);
                }
            });
            this.#unsubscribe.push(unsubscribeRoom);
            if (this.#closed) {
                throw new IllegalStateError('Socket session registry is closed');
            }
            this.#connected = true;
        } catch (error) {
            try {
                await this.#unsubscribeAll();
            } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], 'Socket fanout connection and rollback failed', {
                    cause: cleanupError,
                });
            }
            throw error;
        }
    }

    async #close(): Promise<void> {
        try {
            await this.#connectPromise;
        } catch {
            // connect reports its failure and awaits partial-subscription rollback.
        }
        await this.#unsubscribeAll();
    }

    async #unsubscribeAll(): Promise<void> {
        const subscriptions = this.#unsubscribe.splice(0);
        const results = await Promise.allSettled(subscriptions.map(async (unsubscribe) => unsubscribe()));
        const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
        if (errors.length > 0) {
            throw new AggregateError(errors, 'Socket fanout unsubscribe failed');
        }
    }
}
