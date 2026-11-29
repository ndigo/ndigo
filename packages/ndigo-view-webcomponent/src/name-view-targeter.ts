/**
 * View targeters that select a destination from the view name.
 */
import type { ViewTargetSelector } from './selector-view-targeter';
import { SelectorViewTargeter, type SelectorViewTargeterOptions } from './selector-view-targeter';

/**
 * Maps a view name to a selector.
 *
 * The map form is the safe default: a view name is only a lookup key, never
 * interpolated into selector text. The function form receives the name and is
 * responsible for escaping it (`idSelector` is the short safe form).
 *
 * @example
 * ```ts
 * type _Alias = NameSelectorResolver;
 * ```
 */
export type NameSelectorResolver = Record<string, string> | ((viewName: string) => string | null | undefined);

/**
 * Targets the element named after the rendered view.
 *
 * @example
 * ```ts
 * import { NameViewTargeter, idSelector } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('div');
 * host.id = 'hello';
 * document.body.append(host);
 *
 * const targeter = new NameViewTargeter(idSelector);
 * const context = { route: new PathRoute('/'), viewName: 'hello', view: null, model: null, language: 'en-US' };
 * console.log(targeter.resolveViewTarget(context) !== null); // true
 * ```
 */
export class NameViewTargeter extends SelectorViewTargeter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NameViewTargeter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NameViewTargeter]"
     */
    get [Symbol.toStringTag](): string {
        return 'NameViewTargeter';
    }

    /**
     * Creates a name-driven targeter.
     *
     * @param selectors - A view-name → selector map, or a selector function.
     * @param options - Mount mode, event map, and document override.
     */
    constructor(selectors: NameSelectorResolver, options: SelectorViewTargeterOptions = {}) {
        const select: ViewTargetSelector = (context) => {
            const viewName = context.viewName;
            if (!viewName) {
                return null;
            }
            return typeof selectors === 'function' ? selectors(viewName) : (selectors[viewName] ?? null);
        };

        super(select, options);
    }
}
