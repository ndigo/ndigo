/**
 * Server-rendered island markup with hydratable model payloads.
 */
import { FrameworkError } from '@ndigo/core';
import type { Route } from '@ndigo/router';
import { LANGUAGE_ATTRIBUTE } from '@ndigo/router';
import { AbstractTemplateView } from './view';
import { ViewTarget } from './view-target';
import { escapeAttributeValue, isValidCustomElementName, serializeModel } from './island-marker';

/**
 * Construction options for {@link IslandView}.
 *
 * @example
 * ```ts
 * const value = {} as IslandViewInit;
 * ```
 */
export interface IslandViewInit {
    /**
     * Trusted, author/design-system-supplied markup rendered inside a
     * Declarative Shadow DOM `<template shadowrootmode="open">` wrapper
     * (Baseline since 2024).
     *
     * **Trusted markup only — never user input.** The value is interpolated
     * raw into the generated markup (exactly like an inline template), so an
     * untrusted value would be a direct XSS vector. Its purpose is
     * content-first paint — the first byte of HTML shows real content instead
     * of an empty element — and third-party components that cannot
     * server-render. Browsers parse the template into a real shadow root
     * before any script runs; `hydrateIslands()` then upgrades the element in
     * place and the component's first render replaces this fallback.
     */
    shadowHtml?: string;
}

/**
 * A server-rendered HTML view for partial hydration ("islands").
 *
 * Renders an inert custom-element marker carrying the serialized view model:
 *
 * ```html
 * <my-element data-ndigo-island data-ndigo-model="&quot;{...}&quot;"></my-element>
 * ```
 *
 * When {@link IslandViewInit.shadowHtml} is supplied, the marker also
 * carries a declarative shadow root so the first paint shows real content:
 *
 * ```html
 * <my-element data-ndigo-island data-ndigo-model="&quot;{...}&quot;"><template shadowrootmode="open">…fallback…</template></my-element>
 * ```
 *
 * It is fully server-safe (no `customElements`, no DOM, no component-module
 * import): it serializes only the model into markup. On the client,
 * `hydrateIslands()` (from `@ndigo/view-webcomponent`) finds the marker,
 * adopts the parser-created shadow root (when present) or constructs the
 * element, sets `.model`, and lets `connectedCallback` run.
 *
 * @example
 * ```ts
 * import { IslandView } from '@ndigo/view';
 *
 * const view = new IslandView('todo-list');
 * const target = {
 *     prepare: () => {},
 *     commit: (output: unknown) => console.log(output),
 *     clear: () => {},
 * };
 *
 * await view.render({ count: 3 }, null, target);
 * // <todo-list data-ndigo-island data-ndigo-locale="" data-ndigo-model="{&quot;count&quot;:3}"></todo-list>
 * ```
 */
export class IslandView extends AbstractTemplateView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "IslandView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object IslandView]"
     */
    get [Symbol.toStringTag](): string {
        return 'IslandView';
    }

    /**
     * The custom element tag name hydrated on the client.
     */
    readonly tagName: string;

    /**
     * Trusted first-paint markup for a declarative shadow root, when supplied.
     */
    readonly shadowHtml: string | undefined;

    /**
     * Creates an island view for the given custom element tag.
     *
     * The tag name is interpolated raw into the rendered markup, so it is
     * validated against the custom-element grammar here — construction fails
     * loudly instead of emitting attacker-controlled markup.
     *
     * @param name - The custom element tag name.
     * @param init - Island rendering options ({@link IslandViewInit.shadowHtml}).
     * @throws When `name` is not a valid custom-element name.
     */
    constructor(name: string, init: IslandViewInit = {}) {
        super();
        if (!isValidCustomElementName(name)) {
            throw new FrameworkError(
                `IslandView requires a valid custom-element tag name (lowercase, hyphenated, non-reserved): received "${name}".`
            );
        }
        this.tagName = name;
        this.shadowHtml = init.shadowHtml;
    }

    /**
     * Renders the island markup: the element tag with the serialized model.
     *
     * @param templateModel - The view model to serialize.
     * @param request - The current request (unused).
     * @param target - The view target to commit the HTML string to.
     */
    protected async _renderTemplate(templateModel: unknown, request: unknown, target?: ViewTarget): Promise<void> {
        if (!target) {
            throw new FrameworkError('IslandView requires a ViewTarget to render.');
        }

        // The resolved request language rides along so the hydrated element
        // can format identically to the server-rendered output.
        // Escaped like the model: the attribute sits in generated markup and
        // the value may originate from request headers.
        const rawLocale = (request as Route | null)?.attributes?.[LANGUAGE_ATTRIBUTE];
        const locale = typeof rawLocale === 'string' ? rawLocale : '';

        // `shadowHtml` is trusted markup (see {@link IslandViewInit.shadowHtml});
        // it is deliberately NOT escaped — the browser parses it into a real
        // shadow root, giving the island a content-first paint.
        const shadowRoot =
            this.shadowHtml != null ? `<template shadowrootmode="open">${this.shadowHtml}</template>` : '';

        const html = `<${this.tagName} data-ndigo-island data-ndigo-locale="${escapeAttributeValue(locale)}" data-ndigo-model="${serializeModel(templateModel)}">${shadowRoot}</${this.tagName}>`;
        // The view target's commit slot expects the route; the request is what the view pipeline supplies.
        await target.commit(html, templateModel, request as Route);
    }
}
