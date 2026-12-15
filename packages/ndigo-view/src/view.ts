/**
 * The view contract, abstract bases, and rendering lifecycle.
 */
import { AsNameAware } from '@ndigo/factory';
import {
    IllegalStateError,
    JSONObject,
    KeypathConverter,
    KeypathToken,
    MediaType,
    MediaTypes,
    Serializable,
    createNull,
    Null,
} from '@ndigo/core';
import { AsApplicationContextAware } from '@ndigo/context';
import type { ApplicationContext } from '@ndigo/context';
import { QueryString, MatrixString } from '@ndigo/http';
import { ROUTER } from '@ndigo/router';
import type { Route } from '@ndigo/router';

import { ViewTarget } from './view-target.js';

const keypathConverter = new KeypathConverter();

/** Keys that must never be read through a template expression. */
const UNSAFE_TEMPLATE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Reads one path segment from a template model, own properties only.
 *
 * Template placeholders are data-driven: `{{constructor}}` or `{{__proto__}}`
 * must not reach the prototype chain, and an array access must be a real
 * integer index. `length` stays readable because arrays own it.
 */
function readTemplateProperty(value: unknown, key: string | number): unknown {
    if (typeof key === 'string' && UNSAFE_TEMPLATE_KEYS.has(key)) {
        return undefined;
    }
    if (Array.isArray(value)) {
        if (key === 'length') {
            return value.length;
        }
        const index = typeof key === 'number' ? key : Number(key);
        return Number.isInteger(index) && index >= 0 && index < value.length ? value[index] : undefined;
    }
    if (typeof value === 'object' && value !== null) {
        return Object.hasOwn(value, key) ? (value as Record<PropertyKey, unknown>)[key] : undefined;
    }
    return undefined;
}

/**
 * View for a web interaction. Implementations are responsible for rendering content, and exposing the model. A single view exposes multiple model attributes.
 *
 * View implementations may differ widely. This interface is designed to avoid restricting the range of possible implementations.
 *
 * They are likely to be instantiated by a `ViewResolver` .
 *
 * @example
 * ```ts
 * const value = {} as View;
 * ```
 */
export interface View {
    /**
     * The media type of the view.
     */
    mediaType: MediaType | null;
    /**
     * Indicates if the view has been destroyed.
     */
    destroyed?: boolean;
    /**
     * Destroys the view, releasing any resources.
     */
    destroy?(): void | Promise<void>;
    /**
     * Render the view given the specified model.
     * @param model - The data model.
     * @param request - The current request.
     * @param target - The optional view target.
     *
     * @example
     * ```ts
     * await view.render(model, request, target);
     * ```
     */
    render(model: unknown, request: unknown, target?: ViewTarget): void | Promise<void>;
}

/**
 * Abstract base class for {@link View|`View`} implementations. Subclasses need to implement the actual rendering.
 *
 * @example
 * ```ts
 * import { AbstractView, type ViewTarget } from '@ndigo/view';
 * import type { Route } from '@ndigo/router';
 *
 * class GreetingView extends AbstractView {
 *     protected _renderView(model: unknown, request: unknown, target?: ViewTarget): void {
 *         void target?.commit(`<h1>Hello ${String(model)}</h1>`, model, request as Route);
 *     }
 * }
 *
 * const view = new GreetingView();
 * const target = { prepare: () => {}, commit: (output: unknown) => console.log(output), clear: () => {} };
 *
 * await view.render('Ada', null, target); // '<h1>Hello Ada</h1>'
 * console.log(view.destroyed); // false
 * ```
 */
export abstract class AbstractView extends AsNameAware(AsApplicationContextAware(Null)) implements Serializable, View {
    /**
     * Indicates if the view has been destroyed.
     */
    destroyed: boolean;
    /**
     * The media type of the view.
     */
    mediaType: MediaType | null;
    /**
     * The name of the view.
     */
    name!: string;

