/**
 * Route attribute keys and helpers.
 */
import { HTTPHeader, type HeaderRecord } from '@ndigo/http';
import type { Route } from './route';

const EMPTY_HEADERS: HeaderRecord = Object.freeze({});

/**
 * Route attribute carrying the request headers as a lower-cased Node-style
 * record. Platform adapters populate it when building a route so views and
 * handlers read headers without importing a platform package.
 */
export const REQUEST_HEADERS_ATTRIBUTE = 'requestHeaders';

/**
 * Reads the request headers a platform adapter attached to the route.
 *
 * @param route - The current route.
 * @returns The header record, or an empty record when the platform did not
 *   attach one.
 *
 * @example
 * ```ts
 * const headers = getRequestHeaders(route);
 * console.log(headers['accept']);
 * ```
 */
export const getRequestHeaders = (route: Route): HeaderRecord =>
    (route.attributes?.[REQUEST_HEADERS_ATTRIBUTE] as HeaderRecord | undefined) ?? EMPTY_HEADERS;

/**
 * Reads a single request header (case-insensitive) from the route.
 *
 * Multi-value headers are joined with `", "`.
 *
 * @param route - The current route.
 * @param name - The header name (for example `If-None-Match` or `Accept`).
 * @returns The header value, or `null` when absent.
 *
 * @example
 * ```ts
 * const ifNoneMatch = getRequestHeader(route, 'If-None-Match');
 * ```
 */
export const getRequestHeader = (route: Route, name: string): string | null =>
    new HTTPHeader(name).get(getRequestHeaders(route));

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
