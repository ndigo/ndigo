/**
 * Browser online/offline reconnect trigger.
 *
 * The browser-global half of the client reconnect wiring: `@ndigo/socket`'s
 * `WebSocketClient` stays isomorphic while this package provides the
 * window/`navigator` surface.
 */
import { signal, type Signal } from '@ndigo/signals';
import { type ReconnectTrigger } from '@ndigo/socket';

/**
 * Browser-backed `ReconnectTrigger` wiring.
 *
 * @example
 * ```ts
 * const value = {} as OnlineReconnectTrigger;
 * ```
 */
export interface OnlineReconnectTrigger extends ReconnectTrigger {
    /** True while the browser reports online (`navigator.onLine` + events). */
    readonly online: Signal<boolean>;
    /** Stop listening to window events. Idempotent. */
    dispose(): void;
}

/**
 * Creates the browser connectivity wiring for `WebSocketClient`:
 *
 * - `online` — a signal mirroring `navigator.onLine`, updated by window
 *   `online`/`offline` events;
 * - a {@link ReconnectTrigger} that notifies subscribers on each
 *   **offline → online** transition, so a client in `reconnecting` retries
 *   immediately instead of waiting out its backoff.
 *
 * @example
 * ```ts
 * const trigger = createOnlineReconnectTrigger();
 * const chat = new WebSocketClient(url, { reconnectTrigger: trigger });
 * // …later, on teardown:
 * trigger.dispose();
 * ```
 *
 * @returns The online/offline reconnect trigger.
 */
export function createOnlineReconnectTrigger(): OnlineReconnectTrigger {
    const online = signal<boolean>(navigator.onLine);
    const listeners: Array<() => void> = [];
    let disposed = false;
    const onOnline = (): void => {
        if (!online.value) {
            online.value = true;
            for (const listener of listeners) {
                listener();
            }
        }
    };
    const onOffline = (): void => {
        online.value = false;
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return {
        online,
        onChange(listener: () => void): () => void {
            // A disposed trigger never fires: registering would silently pin
            // the listener forever.
            if (disposed) {
                return () => undefined;
            }
            listeners.push(listener);
            return () => {
                const index = listeners.indexOf(listener);
                if (index >= 0) {
                    listeners.splice(index, 1);
                }
            };
        },
        dispose(): void {
            if (disposed) {
                return;
            }
            disposed = true;
            window.removeEventListener('online', onOnline);
            window.removeEventListener('offline', onOffline);
            // Release client closures retained by the listener list (closed
            // clients unsubscribe individually via close(), but a disposed
            // trigger must not pin anything either).
            listeners.length = 0;
        },
    };
}
