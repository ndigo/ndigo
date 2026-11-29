/**
 * View targeter that selects a destination from a route attribute.
 */
import type { ViewTargetSelector } from './selector-view-targeter';
import { SelectorViewTargeter, type SelectorViewTargeterOptions } from './selector-view-targeter';

/**
 * Options for {@link AttributeViewTargeter}.
 *
 * @example
 * ```ts
 * const value = {} as AttributeViewTargeterOptions;
 * ```
 */
export interface AttributeViewTargeterOptions extends SelectorViewTargeterOptions {
    /**
     * Route-attribute key holding the selector. Defaults to `viewTarget`.
     *
     * The value must be selector text from static configuration. Route
     * attributes can carry request-derived data, so never populate this key
     * from user input without escaping.
     */
    attribute?: string;
}

/**
 * Targets the element named by a route attribute.
 *
 * A handler or interceptor sets the attribute; the targeter reads it. When
 * the attribute is absent or is not a non-empty string, the targeter declines.
 *
 * @example
 * ```ts
 * import { AttributeViewTargeter } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('section');
 * host.id = 'settings-panel';
 * document.body.append(host);
 *
 * const route = new PathRoute('/settings');
 * route.attributes.viewTarget = '#settings-panel';
 *
 * const targeter = new AttributeViewTargeter();
 * const context = { route, viewName: 'settings', view: null, model: null, language: 'en-US' };
 * console.log(targeter.resolveViewTarget(context) !== null); // true
 * ```
 */
export class AttributeViewTargeter extends SelectorViewTargeter {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AttributeViewTargeter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AttributeViewTargeter]"
     */
    get [Symbol.toStringTag](): string {
        return 'AttributeViewTargeter';
    }

    /**
     * Creates an attribute-driven targeter.
     *
     * @param options - Attribute key, mount mode, event map, and document.
     */
    constructor(options: AttributeViewTargeterOptions = {}) {
        const { attribute = 'viewTarget', ...targeterOptions } = options;

        const select: ViewTargetSelector = (context) => {
            const value = context.route?.attributes?.[attribute];
            return typeof value === 'string' && value.length > 0 ? value : null;
        };

        super(select, targeterOptions);
    }
}
