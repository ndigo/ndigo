/**
 * STOMPFanout: backend subscription readiness and retry after failure.
 */
import { describe, expect, test, vi } from 'vitest';
import { STOMPFanout } from '../src/_stomp-fanout';
import type { SocketFanout } from '../src/socket-fanout';

function backend(subscribe: SocketFanout['subscribe']): SocketFanout {
    return {
        subscribe,
        publish: async () => undefined,
    };
}

describe('STOMPFanout', () => {
    test('retries a failed connect instead of memoizing the rejection', async () => {
        const unsubscribe = vi.fn(async () => undefined);
        const subscribe = vi
            .fn<SocketFanout['subscribe']>()
            .mockRejectedValueOnce(new Error('backend down'))
            .mockResolvedValueOnce(unsubscribe);
        const fanout = new STOMPFanout({
            fanout: backend(subscribe),
            isClosed: () => false,
            onLocal: () => undefined,
        });

        await expect(fanout.connect()).rejects.toThrow('backend down');
        await expect(fanout.connect()).resolves.toBeUndefined();

        expect(subscribe).toHaveBeenCalledTimes(2);
        expect(fanout.isReady).toBe(true);
        await fanout.close();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
});
