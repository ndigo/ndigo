/**
 * Route-to-view-name translation contracts.
 */

import { Route } from '@ndigo/router';

/**
 * Translates a route into a view name.
 *
 * @example
 * ```ts
 * const translator: RouteToViewNameTranslator = new DefaultRouteToViewNameTranslator();
 * ```
 */
export interface RouteToViewNameTranslator {
    /**
     * Resolve the view name for a route.
     *
     * @param route - The current route.
     * @returns The resolved view name.
     */
    getViewName(route: Route): string;
}

const SLASH = '/';

/**
 * Default translator that derives a view name from the route path.
 *
 * @example
 * ```ts
 * import { DefaultRouteToViewNameTranslator } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * const translator = new DefaultRouteToViewNameTranslator();
 * translator.prefix = 'views';
 *
 * console.log(translator.getViewName({ path: '/users/42' } as Route)); // 'views/users/42'
 * ```
 */
export class DefaultRouteToViewNameTranslator implements RouteToViewNameTranslator {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DefaultRouteToViewNameTranslator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DefaultRouteToViewNameTranslator]"
     */
    get [Symbol.toStringTag](): string {
        return 'DefaultRouteToViewNameTranslator';
    }

    /**
     * Prefix added to every translated view name.
     */
    prefix!: string;

    /**
     * Separator used when rewriting the route path.
     */
    separator!: string;

    /**
     * Suffix added to every translated view name.
     */
    suffix!: string;

    /**
     * Create a translator with empty prefix and suffix.
     */
    constructor() {
        this.prefix = '';
        this.separator = SLASH;
        this.suffix = '';
    }

    /**
     * Translate a route path into a view name.
     *
     * @param route - The current route.
     * @returns The translated view name.
     */
    getViewName(route: Route): string {
        let viewName: string = `${this.prefix}${route.path}${this.suffix}`;

        if (this.separator !== SLASH) {
            viewName = viewName.replace(SLASH, this.separator);
        }

        return viewName;
    }
}
