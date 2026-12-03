/**
 * Residual-deep-pass hardening contracts (#944): iframe target fail-fast,
 * stale cache revalidation, iframe load settle-on-destroy, binder re-bind
 * replacement, and rAF render isolation.
 */
import { describe, expect, it, vi } from 'vitest';
import { DOMEventBinder } from '../src/_dom-event-binder';
import { DOMElementViewTarget } from '../src/engine';
import { IframeViewTarget } from '../src/iframe-view-target';
import { SelectorViewTargeter } from '../src/selector-view-targeter';

describe('IframeViewTarget fail-fast (non-iframe host)', () => {
    it('rejects a non-iframe host at construction instead of hanging the pipeline', () => {
        const div = document.createElement('div');
        expect(() => new IframeViewTarget(div as unknown as HTMLIFrameElement)).toThrow(
            /requires an <iframe> element.*non-iframe host has no contentDocument/
        );
    });

    it('still accepts a real iframe', () => {
        const iframe = document.createElement('iframe');
        expect(new IframeViewTarget(iframe)).toBeInstanceOf(IframeViewTarget);
    });
});

describe('IframeViewTarget load lifecycle', () => {
    it('settles a pending load on destroy and releases the listener closures', async () => {
        const iframe = document.createElement('iframe');
        document.body.append(iframe);
        const target = new IframeViewTarget(iframe);

        // A cross-origin style iframe (no contentDocument in jsdom until load)
        // starts the pending-load path.
        const pending = target.prepare({ path: '/x' } as never);
        let settled = false;
        void pending.then(() => {
            settled = true;
        });

        target.destroy();
        // The pending promise must not stay pending forever.
        await Promise.resolve();
        await Promise.resolve();
        expect(settled).toBe(true);
        iframe.remove();
    });

    it('clears a rejected load so a later render can retry', async () => {
        const iframe = document.createElement('iframe');
        document.body.append(iframe);
        Object.defineProperty(iframe, 'contentDocument', { get: () => null, configurable: true });
        const target = new IframeViewTarget(iframe);

        const first = target.prepare({ path: '/x' } as never);
        iframe.dispatchEvent(new Event('error'));
        await expect(first).rejects.toThrow(/failed to load/);

        // A retry must wait for a fresh load, not re-throw the cached error.
        const second = target.prepare({ path: '/x' } as never);
        iframe.dispatchEvent(new Event('load'));
        await expect(second).rejects.toThrow(/same-origin iframe/);
        iframe.remove();
    });
});

describe('SelectorViewTargeter stale cache revalidation', () => {
    it('re-creates the target when the cached host was detached', () => {
        const targeter = new SelectorViewTargeter(() => '#stage', { mount: 'element' });

        const host = document.createElement('div');
        host.id = 'stage';
        document.body.append(host);
        const first = targeter.resolveViewTarget({ route: { path: '/' } } as never);
        expect(first).not.toBeNull();

        host.remove();
        const replacement = document.createElement('div');
        replacement.id = 'stage';
        document.body.append(replacement);

        const second = targeter.resolveViewTarget({ route: { path: '/' } } as never);
        expect(second).not.toBeNull();
        expect(second).not.toBe(first);
        // The old target was destroyed with the stale host.
        expect((first as unknown as { destroyed: boolean }).destroyed).toBe(true);
        replacement.remove();
    });

    it('keeps a still-connected cached target', () => {
        const targeter = new SelectorViewTargeter(() => '#live', { mount: 'element' });
        const host = document.createElement('div');
        host.id = 'live';
        document.body.append(host);

        const first = targeter.resolveViewTarget({ route: { path: '/' } } as never);
        const second = targeter.resolveViewTarget({ route: { path: '/' } } as never);
        expect(second).toBe(first);
        host.remove();
    });
});

describe('DOMEventBinder re-bind replacement', () => {
    it('replaces a previous handler for the same event instead of stacking dispatches', () => {
        const element = document.createElement('button');
        const binder = new DOMEventBinder(element);
        const first: unknown[] = [];
        const second: unknown[] = [];

        binder.bind('click', () => first.push(1));
        binder.bind('click', () => second.push(2));

        element.click();

        expect(first).toEqual([]);
        expect(second).toEqual([2]);
    });

    it('re-binding the identical handler stays a no-op (no double dispatch)', () => {
        const element = document.createElement('button');
        const binder = new DOMEventBinder(element);
        const seen: number[] = [];
        const handler = (): void => {
            seen.push(1);
        };

        binder.bind('click', handler);
        binder.bind('click', handler);

        element.click();
        expect(seen).toEqual([1]);
    });
});

describe('rAF render isolation', () => {
    it('a throwing render does not escape as an uncaught error', async () => {
        vi.useFakeTimers();
        const { AbstractWebComponent } = await import('../src/abstract-web-component');

        class Broken extends AbstractWebComponent {
            override render(): void {
                throw new Error('render explodes');
            }
        }
        customElements.define('broken-residual', Broken);

        const errors: unknown[] = [];
        const onUnhandled = (error: unknown): void => {
            errors.push(error);
        };
        process.on('uncaughtException', onUnhandled);

        const element = document.createElement('broken-residual');
        document.body.append(element);
        await vi.advanceTimersByTimeAsync(16);

        expect(errors).toEqual([]);
        process.off('uncaughtException', onUnhandled);
        vi.useRealTimers();
        element.remove();
    });
});

describe('DOMElementViewTarget smoke', () => {
    it('constructs over a host element (used by the targeter above)', () => {
        const host = document.createElement('div');
        expect(new DOMElementViewTarget(host)).toBeInstanceOf(DOMElementViewTarget);
    });
});
