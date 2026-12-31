/**
 */
// @vitest-environment node
import { describe, test, beforeAll, afterAll, expect } from 'vitest';
import type { AddressInfo } from 'node:net';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { ApplicationError } from '@ndigo/core';
import { ResponseStatuses } from '@ndigo/http';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { getMapping, parameters, requestMapping, requestSignalValue } from '@ndigo/dispatcher';
import { REQUEST_SIGNAL_ATTRIBUTE, type Route } from '@ndigo/router';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { NODE_RESPONSE_ATTRIBUTE } from '../src/node-request';
import { ServerSentEventView } from '../src/server-sent-event-view';

/**
 * SSE server push: `ServerSentEventView` streams an async-iterable
 * event source to a real `node:http` response as `text/event-stream` frames,
 * one per yielded value, ending the response when the source completes.
 * Handlers return the view directly (producing-View branch — the reference
 * `SseEmitter`-style semantics, streamed through the producer path).
 */

let disconnectStarted: (() => void) | undefined;
let disconnectClosed: (() => void) | undefined;

@requestMapping('/')
class EventStreamProbeController {
    @getMapping('/events')
    events() {
        return new ServerSentEventView(
            (async function* () {
                yield { event: 'tick', data: { n: 1 } };
                yield { event: 'tick', data: { n: 2 } };
                yield { data: { n: 3 } };
            })()
        );
    }

    @getMapping('/events/raw')
    raw() {
        return new ServerSentEventView(
            (async function* () {
                yield 1;
                yield 'two';
            })()
        );
    }

    @getMapping('/events/ids')
    ids() {
        return new ServerSentEventView(
            (async function* () {
                yield { id: '41', event: 'tick', data: { n: 1 } };
                yield { id: 42, event: 'tick', data: { n: 2 } };
            })()
        );
    }

    @getMapping('/events/headers')
    headers() {
        return new ServerSentEventView(
            (async function* () {
                yield { event: 'tick', data: { n: 1 } };
            })(),
            { headers: { 'X-Accel-Buffering': 'no', 'cache-control': 'no-cache, no-transform' } }
        );
    }

    @getMapping('/events/eager')
    eager() {
        return new ServerSentEventView(
            (async function* () {
                yield { event: 'tick', data: { n: 1 } };
                yield { event: 'tick', data: { n: 2 } };
            })(),
            { eager: true }
        );
    }

    @getMapping('/events/eager-fail')
    eagerFail() {
        const failing: AsyncIterable<unknown> = {
            [Symbol.asyncIterator]: () => ({
                next: () =>
                    Promise.reject(
                        new ApplicationError('upstream unavailable', {
                            disposition: 'client',
                            problemStatus: ResponseStatuses.BAD_GATEWAY,
                            problemType: 'urn:ndigo:upstream-unavailable',
                        })
                    ),
            }),
        };
        return new ServerSentEventView(failing, { eager: true });
    }

    @getMapping('/events/disconnect')
    @parameters({ signal: requestSignalValue() })
    disconnect(signal: AbortSignal) {
        return new ServerSentEventView(
            (async function* () {
                try {
                    yield { event: 'ready', data: { ready: true } };
                    disconnectStarted?.();
                    await new Promise<void>((resolve) => {
                        if (signal.aborted) {
                            resolve();
                            return;
                        }
                        signal.addEventListener('abort', () => resolve(), { once: true });
                    });
                } finally {
                    disconnectClosed?.();
                }
            })()
        );
    }
}

describe('ServerSentEventView over a real HTTP server', () => {
    let adapter: NodeHTTPServerAdapter;
    let base: string;

    beforeAll(async () => {
        const context = new MetadataConfigApplicationContext('server-sent-event-view');
        context.register(NodeAutoConfiguration);
        context.setValue(EventStreamProbeController.name, new EventStreamProbeController());
        context.refresh(); // auto-initializes the handler mapping + dispatcher
        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        base = `http://127.0.0.1:${(adapter.server as { address(): AddressInfo }).address().port}`;
    });

    afterAll(async () => {
        await adapter?.close();
    });

    test('streams framed SSE events with the event-stream content type', async () => {
        const res = await fetch(`${base}/events`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
        expect(await res.text()).toBe(
            'event: tick\ndata: {"n":1}\n\nevent: tick\ndata: {"n":2}\n\nevent: message\ndata: {"n":3}\n\n'
        );
    });

    test('frames raw values as default-message data events', async () => {
        const res = await fetch(`${base}/events/raw`);
        expect(await res.text()).toBe('event: message\ndata: 1\n\nevent: message\ndata: "two"\n\n');
    });

    test('emits id fields and stringifies numeric ids', async () => {
        const res = await fetch(`${base}/events/ids`);
        expect(await res.text()).toBe('id: 41\nevent: tick\ndata: {"n":1}\n\nid: 42\nevent: tick\ndata: {"n":2}\n\n');
    });

    test('merges custom response headers over the SSE defaults', async () => {
        const res = await fetch(`${base}/events/headers`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
        expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
        expect(res.headers.get('x-accel-buffering')).toBe('no');
        expect(await res.text()).toBe('event: tick\ndata: {"n":1}\n\n');
    });

    test('eager mode streams normally after pulling the first event', async () => {
        const res = await fetch(`${base}/events/eager`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
        expect(await res.text()).toBe('event: tick\ndata: {"n":1}\n\nevent: tick\ndata: {"n":2}\n\n');
    });

    test('eager mode turns a pre-stream failure into a non-200 problem document', async () => {
        const res = await fetch(`${base}/events/eager-fail`);
        expect(res.status).toBe(502);
        expect(res.headers.get('content-type')).toContain('application/problem+json');
        expect(await res.json()).toMatchObject({
            type: 'urn:ndigo:upstream-unavailable',
            title: 'Bad Gateway',
            status: 502,
            detail: 'upstream unavailable',
        });
    });

    test('a client disconnect aborts the source through the request signal', async () => {
        const started = new Promise<void>((resolve) => {
            disconnectStarted = resolve;
        });
        const closed = new Promise<void>((resolve) => {
            disconnectClosed = resolve;
        });
        const controller = new AbortController();
        const res = await fetch(`${base}/events/disconnect`, { signal: controller.signal });
        const reader = res.body?.getReader();
        expect(reader).toBeDefined();
        const first = await reader?.read();
        expect(first?.done).toBe(false);
        expect(new TextDecoder().decode(first?.value)).toContain('event: ready');

        await started;
        controller.abort();
        await reader?.cancel().catch(() => undefined);
        const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('source was not aborted after client disconnect')), 2000)
        );
        await Promise.race([closed, timeout]);
        disconnectStarted = undefined;
        disconnectClosed = undefined;
    });
});

