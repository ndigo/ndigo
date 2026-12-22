/**
 * Resolver that maps a view name to an `IslandView` (AD — view resolution.
 */
import { AbstractPathBasedViewResolver } from './view-resolver.js';
import { View } from './view.js';
import { IslandView } from './island-view.js';
import { customElementNamePattern, isValidCustomElementName } from './island-marker.js';

/**
 * Configuration for {@link IslandViewResolver}.
 *
 * @example
 * ```ts
 * const value = {} as IslandViewResolverInit;
 * ```
 */
export interface IslandViewResolverInit {
    /**
     * Name filter. When set, only names matching these patterns resolve;
     * everything else falls through the resolver chain. Defaults to the
     * {@link isValidCustomElementName} predicate so a default resolver claims
     * only valid, non-reserved custom-element tags — never every view name.
     */
    viewNames?: (string | RegExp)[];
}

/**
 * Resolves view names to `IslandView` markers.
 *
 * Only names matching {@link IslandViewResolverInit.viewNames} (by default
 * the {@link isValidCustomElementName} predicate) resolve; every other name
 * returns `null` so the resolver chain continues (there is no implicit
 * fallback — an unmatched name is only served if a later resolver claims it,
 * otherwise the dispatcher's usual not-found path applies).
 *
 * @example
 * ```ts
 * import { IslandView, IslandViewResolver } from '@ndigo/view';
 *
 * const resolver = new IslandViewResolver();
 * const view = (await resolver.resolveViewName('todo-app')) as IslandView;
 *
 * console.log(view.tagName); // 'todo-app'
 * console.log(await resolver.resolveViewName('bold')); // null — not a custom-element name
 * ```
 */
export class IslandViewResolver extends AbstractPathBasedViewResolver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "IslandViewResolver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object IslandViewResolver]"
     */
    get [Symbol.toStringTag](): string {
        return 'IslandViewResolver';
    }

    /**
     * Whether the resolver is applying its built-in custom-element predicate
     * (no explicit `viewNames` option was supplied).
     */
    readonly #usesDefaultFilter: boolean;

    /**
     * Creates an island resolver with an optional name filter.
     *
     * @param init - Name filter options.
     */
    constructor(init: IslandViewResolverInit = {}) {
        super();
        this.viewNames = init.viewNames ?? [customElementNamePattern];
        this.#usesDefaultFilter = init.viewNames === undefined;
    }

    /**
     * Returns whether this resolver claims the given name.
     *
     * With the default filter, a name must be a valid, non-reserved
     * custom-element tag ({@link isValidCustomElementName}) — reserved names
     * like `font-face` are NOT claimed and fall through as `null` instead of
     * reaching `new IslandView(...)`, which would throw. An explicit
     * `viewNames` filter keeps its own (string/RegExp) semantics.
     *
     * @param name - The view name to test.
     * @param language - Optional locale hint (unused — tags are locale-free).
     * @returns `true` when the name should resolve to an `IslandView`.
     */
    override supports(name: string, language?: unknown): boolean {
        if (!super.supports(name, language)) {
            return false;
        }
        return this.#usesDefaultFilter ? isValidCustomElementName(name) : true;
    }

    /**
     * Loads the `IslandView` for a name.
     *
     * @param name - The view name to resolve.
     * @param language - Optional locale hint (unused — tags are locale-free).
     * @returns The view, or `null` when filtered out.
     */
    protected async _loadView(name: string, language?: unknown): Promise<View | null> {
        if (!this.supports(name, language)) {
            return null;
        }
        return new IslandView(name);
    }
}