    /**
     * Returns the string tag for this view.
     * @returns The string tag.
     */
    get [Symbol.toStringTag](): string {
        return `View:${this.name}`;
    }

    constructor() {
        super();
        this.destroyed = false;
        this.mediaType = MediaTypes.TEXT_HTML?.withCharset('UTF-8') ?? null;
    }

    /**
     * Destroys the view, releasing any resources.
     */
    destroy(): void {
        if (this.destroyed) {
            return;
        }

        this.destroyed = true;
    }

    /**
     * Render the view given the specified model.
     * @param model - The data model.
     * @param request - The current request.
     * @param target - The optional view target.
     */
    async render(model: unknown, request: unknown, target?: ViewTarget): Promise<void> {
        if (this.destroyed) {
            return;
        }

        const viewModel = this._createViewModel(model, request);
        await this._renderView(viewModel, request, target);
    }

    /**
     * Returns a JSON representation of the view.
     * @returns A JSON object representing the view.
     */
    toJSON(): JSONObject {
        const json: JSONObject = createNull();
        json.name = this.name;
        json.mediaType = this.mediaType?.toJSON() ?? null;
        return json;
    }

    /**
     * Returns a string representation of the view.
     * @returns A string representing the view.
     */
    toString(): string {
        return this.name;
    }

    /**
     * Creates the view model from the given model and request.
     * @param model - The data model.
     * @param request - The current request.
     * @returns The created view model.
     */
    protected _createViewModel(model: unknown, request: unknown): unknown {
        return model;
    }

    /**
     * Renders the view with the given view model, request, and optional target.
     * @param viewModel - The view model.
     * @param request - The current request.
     * @param target - The optional view target.
     */
    protected abstract _renderView(viewModel: unknown, request: unknown, target?: ViewTarget): void | Promise<void>;
}

/**
 * Abstract base class for path-based views.
 *
 * @example
 * ```ts
 * import { AbstractPathBasedView } from '@ndigo/view';
 *
 * class DocsView extends AbstractPathBasedView {
 *     protected _renderView(): void {}
 * }
 *
 * const view = new DocsView('/docs/intro');
 *
 * console.log(view.path); // '/docs/intro'
 * console.log(Object.prototype.toString.call(view)); // '[object PathBasedView:/docs/intro]'
 * ```
 */
export abstract class AbstractPathBasedView extends AbstractView {
    /**
     * The path associated with the view.
     */
    path!: string;

    get [Symbol.toStringTag](): string {
        return `PathBasedView:${this.path}`;
    }

    constructor(path: string | null = null) {
        super();
        if (path) {
            Reflect.defineProperty(this, 'path', {
                value: path,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    }

    /**
     * Returns a JSON representation of the path-based view.
     * @returns A JSON object representing the path-based view.
     */
    toJSON(): JSONObject {
        const json = super.toJSON();
        json.path = this.path;
        return json;
    }
}

/**
 * Abstract base class for template-based views.
 *
 * @example
 * ```ts
 * import { AbstractTemplateView, type ViewTarget } from '@ndigo/view';
 * import type { Route } from '@ndigo/router';
 *
 * class PlainView extends AbstractTemplateView {
 *     protected _renderTemplate(templateModel: unknown, request: unknown, target?: ViewTarget): void {
 *         void target?.commit(`<p>${String(templateModel)}</p>`, templateModel, request as Route);
 *     }
 * }
 *
 * const target = { prepare: () => {}, commit: (output: unknown) => console.log(output), clear: () => {} };
 *
 * await new PlainView().render('Hello', null, target); // '<p>Hello</p>'
 * ```
 */
export abstract class AbstractTemplateView extends AbstractPathBasedView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractTemplateView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractTemplateView]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractTemplateView';
    }

    /**
     * Creates the template model from the view model.
     * @param viewModel - The view model.
     * @param request - The current request.
     * @returns The template model.
     */
    protected _projectViewModel(viewModel: unknown, request: unknown): unknown {
        return viewModel;
    }

