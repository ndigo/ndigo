/**
 * The model-and-view result type.
 */

import { type ProducerView, View, ViewTarget } from '@ndigo/view';

/**
 * A view model: a keyed object, a map, or a bare array. The array form exists
 * for views whose model is the document itself (A2UI serializes its message
 * array), so handlers do not need a cast.
 */
type Model<T = unknown> = { [key: string]: T } | Map<string, T> | readonly unknown[];

/**
 * Optional, additive settings for a {@link ModelAndView}.
 *
 * @example
 * ```ts
 * const opts: ModelAndViewInit = { status: 201 };
 * ```
 */
export interface ModelAndViewInit {
    /**
     * Destination for this result, bypassing the dispatcher's targeter chain.
     *
     * Supplying a target here is the decentralized placement path: the handler
     * (or the view it returns) decides where the output lands. It must be a
     * {@link ViewTarget} instance — never a selector — so request-derived
     * values cannot reach a DOM lookup.
     */
    viewTarget?: ViewTarget;
}

/**
 * Holds a view plus its optional model data.
 *
 * @example
 * ```ts
 * import { ModelAndView } from '@ndigo/dispatcher';
 *
 * const result = new ModelAndView('orders/list', { orders: ['A-1'] });
 *
 * console.log(result.viewName); // 'orders/list'
 * console.log(result.hasView); // true
 * ```
 */
export class ModelAndView {
    /**
     * Model data supplied to the view.
     */
    model!: Model | null;

    /**
     * Resolved view name, when known.
     */
    viewName: string | null = null;

    /**
     * Resolved view instance, when known. May be a {@link ProducerView}: the
     * document platforms write its render result themselves (the errors
     * guide's custom-envelope pattern).
     */
    view: View | ProducerView | null;

    /**
     * Explicit destination for this result, when the handler supplied one.
     */
    viewTarget?: ViewTarget;

    /**
     * Whether this instance has either a view name or view object.
     */
    get hasView(): boolean {
        // `typeof null === 'object'`, so a null view must be compared, not
        // probed — and an empty name is no name.
        return (typeof this.viewName === 'string' && this.viewName.length > 0) || this.view != null;
    }

    get [Symbol.toStringTag](): string {
        return `ModelAndView:${this.viewName}`;
    }

    /**
     * Create a model and view pair.
     *
     * @param view - The view name, view instance, or producer view
     *   (response-document producing — see the errors guide's custom
     *   envelope pattern).
     * @param model - Optional model data to expose to the view.
     * @param init - Optional placement settings ({@link ModelAndViewInit.viewTarget}).
     */
    constructor(view: View | ProducerView | string, model: object | null = null, init: ModelAndViewInit = {}) {
        if (typeof view === 'string') {
            this.viewName = view;
            this.view = null;
        } else {
            // A realized view is authoritative: no shipped view sets
            // `AbstractView.name`, and populating `viewName` from it would let
            // the resolver chain replace the instance the handler built.
            this.view = view;
        }

        if (model) {
            // Interfaces have no implicit index signature, so a named view
            // model needs the cast even though every object is readable by key.
            this.model = model as Model;
        }

        if (init.viewTarget) {
            this.viewTarget = init.viewTarget;
        }
    }
}
