// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { delay } from '@ndigo/util';
import { pumpFunction } from '../src/_node-http-server-socket-support';

/** Session double: the test drives the close signal. */
function fakeSession() {
    let resolveClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
        resolveClose = resolve;
    });
    const sent: unknown[] = [];
    return {
        session: {
            messages: {
                async *[Symbol.asyncIterator]() {
                    // The pump never reads messages in these cases.
                },
            },
            closed: {
                async *[Symbol.asyncIterator]() {
                    await closePromise;
                    yield 1000;
                },
            },
            isClosed: false,
            send: (data: unknown) => {
                sent.push(data);
            },
            close: () => {},
        },
        sent,
        close: () => resolveClose(),
    };
}

describe('pumpFunction', () => {
    test('sends yielded values until the generator completes', async () => {
        async function* gen() {
            yield 1;
            yield 2;
        }
        const { session, sent } = fakeSession();

        await pumpFunction(gen(), session);

        expect(sent).toEqual([1, 2]);
    });

    test('stops a push-only generator on close and unwinds it', async () => {
        let finalized = false;
        async function* push() {
            try {
                for (;;) {
                    // oxlint-disable-next-line no-await-in-loop -- ticks are produced in order on purpose
                    await delay(5);
                    yield 'tick';
                }
            } finally {
                finalized = true;
            }
        }
        const { session, sent, close } = fakeSession();

        const pumped = pumpFunction(push(), session);
        await delay(20); // a few ticks arrive without reading session.messages
        expect(sent.length).toBeGreaterThan(0);

        close();
        await pumped; // returns instead of pulling the infinite generator forever
        await delay(20); // the pending pull settles, then the queued return runs

        expect(finalized).toBe(true);
    });
});