    /**
     * Renders the template with the given template model and request.
     * @param templateModel - The template data model.
     * @param request - The current request.
     * @param target - The optional view target.
     */
    protected abstract _renderTemplate(
        templateModel: unknown,
        request: unknown,
        target?: ViewTarget
    ): void | Promise<void>;

    /**
     * Renders the view with the given view model.
     *
     * @param viewModel - The view model to render.
     * @param request - The current request.
     * @param target - The optional view target (required for rendering).
     */
    protected async _renderView(viewModel: unknown, request: unknown, target?: ViewTarget): Promise<void> {
        if (!target) throw new IllegalStateError('View requires a ViewTarget to render.');

        const templateModel = this._projectViewModel(viewModel, request);
        await this._renderTemplate(templateModel, request, target);
    }
}

/**
 * View that reroutes to an absolute, context relative, or current request relative route.
 *
 * @example
 * ```ts
 * import { RerouteView } from '@ndigo/view';
 * import { GenericApplicationContext } from '@ndigo/context';
 * import { ROUTER } from '@ndigo/router';
 *
 * const context = new GenericApplicationContext('app');
 * context.setValue(ROUTER, {
 *     route: '/',
 *     callback: () => {},
 *     refresh: () => {},
 *     navigate: (path: string) => console.log(path), // '/login?next=%2Fhome'
 * });
 *
 * const view = new RerouteView('/login?');
 * view.setApplicationContext(context);
 * await view.render({ next: '/home' }, null);
 * ```
 */
export class RerouteView extends AbstractPathBasedView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RerouteView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RerouteView]"
     */
    get [Symbol.toStringTag](): string {
        return 'RerouteView';
    }

    /**
     * The application context, provided by the mixin via `setApplicationContext`.
     * Declared here so TypeScript can see it through the mixin inheritance chain.
     */
    declare readonly applicationContext?: ApplicationContext;

    /**
     * Indicates if the reroute path is context relative.
     */
    contextRelative: boolean;

    /**
     * Creates a new RerouteView.
     * @param path - The path to reroute to.
     * @param contextRelative - True if the path is context relative, false otherwise.
     */
    constructor(path: string, contextRelative: boolean = false) {
        super(path);
        this.contextRelative = contextRelative;
    }

    /**
     * Creates the target path for rerouting.
     * @param model - The data model.
     * @param request - The current request.
     * @returns The created target path.
     */
    protected _createTargetPath(model: unknown, request: unknown): string {
        const data: string = this.contextRelative ? MatrixString.stringify(model) : QueryString.stringify(model);
        return `${this.path}${data}`;
    }

    /**
     * Renders the view by rerouting to the target path.
     *
     * Delegates navigation to the registered `Router` when available (via the application context).
     * Falls back to `history.pushState` for environments where no router is registered.
     *
     * @param viewModel - The view model.
     * @param request - The current request.
     * @param target - The optional view target.
     */
    protected _renderView(viewModel: unknown, request: unknown, target?: ViewTarget): void {
        const targetPath: string = this._createTargetPath(viewModel, request);
        const router = this.applicationContext?.getValue(ROUTER);

        if (router?.navigate) {
            void router.navigate(targetPath);
        } else if (typeof history !== 'undefined') {
            history.pushState(undefined, '', targetPath);
        }
    }
}

