/**
 */
// @vitest-environment node
import { describe, test, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { writeRenderResult } from '../src/producer-writer';

/**
 * `ServerResponse`-shaped sink backed by a real `EventEmitter`, so the
 * writer's `once(res, 'drain')` wait can be driven deterministically.
 */
class BackpressureSink extends EventEmitter {
    headersSent = false;
    destroyed = false;
    writeHead = vi.fn();
    flushHeaders = vi.fn();
    write = vi.fn(() => true);
    end = vi.fn();
}

/** Yields to the event loop so a pending generator write can be observed. */
const flush = (): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setImmediate(resolve);
    return promise;
};

/** Rejects if `promise` has not settled within `ms` — a hang, not a race. */
const withDeadline = <T>(promise: Promise<T>, ms = 500): Promise<T> => {
    const { promise: timeout, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => reject(new Error(`did not settle within ${ms}ms`)), ms);
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

describe('writeRenderResult headers', () => {
    test('passes multi-value headers (Set-Cookie lines) through to writeHead', async () => {
        const sink = new BackpressureSink();
        const cookies = ['lang=fr; Path=/; SameSite=Lax', 'theme=dark; Path=/; SameSite=Lax'];

        await writeRenderResult(sink as unknown as ServerResponse, {
            headers: { 'Set-Cookie': cookies },
            body: 'ok',
        });

        expect(sink.writeHead).toHaveBeenCalledWith(200, { 'Set-Cookie': cookies });
        expect(sink.end).toHaveBeenCalledWith('ok');
    });

    test('suppresses and closes bodies for bodyless statuses (204, 304, 1xx)', async () => {
        for (const status of [101, 204, 304]) {
            const sink = new BackpressureSink();
            let closed = false;
            const body = {
                [Symbol.asyncIterator]: () => ({
                    next: async () => ({ done: false, value: 'never' }),
                    return: async () => {
                        closed = true;
                        return { done: true, value: undefined };
                    },
                }),
            };

            // eslint-disable-next-line no-await-in-loop -- sequential assertions per status
            await writeRenderResult(sink as unknown as ServerResponse, { status, headers: {}, body });

            expect(sink.writeHead).toHaveBeenCalledWith(status, {});
            expect(sink.write).not.toHaveBeenCalled();
            expect(sink.end).toHaveBeenCalledWith();
            expect(closed).toBe(true);
        }
    });

    test('suppresses the body for HEAD requests', async () => {
        const sink = new BackpressureSink();

        await writeRenderResult(
            sink as unknown as ServerResponse,
            { headers: { 'Content-Type': 'text/html' }, body: '<h1>hi</h1>' },
            { method: 'HEAD' }
        );

        expect(sink.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'text/html' });
        expect(sink.write).not.toHaveBeenCalled();
        expect(sink.end).toHaveBeenCalledWith();
    });
});

describe('writeRenderResult backpressure', () => {
    test('waits for drain before writing the next streamed chunk', async () => {
        const sink = new BackpressureSink();
        sink.write.mockReturnValueOnce(false);

        async function* body(): AsyncGenerator<string> {
            yield 'first';
            yield 'second';
        }

        const pending = writeRenderResult(sink as unknown as ServerResponse, { headers: {}, body: body() });

        // Let the generator deliver its first chunk; the writer must now be
        // parked on the drain wait rather than pushing the next one.
        await flush();
        expect(sink.write).toHaveBeenCalledTimes(1);
        expect(sink.write).toHaveBeenNthCalledWith(1, 'first');

        let settled = false;
        void pending.then(() => {
            settled = true;
        });
        await flush();
        expect(settled).toBe(false);
        expect(sink.end).not.toHaveBeenCalled();

        sink.emit('drain');
        await pending;

        expect(sink.write).toHaveBeenCalledTimes(2);
        expect(sink.write).toHaveBeenNthCalledWith(2, 'second');
        expect(sink.end).toHaveBeenCalledTimes(1);
    });

    test('stops streaming once the response is destroyed', async () => {
        const sink = new BackpressureSink();

        async function* body(): AsyncGenerator<string> {
            yield 'first';
            sink.destroyed = true;
            yield 'second';
        }

        await writeRenderResult(sink as unknown as ServerResponse, { headers: {}, body: body() });

        expect(sink.write).toHaveBeenCalledTimes(1);
        expect(sink.end).not.toHaveBeenCalled();
    });

    test('settles and runs the generator finally when a backpressured client closes without draining', async () => {
        const sink = new BackpressureSink();
        sink.write.mockReturnValueOnce(false);
        let finalized = false;

        async function* body(): AsyncGenerator<string> {
            try {
                yield 'first';
                yield 'second';
            } finally {
                finalized = true;
            }
        }

        const pending = writeRenderResult(sink as unknown as ServerResponse, { headers: {}, body: body() });

        // First chunk delivered; the writer is parked on the drain wait.
        await flush();
        expect(sink.write).toHaveBeenCalledTimes(1);

        // Abort: `close` arrives, `drain` never does (PLN-F3).
        sink.destroyed = true;
        sink.emit('close');

        await withDeadline(pending);

        expect(sink.write).toHaveBeenCalledTimes(1);
        expect(sink.end).not.toHaveBeenCalled();
        expect(finalized).toBe(true);
    });
});
