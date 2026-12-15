/**
 * Resolves logical view names to EJS views with a prefix/suffix.
 */
import { AbstractPathBasedViewResolver, View } from '@ndigo/view';
import { MediaTypes } from '@ndigo/core';

import { EJSView, EJSViewOptions } from './ejs-view';

/**
 * Construction options for {@link EJSViewResolver}. Extends the shared view
 * options with the path framing this resolver applies around each name.
 *
 * @example
 * ```ts
 * const resolver = new EJSViewResolver({ prefix: 'views/', suffix: '.html' });
 * ```
 */
export interface EJSViewResolverOptions extends EJSViewOptions {
    /** Prefix applied before the resolved view name (e.g. `views/`). */
    prefix?: string;
    /** Suffix applied after the resolved view name (e.g. `.html`). */
    suffix?: string;
    /**
     * Names this resolver serves. When omitted, every name resolves (as long
     * as the template exists). In a composed resolver chain this allow-list is
     * the only guard: EJS resolves first-match, so an unrestricted EJS
     * resolver shadows every resolver after it.
     */
    viewNames?: (string | RegExp)[];
}

/**
 * Resolves logical view names to {@link EJSView} instances by applying a
 * prefix and suffix around the name (e.g. `views/` + name + `.html`).
 *
 * This is the Ndigo equivalent of the classic `InternalResourceViewResolver`: it
 * maps a controller's returned view name to a template on disk. Restrict the
 * names it serves by passing {@link EJSViewResolverOptions.viewNames} (or
 * setting {@link EJSViewResolver.viewNames}) to configure an allow-list; when
 * left null every existing template is resolved.
 *
 * View names are one flat namespace shared with every other resolver in a
 * chain: an EJS template named like another technology's view shadows it
 * (EJS resolves first-match). Give each technology distinct names or rely on
 * the allow-list.
 *
 * @example
 * ```ts
 * import { EJSView, EJSViewResolver } from '@ndigo/view-ejs';
 *
 * const resolver = new EJSViewResolver({ prefix: 'views/', suffix: '.html' });
 * const view = (await resolver.resolveViewName('home')) as EJSView;
 *
 * console.log(view.path); // 'views/home.html'
 * console.log(await resolver.resolveViewName('../secrets')); // null — `..` escapes the prefix
 * ```
 */
export class EJSViewResolver extends AbstractPathBasedViewResolver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "EJSViewResolver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object EJSViewResolver]"
     */
    get [Symbol.toStringTag](): string {
        return 'EJSViewResolver';
    }

    readonly #options: EJSViewResolverOptions;

    /**
     * Creates a new EJS view resolver.
     *
     * @param options - Engine, resource-loader, and path-framing options shared by resolved views.
     */
    constructor(options: EJSViewResolverOptions = {}) {
        super();
        this.mediaType = MediaTypes.TEXT_HTML?.withCharset('UTF-8') ?? null;
        if (options.prefix != null) {
            this.prefix = options.prefix;
        }
        if (options.suffix != null) {
            this.suffix = options.suffix;
        }
        if (options.viewNames != null) {
            this.viewNames = options.viewNames;
        }
        this.#options = options;
    }

    /**
     * Resolves a logical view name to an EJS view, applying the configured
     * prefix and suffix.
     *
     * @param name - The logical view name returned by the controller.
     * @param language - The negotiated language (used by view-name restrictions).
     * @returns The resolved EJS view, or `null` when the name is unsupported or unsafe.
     */
    protected async _loadView(name: string, language?: unknown): Promise<View | null> {
        if (this.viewNames && !this.supports(name, language)) {
            return null;
        }

        // A request-derived name must never escape the prefix: a
        // `..`/absolute/NUL name is unresolved (not-found), so the template
        // outside the views root is never read or evaluated.
        if (!this.isSafeViewName(name)) {
            return null;
        }

        const path = `${this.prefix}${name}${this.suffix}`;

        // A composed chain relies on a miss falling through to the next
        // resolver, but EJS would otherwise claim every name and fail only at
        // render. With a loader configured, a template that does not exist is
        // a miss. (An inline template needs no loader; without one the view
        // falls back to the application context at render time, which the
        // resolver cannot inspect.)
        if (this.#options.template === undefined && this.#options.loader !== undefined) {
            const resource = await this.#options.loader.getResource(path);
            if (!resource.exists) {
                return null;
            }
        }

        return new EJSView(path, {
            engine: this.#options.engine,
            loader: this.#options.loader,
            // The options type extends EJSViewOptions; dropping `template`
            // silently ignored an inline template configured on the resolver.
            ...(this.#options.template === undefined ? {} : { template: this.#options.template }),
        });
    }
}
