/**
 * Backpressure relief for streaming Node HTTP responses.
 */
import type { ServerResponse } from 'node:http';

/**
 * Waits for a saturated response to become writable again, or for the
 * client/response to go away.
 *
 * A backpressured client that aborts emits `close` — never `drain` — so
 * awaiting `drain` alone would park the writer forever and leak the
 * suspended producer. All three listeners (`drain`, `close`, `error`) are
 * removed the moment one settles: a `once()`-race leaks the losing listener
 * on the response, and repeated backpressure episodes on one long response
 * accumulate listeners until `MaxListenersExceededWarning` (PERF-03).
 *
 * @param res - The response awaiting backpressure relief.
 * @returns `true` when the response drained, `false` when it closed (or
 *   errored) first.
 *
 * @example
 * ```ts
 * if (!res.write(chunk)) {
 *     const drained = await waitForDrainOrClose(res);
 *     if (!drained || res.destroyed) return;
 * }
 * ```
 */
export function waitForDrainOrClose(res: ServerResponse): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (drained: boolean): void => {
            if (settled) return;
            settled = true;
            res.off('drain', onDrain);
            res.off('close', onClose);
            res.off('error', onError);
            resolve(drained);
        };
        const onDrain = (): void => finish(true);
        const onClose = (): void => finish(false);
        const onError = (): void => finish(false);
        res.once('drain', onDrain);
        res.once('close', onClose);
        res.once('error', onError);
    });
}
