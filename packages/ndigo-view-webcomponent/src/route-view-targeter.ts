/**
 * View targeter that selects a destination from the route path.
 */
import { URLGlobPathMatcher, type PathMatcher } from '@ndigo/core';
import type { ViewTargetSelector } from './selector-view-targeter';
import { SelectorViewTargeter, type SelectorViewTargeterInit } from './selector-view-targeter';

/**
 * Maps a route pattern to a selector.
 *
 * Patterns use the URL glob syntax the router uses (`*`, `**`, `?`,
 * character classes) against the slash-less `context.route.path` (`PathRoute('/report/q3').path`
 * is `'report/q3'`; root is `''`), and are consulted in declaration order — put
 * the most specific pattern first (`**` is the catch-all).
 *
 * @example
 * ```ts
 * type _Alias = RouteSelectorMap;
 * ```
 */
export type RouteSelectorMap = Record<string, string> | Map<string, string>;

/**
 * Options for {@link RouteViewTargeter}.
 *
 * @example
 * ```ts
 * const value = {} as RouteViewTargeterInit;
 * ```
 */
export interface RouteViewTargeterInit extends SelectorViewTargeterInit {
    /** The pattern matcher. Defaults to `URLGlobPathMatcher`. */
    pathMatcher?: PathMatcher;
}

/**
 * Targets the element configured for the current route path.
 *
 * @example
 * ```ts
 * import { RouteViewTargeter } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('aside');
 * host.id = 'sidebar';
 * document.body.append(host);
 *
 * const targeter = new RouteViewTargeter({ 'report/**': '#sidebar' });
 * const context = { route: new PathRoute('/report/q3'), viewName: null, view: null, model: null, language: 'en-US' };
 * console.log(targeter.resolveViewTarget(context) !== null); // true
 * ```
 */
export class RouteViewTargeter extends SelectorViewTargeter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RouteViewTargeter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RouteViewTargeter]"
     */
    get [Symbol.toStringTag](): string {
        return 'RouteViewTargeter';
    }

    /**
     * Creates a route-driven targeter.
     *
     * @param routes - Route pattern → selector entries.
     * @param init - Matcher override, mount mode, event map, and document.
     */
    constructor(routes: RouteSelectorMap, init: RouteViewTargeterInit = {}) {
        const { pathMatcher = new URLGlobPathMatcher(), ...targeterOptions } = init;
        const entries: [string, string][] = routes instanceof Map ? [...routes] : Object.entries(routes);

        const select: ViewTargetSelector = (context) => {
            const path = context.route?.path ?? '',
                length = entries.length;

            for (let index = 0; index < length; index++) {
                const [pattern, selector] = entries[index];
                if (pathMatcher.match(pattern, path)) {
                    return selector;
                }
            }

            return null;
        };

        super(select, targeterOptions);
    }
}
