/**
 * Route attribute keys and helpers.
 */
import type { Route } from './route';

/**
 * Route attribute carrying the request-scoped `AbortSignal`.
 *
 * Platform adapters set it when building a route: the signal aborts when the
 * client disconnects or the server's shutdown deadline forces in-flight
 * requests closed. It is the standard cancellation protocol for work in
 * progress — downstream calls (service client, ORM, AI) should derive from it.
 *
 * The value is omitted on routes built by hand-rolled test doubles.
 */
export const REQUEST_SIGNAL_ATTRIBUTE = 'requestSignal';

/**
 * Reads the request-scoped `AbortSignal` a platform adapter attached.
 *
 * @param route - The current route.
 * @returns The signal, or `undefined` when the platform did not set one.
 *
 * @example
 * ```ts
 * const signal = getRequestSignal(route);
 * if (signal?.aborted) {
 *     return;
 * }
 * ```
 */
export const getRequestSignal = (route: Route): AbortSignal | undefined =>
    route.attributes?.[REQUEST_SIGNAL_ATTRIBUTE] as AbortSignal | undefined;

/**
 * Route attribute carrying the raw `Accept-Language` header value. Platform
 * adapters set it when building a route so language negotiation stays
 * transport-agnostic (consumed by language resolvers).
 */
export const ACCEPT_LANGUAGE_ATTRIBUTE = 'acceptLanguage';

/**
 * Route attribute carrying the resolved request language. Dispatchers write
 * the language after negotiation so views, templates, and islands can
 * format and look up messages consistently for the request.
 */
export const LANGUAGE_ATTRIBUTE = 'language';

/**
 * Route attribute carrying the requested theme name. Platform adapters set it
 * from transport input (a cookie, typically) when building a route so theme
 * negotiation stays transport-agnostic (consumed by theme resolvers).
 *
 * The value is untrusted: resolvers normalize it before use.
 */
export const REQUESTED_THEME_ATTRIBUTE = 'requestedTheme';

/**
 * Route attribute carrying the negotiated theme name. Dispatchers write the
 * theme after negotiation so views and server-rendered shells can emit
 * `data-theme` and the matching token CSS for the request.
 */
export const THEME_ATTRIBUTE = 'theme';

/**
 * Records the negotiated request language on the route.
 *
 * Dispatchers call this after negotiation so views and templates can format
 * consistently for the request. No-op on attribute-less routes (partial
 * hand-rolled routes, test doubles).
 *
 * @param route - The current route.
 * @param language - The resolved language tag.
 */
export const applyNegotiatedLanguage = (route: Route, language: string): void => {
    if (route.attributes) {
        route.attributes[LANGUAGE_ATTRIBUTE] = language;
    }
};

/**
 * Records the negotiated request theme on the route.
 *
 * Dispatchers call this after negotiation so views and server-rendered shells
 * can select the matching visual theme. No-op on attribute-less routes
 * (partial hand-rolled routes, test doubles).
 *
 * @param route - The current route.
 * @param theme - The resolved theme name.
 */
export const applyNegotiatedTheme = (route: Route, theme: string): void => {
    if (route.attributes) {
        route.attributes[THEME_ATTRIBUTE] = theme;
    }
};
