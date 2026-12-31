/**
 * Selector-driven view targeter: the engine behind name, route, and attribute targeting.
 */
import { ApplicationContext, likeApplicationContextAware } from '@ndigo/context';
import { Destroyable, likeDestroyable } from '@ndigo/factory';
import { getLogger } from '@ndigo/log';
import { BoundedCache, ViewTargeter, ViewTargetingContext, ViewTarget } from '@ndigo/view';

import { DOMElementViewTarget, type DOMViewTarget } from './engine';
import { IframeViewTarget } from './iframe-view-target';
import { ShadowRootViewTarget } from './shadow-root-view-target';

const logger = getLogger('ndigo-view-webcomponent:selector-view-targeter');

/**
 * Resolves a CSS selector for one render pass.
 *
 * Returning `null` or `undefined` declines. The function may throw; the
 * targeter catches the error, logs at debug level, and declines, so a buggy
 * selector can never fail a render.
 *
 * Selector text must come from static configuration. A selector derived from
 * request data must be escaped (`CSS.escape`) before interpolation.
 *
 * @example
 * ```ts
 * type _Alias = ViewTargetSelector;
 * ```
 */
export type ViewTargetSelector = (context: ViewTargetingContext) => string | null | undefined;

/**
 * Where a selected element receives rendered content.
 *
 * - `element` — the element's own children (default).
 * - `shadow` — an open shadow root attached to the element.
 * - `iframe` — a same-origin iframe's document.
 *
 * @example
 * ```ts
 * type _Alias = ViewTargetMount;
 * ```
 */
export type ViewTargetMount = 'element' | 'shadow' | 'iframe';

/**
 * Options for {@link SelectorViewTargeter}.
 *
 * @example
 * ```ts
 * const value = {} as SelectorViewTargeterInit;
 * ```
 */
export interface SelectorViewTargeterInit {
    /** Mount mode for resolved elements. Defaults to `element`. */
    mount?: ViewTargetMount;
    /** DOM event → application event map bridged by cached targets. */
    eventMap?: Record<string, string>;
    /** Document searched for selectors. Defaults to the global `document`. */
    document?: Document;
}

/**
 * Resolves a selector to a cached DOM view target.
 *
 * Targets are created once per `selector + mount` pair and reused, so event
 * bridging and rendered state survive across renders. Evicted targets are
 * destroyed (their listeners released); `clear(selector?)` evicts one or all
 * cached targets without stopping the targeter, and `destroy()` clears the
 * cache and stops resolving.
 *
 * A selector that matches nothing, matches a disconnected element, or throws
 * declines (`null`) — assignment never breaks routing. Cached targets are
 * keyed by selector, so selectors should be stable per destination; a
 * selector derived from unbounded request data will churn the cache.
 *
 * @example
 * ```ts
 * import { SelectorViewTargeter } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('main');
 * host.id = 'content';
 * document.body.append(host);
 *
 * const targeter = new SelectorViewTargeter(() => '#content');
 * const context = { route: new PathRoute('/'), viewName: null, view: null, model: null, language: 'en-US' };
 * const first = targeter.resolveViewTarget(context);
 *
 * console.log(first === targeter.resolveViewTarget(context)); // true — cached per selector
 * ```
 */
