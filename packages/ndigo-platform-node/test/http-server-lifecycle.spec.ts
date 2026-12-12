/**
 * HTTPServer lifecycle: a failed start stays retryable and close disposes the
 * adapter even when it never started.
 */
import { describe, expect, test, vi } from 'vitest';
import { HTTPServer } from '../src/http-server';
import type { HTTPServerAdapter } from '../src/http-server-types';

function stubAdapter(overrides: Partial<HTTPServerAdapter> = {}): HTTPServerAdapter {
    return {
        listen: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined),
        server: {},
        ...overrides,
    };
}

describe('HTTPServer lifecycle', () => {
    test('a failed start is retryable', async () => {
        const adapter = stubAdapter({
            listen: vi.fn().mockRejectedValueOnce(new Error('EADDRINUSE')).mockResolvedValueOnce(undefined),
        });
        const server = new HTTPServer(null, { adapter, port: 0 });

        await expect(server.start()).rejects.toThrow('EADDRINUSE');
        await expect(server.start()).resolves.toBeUndefined();

        expect(adapter.listen).toHaveBeenCalledTimes(2);
        expect(server.started).toBe(true);
        await server.close();
    });

    test('close after a failed start still disposes the adapter', async () => {
        const adapter = stubAdapter({ listen: vi.fn().mockRejectedValue(new Error('boom')) });
        const server = new HTTPServer(null, { adapter, port: 0 });

        await expect(server.start()).rejects.toThrow('boom');
        await server.close();

        expect(adapter.close).toHaveBeenCalledTimes(1);
    });
});
