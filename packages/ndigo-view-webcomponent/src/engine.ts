/**
 * DOM view target that renders into a host node.
 */
import { EventBridgeViewTarget } from '@ndigo/view';
import { like } from '@ndigo/util/types';

import { Route } from '@ndigo/router';
import { IllegalStateError } from '@ndigo/core';
import type { Destroyable } from '@ndigo/factory';
import { EventEmitter } from '@ndigo/context';
import { ModelAwareElement } from './view';
import { DOMEventBinder } from './_dom-event-binder';

/**
 * A DOM node that can host a rendered subtree: an element, a shadow root,
 * an iframe document, or a fragment.
 *
 * @example
 * ```ts
 * type _Alias = RenderHost;
 * ```
 */
export type RenderHost = Element | ShadowRoot | DocumentFragment | Document;

/**
 * View target contract for DOM-backed render destinations.
 *
 * It extends the shared event-bridge target with a concrete host node so the
 * target can reuse or replace the rendered subtree.
 *
 * @example
 * ```ts
 * const value = {} as DOMViewTarget;
 * ```
 */
export interface DOMViewTarget extends EventBridgeViewTarget {
    /**
     * The host node that receives rendered output.
     */
    readonly container: RenderHost;
}

/**
 * Detects whether a value implements the DOM-specific view target contract.
 *
 * @param value - The value to inspect.
 * @returns `true` when the value behaves like a DOM view target.
 */
export const likeDOMViewTarget = (value: unknown): value is DOMViewTarget =>
    // The secondary Node check is an instanceof, but the primary check is the
    // like() shape match — the DOM target contract is `prepare`/`commit`/`clear`/
    // `setEventMap`; `container` is a DOM Node the descriptor cannot express.
    like({ prepare: Function, commit: Function, clear: Function, setEventMap: Function })(value) &&
    (value as Partial<DOMViewTarget>).container instanceof Node;

/**
 * View target implementation that renders into a host DOM node.
 *
 * @example
 * ```ts
 * import { DOMElementViewTarget } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('section');
 * const target = new DOMElementViewTarget(host);
 * const route = new PathRoute('/');
 *
 * target.prepare(route);
 * target.commit('<h1>Hello</h1>', null, route);
 *
 * console.log(host.innerHTML); // '<h1>Hello</h1>'
 * ```
 */