describe('ServerSentEventView construction', () => {
    test('rejects a non-async-iterable source', () => {
        expect(() => new ServerSentEventView(null as never)).toThrow(TypeError);
        expect(() => new ServerSentEventView({} as never)).toThrow(TypeError);
        expect(() => new ServerSentEventView([1, 2] as never)).toThrow(TypeError);
    });
});

describe('ServerSentEventView cancellation', () => {
    class FakeResponse extends EventEmitter {
        destroyed = false;
        headersSent = false;
        writeHead = (): this => this;
        flushHeaders = (): void => undefined;
        write = (): boolean => true;
        end = (): this => this;
    }

    test('aborts a pending source next() when the signal aborts and ends the stream', async () => {
        let returnCalled = false;
        const source: AsyncIterable<unknown> = {
            [Symbol.asyncIterator]() {
                let first = true;
                return {
                    next(): Promise<IteratorResult<unknown>> {
                        if (first) {
                            first = false;
                            return Promise.resolve({ done: false, value: { event: 'tick', data: { n: 1 } } });
                        }
                        // Never settles — only the view's abort race can end the stream.
                        return new Promise<IteratorResult<unknown>>(() => undefined);
                    },
                    return(): Promise<IteratorResult<unknown>> {
                        returnCalled = true;
                        return Promise.resolve({ done: true, value: undefined });
                    },
                };
            },
        };
        const controller = new AbortController();
        const res = new FakeResponse();
        const route = {
            attributes: {
                [NODE_RESPONSE_ATTRIBUTE]: res as unknown as ServerResponse,
                [REQUEST_SIGNAL_ATTRIBUTE]: controller.signal,
            },
        } as unknown as Route;
        const view = new ServerSentEventView(source, { signal: controller.signal });
        const result = await view.renderTo(null, route);

        const chunks: string[] = [];
        const draining = (async () => {
            for await (const chunk of result.body as AsyncIterable<string>) {
                chunks.push(chunk);
            }
        })();
        await new Promise((resolve) => setImmediate(resolve));
        expect(chunks).toHaveLength(1);

        controller.abort();
        const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('stream did not end after abort')), 500)
        );
        await Promise.race([draining, timeout]);

        expect(chunks).toEqual(['event: tick\ndata: {"n":1}\n\n']);
        expect(returnCalled).toBe(true);
        expect(view.frameCount).toBe(1);
        expect(view.clientDisconnected).toBe(false);
    });

    test('aborts the source when the response closes (client disconnect)', async () => {
        let returnCalled = false;
        const source: AsyncIterable<unknown> = {
            [Symbol.asyncIterator]() {
                let first = true;
                return {
                    next(): Promise<IteratorResult<unknown>> {
                        if (first) {
                            first = false;
                            return Promise.resolve({ done: false, value: { event: 'tick', data: { n: 1 } } });
                        }
                        return new Promise<IteratorResult<unknown>>(() => undefined);
                    },
                    return(): Promise<IteratorResult<unknown>> {
                        returnCalled = true;
                        return Promise.resolve({ done: true, value: undefined });
                    },
                };
            },
        };
        const res = new FakeResponse();
        const route = {
            attributes: { [NODE_RESPONSE_ATTRIBUTE]: res as unknown as ServerResponse },
        } as unknown as Route;
        const view = new ServerSentEventView(source);
        const result = await view.renderTo(null, route);

        const chunks: string[] = [];
        const draining = (async () => {
            for await (const chunk of result.body as AsyncIterable<string>) {
                chunks.push(chunk);
            }
        })();
        await new Promise((resolve) => setImmediate(resolve));
        res.emit('close');

        const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('stream did not end after close')), 500)
        );
        await Promise.race([draining, timeout]);

        expect(chunks).toHaveLength(1);
        expect(returnCalled).toBe(true);
        expect(view.clientDisconnected).toBe(true);
    });
});
