/**
 * Integration test: the adapter aborts in-flight request signals when the
 * shutdown deadline forces the server closed. A real HTTP server is started so
 * the listener's drain/force-close wiring is exercised end to end.
 */
// @vitest-environment node
import type { Server } from 'node:http';
import { describe, expect, test } from 'vitest';
import type { Route } from '@ndigo/router';
import { getRequestSignal } from '@ndigo/router';
import type { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';

/** The ephemeral port of a listening adapter. */
function portOf(adapter: NodeHTTPServerAdapter): number {
    const server = adapter.server as Server;
    const address = server.address();
    if (address === null || typeof address === 'string') {
        throw new Error('adapter has no TCP address');
    }
    return address.port;
}

describe('shutdown aborts in-flight request signals', () => {
    test('aborts on the drain deadline and closes the server', async () => {
        let captured: Route | undefined;
        let resolveDispatched: (() => void) | undefined;
        const dispatched = new Promise<void>((resolve) => {
            resolveDispatched = resolve;
        });
        const dispatcher = {
            getHandler: () => ({ handler: { handle: (): void => {} } }),
            dispatch: (route: Route): Promise<void> => {
                captured = route;
                resolveDispatched?.();
                // Hold the request open until the shutdown signal aborts.
                return new Promise<void>((resolve) => {
                    getRequestSignal(route)?.addEventListener('abort', () => resolve(), { once: true });
                });
            },
        } as unknown as NodeDispatcher;
        const adapter = new NodeHTTPServerAdapter(dispatcher, {
            limits: { shutdownTimeoutMs: 25 },
        });
        await adapter.listen(0, '127.0.0.1');
        const port = portOf(adapter);

        // The fetch is expected to fail once the socket is destroyed; keep the
        // rejection from surfacing as an unhandled rejection.
        const request = fetch(`http://127.0.0.1:${port}/hang`).catch(() => undefined);

        await dispatched;
        expect(captured).toBeDefined();
        const signal = getRequestSignal(captured as Route);
        expect(signal?.aborted).toBe(false);

        await adapter.close();
        await request;

        expect(signal?.aborted).toBe(true);
        expect((signal?.reason as DOMException | undefined)?.name).toBe('AbortError');
        expect((signal?.reason as DOMException | undefined)?.message).toMatch(/server shutting down/);
    }, 15_000);
});
