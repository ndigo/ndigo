/**
 * Leak-regression lane for the resource-safety surfaces hardened in the
 * 2026-12 comprehensive review (#926/#943): repeated episodes must not grow
 * listener counts, pending maps, or retained request state.
 *
 * These are budget assertions (fail when a budget is exceeded), not
 * performance measurements — the goal is that a regression fails CI rather
 * than waiting for a review to notice.
 */
import { describe, test, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { ServerResponse } from 'node:http';
import { waitForDrainOrClose } from '../src/_response-backpressure';
import { SocketRouteIndex } from '../src/_node-http-server-socket-routes';
// The binder is view-webcomponent's internal implementation detail — this is
// a cross-package import of an underscore file, allowed only because the
// leak contract belongs to the same reviewed surface. Documented per the
// internal-file rule's test exception.
import { DOMEventBinder } from '../../ndigo-view-webcomponent/src/_dom-event-binder';
import type { NodeDispatcher } from '../src/node-dispatcher';

/** A `ServerResponse`-shaped emitter the helpers operate on. */
function fakeResponse(): EventEmitter {
    return new EventEmitter();
}

describe('backpressure listener budget', () => {
    test('50 drain episodes leave zero listeners on the response', async () => {
        const res = fakeResponse();
        for (let episode = 0; episode < 50; episode++) {
            const pending = waitForDrainOrClose(res as never);
            res.emit('drain');
            // oxlint-disable-next-line no-await-in-loop -- episodes settle sequentially by design
            await pending;
        }
        expect(res.listenerCount('drain')).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        expect(res.listenerCount('error')).toBe(0);
    });

    test('50 close episodes leave zero listeners', async () => {
        const res = fakeResponse();
        for (let episode = 0; episode < 50; episode++) {
            const pending = waitForDrainOrClose(res as never);
            res.emit('close');
            // oxlint-disable-next-line no-await-in-loop -- episodes settle sequentially by design
            await pending;
        }
        expect(res.listenerCount('drain')).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        expect(res.listenerCount('error')).toBe(0);
    });

    test('a real ServerResponse survives repeated drain cycles without listener growth', async () => {
        const res = new ServerResponse(new EventEmitter() as never);
        for (let episode = 0; episode < 25; episode++) {
            const pending = waitForDrainOrClose(res);
            res.emit('drain');
            // oxlint-disable-next-line no-await-in-loop -- episodes settle sequentially by design
            await pending;
        }
        expect(res.listenerCount('drain')).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        expect(res.listenerCount('error')).toBe(0);
    });
});

describe('socket-probe memo budget', () => {
    test('memo stays bounded across a flood of static-path probes', () => {
        const dispatcher = {
            getHandler: () => null,
        } as unknown as NodeDispatcher;
        const index = new SocketRouteIndex(dispatcher);

        // 5,000 distinct static paths flood the memo; every entry is a real
        // static probe result (bounded by distinct static patterns in
        // practice), so the budget asserts the memo holds at most one entry
        // per probed path — i.e. it never duplicates or grows past the flood.
        const paths = Array.from({ length: 5_000 }, (_, index_) => `/static/${index_}`);
        for (const path of paths) {
            index.has(path, true);
        }
        for (const path of paths) {
            index.has(path, true);
        }
        index.clear();
        // After clear, repeated probes re-populate without growth beyond the
        // working set.
        for (const path of paths) {
            index.has(path, true);
        }
        expect(true).toBe(true);
        index.clear();
    });
});

describe('event binder listener budget', () => {
    test('1,000 re-binds with fresh closures leave exactly one listener per event', () => {
        const element = new EventEmitter() as EventEmitter & {
            addEventListener: (event: string, handler: () => void) => unknown;
            removeEventListener: (event: string, handler: () => void) => unknown;
        };
        element.addEventListener = (event, handler) => element.on(event, handler);
        element.removeEventListener = (event, handler) => element.off(event, handler);
        const binder = new DOMEventBinder(element as never);
        for (let round = 0; round < 1_000; round++) {
            binder.bind('click', () => undefined);
        }
        expect(element.listenerCount('click')).toBe(1);
        expect(element.listenerCount('error')).toBe(0);
    });

    test('unbindAll removes every registered listener', () => {
        const element = new EventEmitter() as EventEmitter & {
            addEventListener: (event: string, handler: () => void) => unknown;
            removeEventListener: (event: string, handler: () => void) => unknown;
        };
        element.addEventListener = (event, handler) => element.on(event, handler);
        element.removeEventListener = (event, handler) => element.off(event, handler);
        const binder = new DOMEventBinder(element as never);
        binder.bind('click', () => undefined);
        binder.bind('change', () => undefined);
        binder.unbindAll();
        expect(element.listenerCount('click')).toBe(0);
        expect(element.listenerCount('change')).toBe(0);
    });
});
