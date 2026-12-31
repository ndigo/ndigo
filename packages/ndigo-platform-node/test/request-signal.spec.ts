/**
 * Tests for the request-scoped AbortSignal: the pipeline attaches one to every
 * HTTP route, aborts it on client disconnect and on the server's shutdown
 * deadline, and leaves no listeners behind on completion.
 */
// @vitest-environment node
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, test } from 'vitest';
import type { Route } from '@ndigo/router';
import { getRequestHeader, getRequestHeaders, getRequestSignal } from '@ndigo/router';
import type { NodeDispatcher } from '../src/node-dispatcher';
import { getNodeRequest } from '../src/node-request';
import { resolveHTTPRequestLimits } from '../src/http-request-limits';
import { TrustedProxySet } from '../src/trusted-proxy';
import { NodeHTTPRequestPipeline } from '../src/_node-http-server-request';

/** A response double: the pipeline only needs `close`, `writableEnded`, and `off`. */
class FakeResponse extends EventEmitter {
    writableEnded = false;
}

/** A request double: a bodyless readable with the fields the pipeline reads. */
function fakeRequest(): IncomingMessage {
    const req = Readable.from([]) as unknown as IncomingMessage;
    Object.assign(req, {
        url: '/probe',
        method: 'GET',
        headers: { host: '127.0.0.1' },
        rawHeaders: ['host', '127.0.0.1'],
        socket: { remoteAddress: '127.0.0.1' },
    });
    return req;
}

/**
 * Builds the pipeline with a dispatcher whose `dispatch` the test controls:
 * the returned `gate` keeps the request in flight until resolved.
 */
function harness(): {
    pipeline: NodeHTTPRequestPipeline;
    shutdown: AbortController;
    gate: { resolve: () => void; captured: () => Route | undefined; dispatched: () => Promise<void> };
    response: FakeResponse;
} {
    let resolveDispatch: (() => void) | undefined;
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
            return new Promise<void>((resolve) => {
                resolveDispatch = resolve;
            });
        },
    } as unknown as NodeDispatcher;
    const shutdown = new AbortController();
    const pipeline = new NodeHTTPRequestPipeline({
        dispatcher,
        limits: resolveHTTPRequestLimits({}),
        multipartLimits: undefined,
        trustedProxies: new TrustedProxySet(),
        shutdownSignal: () => shutdown.signal,
        hasSocketHandler: () => false,
    });
    return {
        pipeline,
        shutdown,
        gate: {
            resolve: () => resolveDispatch?.(),
            captured: () => captured,
            dispatched: () => dispatched,
        },
        response: new FakeResponse(),
    };
}

describe('request-scoped AbortSignal', () => {
    test('is attached to the route and the Node request', async () => {
        const { pipeline, gate, response } = harness();

        const handling = pipeline.handle(fakeRequest(), response as unknown as ServerResponse);
        await gate.dispatched();
        const route = gate.captured();
        expect(route).toBeDefined();
        if (route === undefined) return;

        const signal = getRequestSignal(route);
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal?.aborted).toBe(false);
        expect(getNodeRequest(route)?.signal).toBe(signal);

        gate.resolve();
        await handling;
    });

    test('attaches the request headers to the route for transport-agnostic view access', async () => {
        const { pipeline, gate, response } = harness();
        const req = fakeRequest();
        Object.assign(req, {
            headers: { host: '127.0.0.1', accept: 'application/atom+xml', 'if-none-match': '"v1"' },
        });

        const handling = pipeline.handle(req, response as unknown as ServerResponse);
        await gate.dispatched();
        const route = gate.captured() as Route;

        expect(getRequestHeaders(route)['accept']).toBe('application/atom+xml');
        expect(getRequestHeader(route, 'If-None-Match')).toBe('"v1"');
        expect(getRequestHeader(route, 'If-Modified-Since')).toBeNull();

        gate.resolve();
        await handling;
    });

    test('aborts when the client disconnects before the response completes', async () => {
        const { pipeline, gate, response } = harness();
        const handling = pipeline.handle(fakeRequest(), response as unknown as ServerResponse);
        await gate.dispatched();
        const signal = getRequestSignal(gate.captured() as Route);
        expect(signal).toBeDefined();

        response.emit('close');

        expect(signal?.aborted).toBe(true);
        expect((signal?.reason as DOMException | undefined)?.name).toBe('AbortError');
        expect((signal?.reason as DOMException | undefined)?.message).toMatch(/client disconnected/);

        gate.resolve();
        await handling;
    });

    test('does not abort when the response completed normally', async () => {
        const { pipeline, gate, response } = harness();
        const handling = pipeline.handle(fakeRequest(), response as unknown as ServerResponse);
        await gate.dispatched();
        const signal = getRequestSignal(gate.captured() as Route);
        expect(signal).toBeDefined();

        response.writableEnded = true;
        response.emit('close');

        expect(signal?.aborted).toBe(false);

        gate.resolve();
        await handling;
    });

    test('aborts on the shutdown deadline signal', async () => {
        const { pipeline, shutdown, gate, response } = harness();
        const handling = pipeline.handle(fakeRequest(), response as unknown as ServerResponse);
        await gate.dispatched();
        const signal = getRequestSignal(gate.captured() as Route);
        expect(signal).toBeDefined();

        shutdown.abort(new DOMException('server shutting down', 'AbortError'));

        expect(signal?.aborted).toBe(true);
        expect((signal?.reason as DOMException | undefined)?.name).toBe('AbortError');

        gate.resolve();
        await handling;
    });

    test('removes its listeners once the request completes', async () => {
        const { pipeline, shutdown, gate, response } = harness();
        const handling = pipeline.handle(fakeRequest(), response as unknown as ServerResponse);
        await gate.dispatched();
        expect(shutdown.signal).toBeDefined();
        expect(response.listenerCount('close')).toBe(1);

        gate.resolve();
        await handling;

        expect(response.listenerCount('close')).toBe(0);
    });

    test('an already-aborted shutdown signal aborts a new request immediately', async () => {
        const { pipeline, shutdown, gate, response } = harness();
        shutdown.abort(new DOMException('server shutting down', 'AbortError'));

        const handling = pipeline.handle(fakeRequest(), response as unknown as ServerResponse);
        await gate.dispatched();
        const signal = getRequestSignal(gate.captured() as Route);
        expect(signal?.aborted).toBe(true);

        gate.resolve();
        await handling;
    });
});