export class SelectorViewTargeter implements ViewTargeter, Destroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "SelectorViewTargeter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object SelectorViewTargeter]"
     */
    get [Symbol.toStringTag](): string {
        return 'SelectorViewTargeter';
    }

    readonly #select: ViewTargetSelector;
    readonly #mount: ViewTargetMount;
    readonly #eventMap: Record<string, string>;
    readonly #document: Document | undefined;
    #applicationContext: ApplicationContext | null = null;
    #destroyed = false;

    readonly #cache: BoundedCache<string, DOMViewTarget & Destroyable>;

    /**
     * Creates a selector-driven targeter.
     *
     * @param select - Resolves the selector for a render pass.
     * @param init - Mount mode, event map, and document override.
     */
    constructor(select: ViewTargetSelector, init: SelectorViewTargeterInit = {}) {
        this.#select = select;
        this.#mount = init.mount ?? 'element';
        this.#eventMap = init.eventMap ?? {};
        this.#document = init.document;
        this.#cache = new BoundedCache<string, DOMViewTarget & Destroyable>({
            maxSize: 1024,
            policy: 'fifo',
            onEvict: (target) => target.destroy(),
        });
    }

    /** Whether the targeter has been destroyed. */
    get destroyed(): boolean {
        return this.#destroyed;
    }

    /**
     * Stores the application context for targets that do not exist yet.
     *
     * Targets are created lazily, so forwarding to current entries is not
     * enough — each target created later receives the stored context.
     *
     * @param applicationContext - The application event emitter.
     */
    setApplicationContext(applicationContext: ApplicationContext): void {
        if (this.#destroyed) {
            return;
        }
        this.#applicationContext = applicationContext;
    }

    /**
     * Resolves the target for a render pass.
     *
     * @param context - The render pass being targeted.
     * @returns The cached (or newly created) target, or `null` to decline.
     */
    resolveViewTarget(context: ViewTargetingContext): ViewTarget | null {
        if (this.#destroyed) {
            return null;
        }

        const selector = this.#resolveSelector(context);
        if (!selector) {
            return null;
        }

        const key = JSON.stringify([this.#mount, selector]),
            cached = this.#cache.get(key);

        if (cached) {
            // Revalidate the cached host: the documented contract declines a
            // disconnected element, and the cache check must apply the same
            // rule — an SPA re-render can detach the host and mount a fresh
            // element matching the same selector, and rendering into the
            // stale subtree would silently vanish.
            const container = cached.container;
            const connected = container instanceof Node && container.isConnected;
            if (connected) {
                return cached;
            }
            cached.destroy();
            this.#cache.delete(key);
        }

        const target = this.#createTarget(selector);
        if (!target) {
            return null;
        }

        this.#cache.set(key, target);
        return target;
    }

    /**
     * Destroys cached targets without destroying the targeter.
     *
     * Without a selector every cached target is released; with one, only that
     * destination is evicted. The targeter stays active and later renders
     * create fresh targets — use this for route-scoped teardown while keeping
     * other regions cached.
     *
     * @param selector - The selector whose cached target to evict, or all cached targets when omitted.
     *
     * @example
     * ```ts
     * import { SelectorViewTargeter } from '@ndigo/view-webcomponent';
     *
     * const targeter = new SelectorViewTargeter(() => '#content');
     * targeter.clear('#content'); // next resolve creates a fresh target for #content
     * targeter.clear(); // evict every cached target, targeter still active
     * ```
     */
    clear(selector?: string): void {
        if (this.#destroyed) {
            return;
        }
        if (selector === undefined) {
            this.#cache.clear();
            return;
        }
        const key = JSON.stringify([this.#mount, selector]),
            cached = this.#cache.get(key);
        if (cached) {
            this.#cache.delete(key);
            cached.destroy();
        }
    }

    /**
     * Destroys every cached target and stops resolving new ones.
     */
    destroy(): void {
        if (this.#destroyed) {
            return;
        }
        this.#destroyed = true;
        this.#cache.clear();
    }

    /**
     * Runs the selector function, turning any failure into a decline.
     */
    #resolveSelector(context: ViewTargetingContext): string | null {
        let selector: string | null | undefined;

        try {
            selector = this.#select(context);
        } catch (error) {
            logger.debug(`Declining a throwing view-target selector: ${String(error)}`);
            return null;
        }

        if (typeof selector !== 'string' || selector.length === 0) {
            return null;
        }

        return selector;
    }

    /**
     * Creates a target for `selector`, or declines when the element is missing
     * or detached.
     */
    #createTarget(selector: string): (DOMViewTarget & Destroyable) | null {
        let host: Element | null;

        try {
            host = (this.#document ?? document).querySelector(selector);
        } catch (error) {
            // A malformed selector is a configuration bug, not a render failure.
            logger.debug(`Declining malformed view-target selector "${selector}": ${String(error)}`);
            return null;
        }

        if (!host || !host.isConnected) {
            return null;
        }

        let target: DOMViewTarget & Destroyable;

        try {
            switch (this.#mount) {
                case 'shadow':
                    target = new ShadowRootViewTarget(host, { eventMap: this.#eventMap });
                    break;
                case 'iframe':
                    target = new IframeViewTarget(host as HTMLIFrameElement, { eventMap: this.#eventMap });
                    break;
                default:
                    target = new DOMElementViewTarget(host, { eventMap: this.#eventMap });
            }
        } catch (error) {
            // A matching host of the wrong kind (iframe mount on a div, closed
            // shadow root) is a configuration bug: decline like a malformed
            // selector instead of failing the render.
            logger.debug(`Declining view-target selector "${selector}": ${String(error)}`);
            return null;
        }

        if (this.#applicationContext && likeApplicationContextAware(target)) {
            target.setApplicationContext(this.#applicationContext);
        }

        return target;
    }
}

/**
 * Escapes an identifier for use in a CSS selector.
 *
 * Uses the platform `CSS.escape` when present (browsers, jsdom) and falls back
 * to a conservative backslash escape so the helper is safe in bare Node too.
 */
const escapeIdentifier = (value: string): string => {
    const cssEscape = (globalThis as { CSS?: { escape?: (text: string) => string } }).CSS?.escape;
    if (typeof cssEscape === 'function') {
        return cssEscape(value);
    }
    return value.replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`);
};

/**
 * Builds a selector for an element id.
 *
 * The safe short form for the convention `view "hello" → element #hello`:
 * escapes the name so a request-derived value cannot break out of the
 * selector. Prefer this (or an explicit map) over interpolating a name.
 *
 * @param name - The element id.
 * @returns An escaped id selector.
 */
export const idSelector = (name: string): string => `#${escapeIdentifier(name)}`;

/**
 * Destroys every targeter in `targeters` that owns cached targets.
 *
 * @param targeters - The installed chain.
 */
export const destroyViewTargeters = (targeters: readonly ViewTargeter[] | undefined): void => {
    for (const targeter of targeters ?? []) {
        if (likeDestroyable(targeter)) {
            targeter.destroy();
        }
    }
};
