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
}

/**
 * Resolves logical view names to {@link EJSView} instances by applying a
 * prefix and suffix around the name (e.g. `views/` + name + `.html`).
 *
 * This is the Ndigo equivalent of the classic `InternalResourceViewResolver`: it
 * maps a controller's returned view name to a template on disk. Restrict the
 * names it serves by setting {@link EJSViewResolver.viewNames}; when left null
 * every name is resolved.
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

        return new EJSView(`${this.prefix}${name}${this.suffix}`, {
            engine: this.#options.engine,
            loader: this.#options.loader,
            // The options type extends EJSViewOptions; dropping `template`
            // silently ignored an inline template configured on the resolver.
            ...(this.#options.template === undefined ? {} : { template: this.#options.template }),
        });
    }
}
