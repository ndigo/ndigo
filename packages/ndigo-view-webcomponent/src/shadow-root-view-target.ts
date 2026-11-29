/**
 * View target that renders into an element's (open) shadow root.
 */
import { IllegalStateError } from '@ndigo/core';
import { EventEmitter } from '@ndigo/context';
import type { Destroyable } from '@ndigo/factory';
import { DOMElementViewTarget, type DOMViewTarget, type RenderHost } from './engine';

/**
 * A view target that renders into a shadow root.
 *
 * If constructed with a host element, an open shadow root is attached on demand
 * (reusing an existing open shadow root when present). Closed shadow roots
 * cannot be rendered into and throw.
 *
 * @example
 * ```ts
 * import { ShadowRootViewTarget } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('user-card');
 * document.body.append(host);
 *
 * const target = new ShadowRootViewTarget(host);
 * const route = new PathRoute('/users/7');
 * await target.prepare(route);
 * await target.commit('<h2>Ada</h2>', null, route);
 *
 * console.log(host.shadowRoot?.innerHTML); // '<h2>Ada</h2>'
 * ```
 */
export class ShadowRootViewTarget implements DOMViewTarget, Destroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ShadowRootViewTarget".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ShadowRootViewTarget]"
     */
    get [Symbol.toStringTag](): string {
        return 'ShadowRootViewTarget';
    }

    #inner: DOMElementViewTarget;

    /**
     * Creates a shadow-root-backed view target.
     *
     * @param host - The host element (an open shadow root is attached if missing)
     *   or an existing `ShadowRoot`.
     * @param options - Event mapping used to bridge DOM events to the application context.
     * @throws When `host` is null/undefined or lacks `attachShadow`.
     * @throws When the host already has a closed shadow root.
     */
    constructor(host: Element | ShadowRoot | null, options: { eventMap?: Record<string, string> } = {}) {
        if (!host) {
            throw new TypeError('ShadowRootViewTarget requires a host element or shadow root.');
        }
        const shadowRoot = this.#resolveShadowRoot(host);
        this.#inner = new DOMElementViewTarget(shadowRoot, options);
    }

    /** The host node that receives rendered content. */
    get container(): RenderHost {
        return this.#inner.container;
    }

    /** Whether the target has been destroyed. */
    get destroyed(): boolean {
        return this.#inner.destroyed;
    }

    /**
     * Resolves (or attaches) the open shadow root for `host`.
     */
    #resolveShadowRoot(host: Element | ShadowRoot): ShadowRoot {
        if (host instanceof ShadowRoot) {
            return host;
        }
        const element = host as Element & { attachShadow?: (init: ShadowRootInit) => ShadowRoot };
        if (typeof element.attachShadow !== 'function') {
            throw new TypeError('ShadowRootViewTarget requires an element that supports attachShadow.');
        }
        if (element.shadowRoot) {
            return element.shadowRoot;
        }
        try {
            return element.attachShadow({ mode: 'open' });
        } catch {
            throw new IllegalStateError(
                'ShadowRootViewTarget cannot attach a shadow root — the host may already have a closed shadow root.'
            );
        }
    }

    /**
     * Forwards the application context to the inner element target.
     *
     * @param applicationContext - The application event emitter.
     */
    setApplicationContext(applicationContext: EventEmitter): void {
        this.#inner.setApplicationContext(applicationContext);
    }

    /**
     * Forwards the DOM event map to the inner element target.
     *
     * @param eventMap - DOM event name → application event name mapping.
     */
    setEventMap(eventMap: Record<string, string>): void {
        this.#inner.setEventMap(eventMap);
    }

    /**
     * Re-installs the inner target's DOM event listeners.
     */
    listen(): void {
        this.#inner.listen();
    }

    /**
     * Removes the inner target's DOM event listeners.
     */
    unlisten(): void {
        this.#inner.unlisten();
    }

    /**
     * Prepares the shadow root for a new render pass.
     *
     * @param route - The route being rendered.
     */
    prepare(route: Parameters<DOMViewTarget['prepare']>[0]): void {
        this.#inner.prepare(route);
    }

    /**
     * Commits rendered output to the shadow root.
     *
     * @param output - The rendered output (DOM subtree or markup string).
     * @param model - The model passed through from the view engine.
     * @param route - The route being rendered.
     */
    commit(output: unknown, model: unknown, route: Parameters<DOMViewTarget['commit']>[2]): void {
        this.#inner.commit(output, model, route);
    }

    /**
     * Clears the shadow root without destroying the target.
     */
    clear(): void {
        this.#inner.clear();
    }

    /**
     * Destroys the target and releases the shadow root's listeners.
     */
    destroy(): void {
        this.#inner.destroy();
    }
}
