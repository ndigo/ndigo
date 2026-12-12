/**
 * View target that renders into a same-origin iframe's document.
 */
import { IllegalStateError } from '@ndigo/core';
import { EventEmitter } from '@ndigo/context';

import type { Destroyable } from '@ndigo/factory';
import { DOMElementViewTarget, type DOMViewTarget, type RenderHost } from './engine';

/**
 * A view target that renders into the document of a same-origin `<iframe>`.
 *
 * Cross-origin (or sandboxed-without-`allow-same-origin`) iframes cannot be
 * rendered into and throw `IllegalStateError`.
 *
 * @example
 * ```ts
 * import { IframeViewTarget } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const iframe = document.createElement('iframe');
 * document.body.append(iframe);
 *
 * const target = new IframeViewTarget(iframe);
 * const route = new PathRoute('/preview');
 * await target.prepare(route);
 * await target.commit('<p>Preview</p>', null, route);
 *
 * console.log(iframe.contentDocument?.body.innerHTML); // '<p>Preview</p>'
 * ```
 */
export class IframeViewTarget implements DOMViewTarget, Destroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "IframeViewTarget".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object IframeViewTarget]"
     */
    get [Symbol.toStringTag](): string {
        return 'IframeViewTarget';
    }

    #iframe: HTMLIFrameElement;
    #eventMap: Record<string, string>;
    #applicationContext: EventEmitter | null;
    #inner: DOMElementViewTarget | null;
    #loadPromise: Promise<void> | null;
    /** The resolvers backing `#loadPromise`, held so `#settleLoad` can settle it. */
    #pendingLoad: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } | null;
    /** The `load` handler, held so `destroy()` can remove it. */
    readonly #onLoad: () => void;
    /** The `error` handler, held so `destroy()` can remove it. */
    readonly #onError: () => void;
    #destroyed: boolean;

    /**
     * Creates an iframe-backed view target.
     *
     * @param iframe - The iframe whose document will host rendered content.
     * @param options - Event mapping used to bridge DOM events to the application context.
     * @throws When `iframe` is null/undefined or is not an `<iframe>` element —
     *   a non-iframe host has no `contentDocument` and would never fire `load`,
     *   so the render pipeline would hang forever instead of failing fast.
     */
    constructor(iframe: HTMLIFrameElement | null, options: { eventMap?: Record<string, string> } = {}) {
        if (!iframe) {
            throw new TypeError('IframeViewTarget requires an iframe element.');
        }
        if (typeof HTMLIFrameElement !== 'undefined' && !(iframe instanceof HTMLIFrameElement)) {
            const shape =
                typeof iframe === 'object' && iframe !== null
                    ? ((iframe as { localName?: string }).localName ?? 'unknown')
                    : typeof iframe;
            throw new TypeError(
                `IframeViewTarget requires an <iframe> element, received a <${shape}> — ` +
                    'a non-iframe host has no contentDocument and would hang the render pipeline waiting for a load event that never fires'
            );
        }
        this.#iframe = iframe;
        this.#eventMap = options.eventMap ?? {};
        this.#applicationContext = null;
        this.#inner = null;
        this.#loadPromise = null;
        this.#pendingLoad = null;
        this.#destroyed = false;
        this.#onLoad = (): void => this.#settleLoad(true);
        this.#onError = (): void => this.#settleLoad(false);
    }

    /**
     * Settles the in-flight load promise and removes both listeners, whichever
     * event wins.
     *
     * @param loaded - Whether the iframe loaded (vs. errored).
     */
    #settleLoad(loaded: boolean): void {
        this.#iframe.removeEventListener('load', this.#onLoad);
        this.#iframe.removeEventListener('error', this.#onError);
        this.#loadPromise = null;
        const pending = this.#pendingLoad;
        this.#pendingLoad = null;
        if (loaded) {
            pending?.resolve();
        } else {
            pending?.reject(new IllegalStateError('IframeViewTarget: iframe failed to load.'));
        }
    }

    /** The host node that receives rendered content (the iframe, until loaded). */
    get container(): RenderHost {
        const body = this.#iframe.contentDocument?.body;
        return (body ?? this.#iframe) as RenderHost;
    }

    /** Whether the target has been destroyed. */
    get destroyed(): boolean {
        return this.#destroyed;
    }

    /**
     * Ensures the iframe's document is available, waiting for `load` if needed.
     *
     * A rejected load does not poison the target: the promise is cleared, so a
     * later render can wait for a fresh load (the iframe may recover).
     *
     * @throws When the iframe is cross-origin (no accessible document) or the
     *   load errored.
     */
    async #ensureLoaded(): Promise<void> {
        if (this.#iframe.contentDocument) {
            return;
        }
        if (!this.#loadPromise) {
            let resolvePending: () => void = () => undefined;
            let rejectPending: (error: unknown) => void = () => undefined;
            const promise = new Promise<void>((resolve, reject) => {
                resolvePending = resolve;
                rejectPending = reject;
            });
            this.#iframe.addEventListener('load', this.#onLoad);
            this.#iframe.addEventListener('error', this.#onError);
            this.#loadPromise = promise;
            this.#pendingLoad = { promise, resolve: resolvePending, reject: rejectPending };
        }
        try {
            await this.#loadPromise;
        } catch (error) {
            this.#loadPromise = null;
            throw error;
        }
        if (!this.#iframe.contentDocument) {
            throw new IllegalStateError('IframeViewTarget requires a same-origin iframe.');
        }
    }

    /**
     * Resolves (or creates) the inner target over the iframe's document body.
     */
    #innerTarget(): DOMElementViewTarget {
        if (this.#inner) {
            return this.#inner;
        }
        const doc = this.#iframe.contentDocument;
        if (!doc) {
            throw new IllegalStateError('IframeViewTarget requires a same-origin iframe.');
        }
        const host = doc.body ?? doc.documentElement;
        const inner = new DOMElementViewTarget(host, { eventMap: this.#eventMap });
        if (this.#applicationContext) {
            inner.setApplicationContext(this.#applicationContext);
        }
        this.#inner = inner;
        return inner;
    }

    /**
     * Stores the application context and forwards it to the inner target.
     *
     * The iframe document may not exist yet, so the context is stored and
     * applied when the inner target is created.
     *
     * @param applicationContext - The application event emitter.
     */
    setApplicationContext(applicationContext: EventEmitter): void {
        if (this.#destroyed) {
            return;
        }
        this.#applicationContext = applicationContext;
        if (this.#inner) {
            this.#inner.setApplicationContext(applicationContext);
        }
    }

    /**
     * Stores the DOM event map and forwards it to the inner target.
     *
     * @param eventMap - DOM event name → application event name mapping.
     */
    setEventMap(eventMap: Record<string, string>): void {
        if (this.#destroyed) {
            return;
        }
        this.#eventMap = eventMap;
        if (this.#inner) {
            this.#inner.setEventMap(eventMap);
        }
    }

    /**
     * Re-installs the inner target's DOM event listeners.
     */
    listen(): void {
        if (this.#destroyed || !this.#inner) {
            return;
        }
        this.#inner.listen();
    }

    /**
     * Removes the inner target's DOM event listeners.
     */
    unlisten(): void {
        if (this.#inner) {
            this.#inner.unlisten();
        }
    }

    /**
     * Prepares the iframe document for a new render pass, loading it first.
     *
     * @param route - The route being rendered.
     * @returns A promise that resolves once the document is ready.
     */
    async prepare(route: Parameters<DOMViewTarget['prepare']>[0]): Promise<void> {
        if (this.#destroyed) {
            throw new IllegalStateError('Cannot prepare a destroyed IframeViewTarget.');
        }
        await this.#ensureLoaded();
        // `destroy()` settles the pending load, so the render can resume after
        // teardown; re-check before touching (or recreating) the inner target.
        if (this.#destroyed) {
            throw new IllegalStateError('Cannot prepare a destroyed IframeViewTarget.');
        }
        this.#innerTarget().prepare(route);
    }

    /**
     * Commits rendered output to the iframe document, loading it first.
     *
     * @param output - The rendered output (DOM subtree or markup string).
     * @param model - The model passed through from the view engine.
     * @param route - The route being rendered.
     * @returns A promise that resolves once the output is committed.
     */
    async commit(output: unknown, model: unknown, route: Parameters<DOMViewTarget['commit']>[2]): Promise<void> {
        if (this.#destroyed) {
            throw new IllegalStateError('Cannot commit to a destroyed IframeViewTarget.');
        }
        await this.#ensureLoaded();
        // See prepare(): destroy() resolves the pending load, so the resumed
        // render must not rebuild the inner target it just tore down.
        if (this.#destroyed) {
            throw new IllegalStateError('Cannot commit to a destroyed IframeViewTarget.');
        }
        this.#innerTarget().commit(output, model, route);
    }

    /**
     * Clears the iframe document without destroying the target.
     */
    clear(): void {
        if (this.#destroyed) {
            return;
        }
        if (this.#inner) {
            this.#inner.clear();
        }
    }

    /**
     * Destroys the target and releases the iframe document's listeners.
     *
     * A load still in flight is settled (removed listeners, resolved promise)
     * so the destroyed target is not retained by the iframe's listener
     * closures; a rejected load promise is cleared so a later render can
     * retry instead of re-throwing the original failure forever.
     */
    destroy(): void {
        if (this.#destroyed) {
            return;
        }
        if (this.#inner) {
            this.#inner.destroy();
            this.#inner = null;
        }
        this.#applicationContext = null;
        this.#destroyed = true;
        // Removing the listeners settles a pending load: neither callback can
        // fire afterward, so the cached promise would otherwise stay pending
        // forever (and retain the destroyed target through its closures).
        this.#iframe.removeEventListener('load', this.#onLoad);
        this.#iframe.removeEventListener('error', this.#onError);
        this.#loadPromise = null;
        const pending = this.#pendingLoad;
        this.#pendingLoad = null;
        pending?.resolve();
    }
}