export class DOMElementViewTarget implements DOMViewTarget, Destroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DOMElementViewTarget".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DOMElementViewTarget]"
     */
    get [Symbol.toStringTag](): string {
        return 'DOMElementViewTarget';
    }

    #host: RenderHost;
    #eventMap: Record<string, string>;
    #applicationContext: EventEmitter | null;
    #binder: DOMEventBinder;
    /** Whether the target has been destroyed. */
    destroyed: boolean;

    /**
     * Creates a DOM-backed view target for the provided host node.
     *
     * @param host - The host node that will contain rendered content.
     * @param options - Event mapping used to bridge DOM events to the application context.
     * @throws When `host` is null or undefined.
     */
    constructor(
        host: RenderHost | null,
        options: {
            eventMap?: Record<string, string>;
        } = {}
    ) {
        if (!host) {
            throw new TypeError('DOMElementViewTarget requires a container node.');
        }

        this.#host = host;
        this.#eventMap = options.eventMap ?? {};
        this.#applicationContext = null;
        this.#binder = new DOMEventBinder(host);
        this.destroyed = false;
    }

    /** The host node that receives rendered content. */
    get container(): RenderHost {
        return this.#host;
    }

    /**
     * Connects the target to the application event emitter so DOM events can be forwarded.
     *
     * @param applicationContext - The application event emitter used for event bridging.
     */
    setApplicationContext(applicationContext: EventEmitter): void {
        if (this.destroyed) {
            return;
        }
        this.#applicationContext = applicationContext;
        this.listen();
    }

    /**
     * Replaces the DOM-to-application event map and refreshes listeners.
     *
     * @param eventMap - Mapping from DOM event names to application event names.
     */
    setEventMap(eventMap: Record<string, string>): void {
        if (this.destroyed) {
            return;
        }
        this.#eventMap = eventMap;
        this.listen();
    }

    /**
     * Installs DOM event listeners for the current event map.
     *
     * Existing listeners are removed first so repeated calls stay idempotent.
     */
    listen(): void {
        if (this.destroyed) {
            return;
        }
        this.unlisten();

        const applicationContext = this.#applicationContext;
        if (!applicationContext) {
            return;
        }

        Object.entries(this.#eventMap).forEach(([domEventName, contextEventName]) => {
            this.#binder.bind(domEventName, (event: Event) => {
                const { detail } = event as CustomEvent;
                applicationContext.emit(contextEventName, detail);
            });
        });
    }

    /**
     * Removes all installed DOM event listeners from the host node.
     */
    unlisten(): void {
        this.#binder.unbindAll();
    }

    /**
     * Prepares the target for a new render pass by clearing existing content.
     *
     * @param route - The active route associated with the render pass.
     * @throws When the target has already been destroyed.
     */
    prepare(route: Route): void {
        void route;
        if (this.destroyed) {
            throw new IllegalStateError('Cannot prepare a destroyed DOMElementViewTarget.');
        }
        this.unlisten();
        this.#host.replaceChildren();
    }

    /**
     * Commits rendered output to the host node and re-enables event bridging.
     *
     * A string is parsed as HTML and appended as a fragment (views that render
     * template strings, such as `StringTemplateView`, produce fragment markup).
     * A single existing child whose tag name matches the output is reused by
     * updating its model instead of being replaced, so web component model
     * updates drive re-rendering in place.
     *
     * @param output - The rendered DOM subtree or HTML string to attach.
     * @param model - The model passed through from the view engine.
     * @param route - The active route associated with the render pass.
     * @throws When the target has already been destroyed.
     */
    commit(output: unknown, model: unknown, route: Route): void {
        if (this.destroyed) {
            throw new IllegalStateError('Cannot commit to a destroyed DOMElementViewTarget.');
        }

        if (typeof output === 'string') {
            this.#commitMarkup(output, route);
            return;
        }

        const element = output as HTMLElement,
            children = this.#host.children;

        if (children.length === 1) {
            const existing = children[0] as HTMLElement;
            if (
                existing.tagName !== undefined &&
                element.tagName !== undefined &&
                existing.tagName.toLowerCase() === element.tagName.toLowerCase()
            ) {
                (existing as ModelAwareElement).model = model;
                this.listen();
                return;
            }
        }

        this.prepare(route);
        this.#host.appendChild(element);
        this.listen();
    }

    /**
     * Parses fragment markup and appends it to the host.
     *
     * TRUST CONTRACT: `markup` must be server-generated or otherwise trusted —
     * it is parsed as HTML, so event-handler attributes and nested frames in
     * it become live. Model data must never be interpolated into this string
     * unescaped (the SSR producer escapes attributes; callers that build
     * markup client-side must use DOM APIs or escape before committing).
     *
     * @param markup - The HTML fragment.
     * @param route - The active route associated with the render pass.
     */
    #commitMarkup(markup: string, route: Route): void {
        const ownerDocument = (this.#host as Node).ownerDocument ?? (this.#host as Document),
            template = ownerDocument.createElement('template');

        template.innerHTML = markup;
        this.prepare(route);
        this.#host.appendChild(template.content);
        this.listen();
    }

    /**
     * Clears rendered content without permanently destroying the target.
     */
    clear(): void {
        if (this.destroyed) {
            return;
        }
        this.unlisten();
        this.#host.replaceChildren();
    }

    /**
     * Permanently disables the target and releases its event listeners.
     */
    destroy(): void {
        if (this.destroyed) {
            return;
        }

        this.unlisten();
        this.#host.replaceChildren();
        this.#applicationContext = null;
        this.destroyed = true;
    }
}
