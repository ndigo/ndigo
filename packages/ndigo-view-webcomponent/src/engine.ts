/**
 * DOM view target that renders into a host node.
 */
import { EventBridgeViewTarget } from '@ndigo/view';
import { like } from '@ndigo/util/types';

import { Route } from '@ndigo/router';
import { BoundedCache, IllegalStateError } from '@ndigo/core';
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
 * Repeated identical markup commits are no-ops, parsed markup is reused from
 * a bounded cache, and event listeners stay bound until the event map or
 * application context changes.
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
    /** Event map the binder is attached for; `null` when nothing is bound. */
    #boundEventMap: Record<string, string> | null = null;
    /** Application context the binder is attached for. */
    #boundContext: EventEmitter | null = null;
    /** Parsed markup reused by cloning on repeated renders (bounded). */
    #parsedMarkup = new BoundedCache<string, HTMLTemplateElement>({ maxSize: 16, policy: 'lru' });
    /** Markup currently in the host, or `null` when the host contents are unknown. */
    #lastMarkup: string | null = null;
    /** The child nodes the last markup commit appended, to validate the memo. */
    #lastCommittedNodes: Node[] = [];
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
        // Explicit configuration always re-binds; only commits are idempotent.
        this.unlisten();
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
        // Explicit configuration always re-binds; only commits are idempotent.
        this.unlisten();
        this.listen();
    }

    /**
     * Installs DOM event listeners for the current event map.
     *
     * Idempotent for an unchanged event map and application context: a
     * commit never rebinds listeners that are already attached. Call
     * {@link unlisten} (or change the map/context) to force a rebind.
     */
    listen(): void {
        if (this.destroyed) {
            return;
        }

        const applicationContext = this.#applicationContext;
        if (!applicationContext) {
            return;
        }

        if (this.#boundEventMap === this.#eventMap && this.#boundContext === applicationContext) {
            return;
        }

        this.unlisten();
        this.#boundEventMap = this.#eventMap;
        this.#boundContext = applicationContext;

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
        this.#boundEventMap = null;
        this.#boundContext = null;
    }

    /**
     * Prepares the target for a new render pass by clearing existing content.
     * Event listeners live on the host and stay bound.
     *
     * @param route - The active route associated with the render pass.
     * @throws When the target has already been destroyed.
     */
    prepare(route: Route): void {
        void route;
        if (this.destroyed) {
            throw new IllegalStateError('Cannot prepare a destroyed DOMElementViewTarget.');
        }
        // Listeners live on the host, not on its children, so replacing the
        // content must not tear down the event bridge that commit() reuses.
        this.#host.replaceChildren();
        this.#lastMarkup = null;
        this.#lastCommittedNodes = [];
    }

    /**
     * Commits rendered output to the host node and re-enables event bridging.
     *
     * A string is parsed as HTML and appended as a fragment (views that render
     * template strings, such as `StringTemplateView`, produce fragment markup).
     * Consecutive identical markup is a no-op, and parsed markup is reused from
     * a bounded cache, so repeated renders neither re-parse nor replace the
     * subtree. A single existing child whose tag name matches the output is
     * reused by updating its model instead of being replaced, so web component
     * model updates drive re-rendering in place.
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

        // An element commit bypasses the markup memo: the host content and the
        // model-driven child state are no longer what the last string commit
        // produced.
        this.#lastMarkup = null;
        this.#lastCommittedNodes = [];
        const element = output as HTMLElement,
            children = this.#host.children;

        if (children.length === 1) {
            const existing = children[0] as HTMLElement;
            if (
                existing.tagName !== undefined &&
                element.tagName !== undefined &&
                existing.tagName.toLowerCase() === element.tagName.toLowerCase() &&
                // Only a model-aware child re-renders from the assignment; a
                // plain same-tag element would silently keep the old subtree.
                'model' in existing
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
        // Re-committing identical markup is a no-op only while the host still
        // holds exactly what this target committed: another target or
        // component code may have mutated it since.
        if (this.#lastMarkup === markup && this.#holdsCommittedContent()) {
            this.listen();
            return;
        }

        const ownerDocument = (this.#host as Node).ownerDocument ?? (this.#host as Document);
        let template = this.#parsedMarkup.get(markup);
        if (template === undefined) {
            template = ownerDocument.createElement('template');
            template.innerHTML = markup;
            this.#parsedMarkup.set(markup, template);
        }

        this.prepare(route);
        // A template's content is consumed on append, so clone the cached parse.
        this.#host.appendChild(template.content.cloneNode(true));
        this.#lastMarkup = markup;
        this.#lastCommittedNodes = [...this.#host.childNodes];
        this.listen();
    }

    /**
     * Whether the host still holds exactly the nodes the last markup commit
     * appended (same count, same identities, same order).
     *
     * @returns `true` when the markup memo is still valid.
     */
    #holdsCommittedContent(): boolean {
        const committed = this.#lastCommittedNodes;
        const children = this.#host.childNodes;
        if (committed.length === 0 || children.length !== committed.length) {
            return false;
        }
        for (let index = 0; index < committed.length; index++) {
            if (children[index] !== committed[index]) {
                return false;
            }
        }
        return true;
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
        this.#lastMarkup = null;
        this.#lastCommittedNodes = [];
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
        this.#parsedMarkup.clear();
        this.#lastMarkup = null;
        this.#lastCommittedNodes = [];
        this.#applicationContext = null;
        this.destroyed = true;
    }
}
