/**
 */
// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { waitForDrainOrClose } from '../src/_response-backpressure';

/** A `ServerResponse` stand-in: the helper only touches the event surface. */
function fakeResponse(): EventEmitter {
    return new EventEmitter();
}

describe('waitForDrainOrClose (PERF-03)', () => {
    test('resolves true on drain and removes every listener it installed', async () => {
        const res = fakeResponse();
        const pending = waitForDrainOrClose(res as never);

        expect(res.listenerCount('drain')).toBe(1);
        expect(res.listenerCount('close')).toBe(1);
        expect(res.listenerCount('error')).toBe(1);

        res.emit('drain');
        await expect(pending).resolves.toBe(true);
        expect(res.listenerCount('drain')).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        expect(res.listenerCount('error')).toBe(0);
    });

    test('resolves false on close without drain (aborted backpressured client)', async () => {
        const res = fakeResponse();
        const pending = waitForDrainOrClose(res as never);

        res.emit('close');
        await expect(pending).resolves.toBe(false);
        expect(res.listenerCount('drain')).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        expect(res.listenerCount('error')).toBe(0);
    });

    test('resolves false on error and removes every listener', async () => {
        const res = fakeResponse();
        const pending = waitForDrainOrClose(res as never);

        res.emit('error', new Error('boom'));
        await expect(pending).resolves.toBe(false);
        expect(res.listenerCount('error')).toBe(0);
    });

    test('repeated backpressure episodes do not accumulate listeners (MaxListeners guard)', async () => {
        const res = fakeResponse();
        for (let episode = 0; episode < 25; episode++) {
            // Sequential by design: each episode settles before the next is
            // armed, mirroring the real write → drain → write cycle.
            const pending = waitForDrainOrClose(res as never);
            res.emit('drain');
            // oxlint-disable-next-line no-await-in-loop -- sequential episodes by design
            await pending;
        }

        // The once()-race leaked the losing `close` listener per episode —
        // 25 episodes previously left 25 stray listeners on the response.
        expect(res.listenerCount('drain')).toBe(0);
        expect(res.listenerCount('close')).toBe(0);
        expect(res.listenerCount('error')).toBe(0);
    });

    test('the first settling event wins; late events are ignored', async () => {
        const res = fakeResponse();
        const pending = waitForDrainOrClose(res as never);

        res.emit('close');
        await expect(pending).resolves.toBe(false);
        // A late drain must not flip the settled result (or re-resolve).
        expect(() => res.emit('drain')).not.toThrow();
    });
});