/**
 * Renders a simple string template into HTML by replacing \{\{variable\}\} placeholders.
 *
 * **Warning — RAW interpolation, security-sensitive.** Model values are
 * interpolated into the output without any HTML escaping. If a model value can
 * be influenced by end users, an unescaped `<script>`/attribute payload could
 * execute in the browser (stored/reflected XSS). Callers **must** pre-escape
 * HTML for any model value that is not fully trusted before passing it to this
 * view (or render user HTML through a dedicated slot like EJS `<%- … %>`). This
 * is a known, documented gap — see
 * `docs/migrations/2026-06-18_CONTENT_NEGOTIATION_AND_TEMPLATE_VIEW_CONTRACT.md`.
 * This view renders HTML snippets (e.g. `{{title}}` → `&lt;em&gt;Hi&lt;/em&gt;`)
 * and intentionally does not encode, so escaping is the caller's responsibility.
 *
 * @param path - The URL path for this view.
 *
 * @example
 * ```ts
 * import { StringTemplateView } from '@ndigo/view';
 * import { PathRoute } from '@ndigo/router';
 *
 * const view = new StringTemplateView('/greeting');
 * view.template = '<h1>Hello {{name}}</h1>';
 *
 * const target = { prepare: () => {}, commit: (output: unknown) => console.log(output), clear: () => {} };
 *
 * await view.render({ name: 'Ada' }, new PathRoute('/greeting'), target);
 * // '<h1>Hello Ada</h1>'
 * ```
 */
export class StringTemplateView extends AbstractTemplateView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "StringTemplateView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object StringTemplateView]"
     */
    get [Symbol.toStringTag](): string {
        return 'StringTemplateView';
    }

    /**
     * The template string to render.
     *
     * Supports simple Jinja-like syntax: \{\{variable\}\}, \{\{items[0].title\}\}, etc.
     */
    template!: string;

    /** Template source the compiled parts were produced from. */
    #compiledSource: string | null = null;
    /** Compiled template: literal runs interleaved with keypath token lists. */
    #compiledParts: Array<string | KeypathToken[]> | null = null;

    /**
     * Creates a new StringTemplateView.
     * @param path - The URL path for this view.
     */
    constructor(path: string | null = null) {
        super(path);
    }

    /**
     * Renders the template with the given template model and request.
     *
     * @param templateModel - The rendered template model.
     * @param request - The current request.
     * @param target - The view target (required for rendering).
     */
    protected async _renderTemplate(templateModel: unknown, request: unknown, target?: ViewTarget): Promise<void> {
        if (!target) throw new IllegalStateError('View requires a ViewTarget.');

        const html = this.#renderTemplate(this.template, templateModel);
        // The view target's commit slot expects the route; the request is what the view pipeline supplies.
        await target.commit(html, templateModel, request as Route);
    }

    /**
     * Renders the template string by replacing \{\{variable\}\} placeholders.
     *
     * Supports:
     *   - \{\{var\}\} for simple variables
     *   - \{\{items[0].title\}\} for nested property and array access
     */
    #renderTemplate(template: string, model: unknown): string {
        let parts = this.#compiledParts;
        if (parts === null || this.#compiledSource !== template) {
            parts = this.#compiledParts = this.#compileTemplate(template);
            this.#compiledSource = template;
        }

        let output = '';
        for (const part of parts) {
            if (typeof part === 'string') {
                output += part;
                continue;
            }
            // Support nested property access, including bracket indices:
            // {{a.b.c}}, {{items[0].title}}
            let value = model;
            for (const token of part) {
                value = readTemplateProperty(value, token);
                if (value === undefined) break;
            }
            output += String(value ?? '');
        }
        return output;
    }

    /**
     * Splits a template into literal runs and parsed keypaths once, so a
     * repeated render does not re-scan placeholders or re-parse their paths.
     */
    #compileTemplate(template: string): Array<string | KeypathToken[]> {
        const parts: Array<string | KeypathToken[]> = [];
        const placeholders = /\{\{([^}]+)\}\}/g;
        let lastIndex = 0;
        for (let match = placeholders.exec(template); match !== null; match = placeholders.exec(template)) {
            if (match.index > lastIndex) {
                parts.push(template.slice(lastIndex, match.index));
            }
            const trimmed = String(match[1]).trim();
            // Fall back to dotted traversal for keys that are not valid keypaths.
            parts.push(keypathConverter.convert(trimmed) ?? trimmed.split('.'));
            lastIndex = match.index + match[0].length;
        }
        if (lastIndex < template.length) {
            parts.push(template.slice(lastIndex));
        }
        return parts;
    }
}
