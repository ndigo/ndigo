/**
 * Tests for the explicit-resource-management bridge (`toDestroyable` /
 * `toAsyncDestroyable`) and the release path's contract boundary: the
 * container releases `Destroyable` values and never recognizes
 * `Symbol.dispose` on its own.
 */
import { describe, test, expect, vi } from 'vitest';
import { DefaultFactory } from '../src/factory';
import type { AsyncDestroyable } from '../src/lifecycle';
import { toAsyncDestroyable, toDestroyable } from '../src/disposable';

/** A minimal sync disposable with a call counter. */
function syncDisposable(): { resource: Disposable; calls: () => number } {
    let calls = 0;
    const resource: Disposable = {
        [Symbol.dispose](): void {
            calls++;
        },
    };
    return { resource, calls: () => calls };
}

/** A minimal async disposable with a call counter. */
function asyncDisposable(): { resource: AsyncDisposable; calls: () => number } {
    let calls = 0;
    const resource: AsyncDisposable = {
        [Symbol.asyncDispose](): Promise<void> {
            calls++;
            return Promise.resolve();
        },
    };
    return { resource, calls: () => calls };
}

describe('toDestroyable', () => {
    test('forwards to Symbol.dispose with the resource as this', () => {
        let receiver: unknown = undefined;
        const resource: Disposable = {
            [Symbol.dispose](this: unknown): void {
                // Capturing the receiver is the point of the assertion: the
                // adapter must call the method with the resource as `this`.
                // oxlint-disable-next-line typescript/no-this-alias -- receiver capture is the assertion
                receiver = this;
            },
        };
        const resourceHolder = { resource };

        toDestroyable(resourceHolder.resource).destroy();

        expect(receiver).toBe(resourceHolder.resource);
    });

    test('is idempotent — a double release disposes once', () => {
        const { resource, calls } = syncDisposable();
        const destroyable = toDestroyable(resource);

        destroyable.destroy();
        destroyable.destroy();

        expect(calls()).toBe(1);
    });

    test('a nullish resource is a no-op adapter', () => {
        expect(() => toDestroyable(null).destroy()).not.toThrow();
        expect(() => toDestroyable(undefined).destroy()).not.toThrow();
    });

    test('propagates disposal errors instead of swallowing them', () => {
        const resource: Disposable = {
            [Symbol.dispose](): void {
                throw new Error('boom');
            },
        };

        expect(() => toDestroyable(resource).destroy()).toThrow('boom');
    });

    test('refuses an async-only resource — the sync close cannot await it', () => {
        const { resource } = asyncDisposable();

        expect(() => toDestroyable(resource)).toThrow(/toAsyncDestroyable/);
    });

    test('refuses a resource with no dispose method', () => {
        expect(() => toDestroyable({})).toThrow(/neither Symbol.dispose/);
    });
});

describe('toAsyncDestroyable', () => {
    test('prefers Symbol.asyncDispose', async () => {
        let syncCalls = 0;
        const { resource, calls } = asyncDisposable();
        const both: AsyncDisposable & Disposable = Object.assign(resource, {
            [Symbol.dispose](): void {
                syncCalls++;
            },
        });

        await toAsyncDestroyable(both).destroy();

        expect(calls()).toBe(1);
        expect(syncCalls).toBe(0);
    });

    test('falls back to the synchronous dispose (the await-using order)', async () => {
        const { resource, calls } = syncDisposable();

        await toAsyncDestroyable(resource).destroy();

        expect(calls()).toBe(1);
    });

    test('is idempotent and resolves for a nullish resource', async () => {
        const { resource, calls } = asyncDisposable();
        const destroyable = toAsyncDestroyable(resource);

        await destroyable.destroy();
        await destroyable.destroy();
        await expect(toAsyncDestroyable(null).destroy()).resolves.toBeUndefined();

        expect(calls()).toBe(1);
    });

    test('converts a synchronous dispose throw into a rejection', async () => {
        const resource: Disposable = {
            [Symbol.dispose](): void {
                throw new Error('sync boom');
            },
        };

        await expect(toAsyncDestroyable(resource).destroy()).rejects.toThrow('sync boom');
    });

    test('propagates a rejection to the awaiting caller', async () => {
        const resource: AsyncDisposable = {
            [Symbol.asyncDispose](): Promise<void> {
                return Promise.reject(new Error('drain failed'));
            },
        };

        await expect(toAsyncDestroyable(resource).destroy()).rejects.toThrow('drain failed');
    });
});

describe('the release-path boundary', () => {
    test('a registered adapter is released through destroy, after the processors', () => {
        const factory = new DefaultFactory();
        const { resource, calls } = syncDisposable();
        const order: string[] = [];
        factory.addProcessor({
            processBeforeInitialization: (name, instance) => instance,
            processAfterInitialization: (name, instance) => instance,
            processBeforeDestruction: (name, instance) => {
                order.push('processor');
                return instance;
            },
        });
        factory.setValue('resource', toDestroyable(resource));

        factory.destroyValue('resource');

        expect(order).toEqual(['processor']);
        expect(calls()).toBe(1);
    });

    test('a value implementing only Symbol.dispose is NOT auto-released', () => {
        const factory = new DefaultFactory();
        const { resource, calls } = syncDisposable();
        factory.setValue('resource', resource);

        factory.destroyValue('resource');

        // The symbol is a lexical-binding contract; the container releases
        // Destroyable values only (AD-121 D-2).
        expect(calls()).toBe(0);
    });

    test('a rejecting AsyncDestroyable is reported, not an unhandled rejection', async () => {
        const factory = new DefaultFactory();
        class Rejecting implements AsyncDestroyable {
            destroy(): Promise<void> {
                return Promise.reject(new Error('drain failed'));
            }
        }
        factory.setValue('rejecting', new Rejecting());

        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown): void => {
            unhandled.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);
        try {
            factory.destroyValue('rejecting');
            await new Promise((resolve) => setTimeout(resolve, 10));
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }

        expect(unhandled).toEqual([]);
    });
});
