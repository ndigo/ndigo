/**
 * Interceptor-denial contract: a {@link RouteHandlerInterceptor} may deny a.
 */
import { Route } from '@ndigo/router';

/**
 * The outcome of a denied `preHandle`. `statusCode` is the HTTP status the
 * platform adapter finalizes; `body` is a JSON-safe payload (never internal
 * detail) folded into the finalized problem document; `redirect` optionally
 * names a client-side redirect target.
 *
 * A `401` response carries `WWW-Authenticate: Bearer` by default. Set
 * {@link wwwAuthenticate} to a custom challenge (e.g. `'Basic realm="api"'`)
 * for another scheme, or to `null` to omit the header on cookie-session
 * routes.
 *
 * @example
 * ```ts
 * const denial: InterceptorDenial = { statusCode: 401, wwwAuthenticate: null };
 * ```
 */
export interface InterceptorDenial {
    /** HTTP status code for the finalized denial response (default `403`). */
    readonly statusCode?: number;
    /**
     * JSON-safe body fields merged into the finalized problem document (RFC
     * 9457 members/extension members). The HTTP status and a known status
     * `title` — plus the registered `type` on `401`/`403` — stay
     * framework-owned. Never include stack traces or internal detail. Ignored
     * for redirect and `<= 399` denials (which carry no body).
     */
    readonly body?: Record<string, unknown>;
    /** Optional redirect target for browser denials. */
    readonly redirect?: string;
    /**
     * `WWW-Authenticate` challenge for a `401` denial. Omitted defaults to
     * `'Bearer'`; `null` omits the header instead of advertising a bearer/OAuth
     * flow (use it for cookie-session routes).
     */
    readonly wwwAuthenticate?: string | null;
}

/** Route attribute key under which a denial outcome is stored after denial. */
export const INTERCEPTOR_DENIAL_ATTRIBUTE = '__interceptor:denial';

/**
 * Route attribute key under which the `Allow` header value is stored when a
 * path resolves but the request method matches none of its handlers (RFC
 * 9110 §15.5.6). The platform adapter finalizes the response as `405 Method Not Allowed` with this `Allow` value.
 */
export const METHOD_NOT_ALLOWED_ATTRIBUTE = '__mapping:methodNotAllowed';

/**
 * Records a method-mismatch on the route: the path exists but the request
 * method is not among the handlers' allowed methods.
 *
 * @param route - The route being resolved.
 * @param allow - The `Allow` header value (comma-separated methods).
 *
 * @example
 * ```ts
 * setMethodNotAllowed(route, 'GET, POST');
 * ```
 */
export function setMethodNotAllowed(route: Route, allow: string): void {
    route.attributes ??= {};
    route.attributes[METHOD_NOT_ALLOWED_ATTRIBUTE] = allow;
}

/**
 * Reads the recorded `Allow` value for a method-mismatch, if any.
 *
 * @param route - The resolved route.
 * @returns The `Allow` header value, or `null` when no method-mismatch occurred.
 *
 * @example
 * ```ts
 * const allow = getMethodNotAllowed(route);
 * ```
 */
export function getMethodNotAllowed(route: Route): string | null {
    return (route.attributes?.[METHOD_NOT_ALLOWED_ATTRIBUTE] as string | undefined) ?? null;
}

/** Well-known denial statuses. */
export const DENIAL_STATUS = {
    /** Not authenticated. */
    UNAUTHENTICATED: 401,
    /** Authenticated but insufficient permission. */
    FORBIDDEN: 403,
} as const;

/**
 * Creates an explicit {@link InterceptorDenial}.
 *
 * @param statusCode - HTTP status for the finalized denial (`401`/`403`).
 * @param options - Body, redirect, and optional 401 challenge for the denial outcome.
 * @returns The denial outcome.
 *
 * @example
 * ```ts
 * const denial = denialOf(403, { body: { error: 'forbidden' } });
 * ```
 */
export function denialOf(
    statusCode: number,
    options: { body?: Record<string, unknown>; redirect?: string; wwwAuthenticate?: string | null } = {}
): InterceptorDenial {
    return {
        statusCode,
        body: options.body,
        redirect: options.redirect,
        ...(options.wwwAuthenticate === undefined ? {} : { wwwAuthenticate: options.wwwAuthenticate }),
    };
}

/**
 * Stores a denial on the route so the platform adapter can finalize it.
 *
 * @param route - The route being processed.
 * @param denial - The denial to store.
 *
 * @example
 * ```ts
 * setInterceptorDenial(route, denialOf(403));
 * ```
 */
export function setInterceptorDenial(route: Route, denial: InterceptorDenial): void {
    route.attributes ??= {};
    route.attributes[INTERCEPTOR_DENIAL_ATTRIBUTE] = denial;
}

/**
 * Reads the denial stored on the route, if any.
 *
 * @param route - The route being processed.
 * @returns The stored denial, or `null`.
 *
 * @example
 * ```ts
 * const denial = getInterceptorDenial(route);
 * ```
 */
export function getInterceptorDenial(route: Route): InterceptorDenial | null {
    return (route.attributes?.[INTERCEPTOR_DENIAL_ATTRIBUTE] as InterceptorDenial | undefined) ?? null;
}

/**
 * Normalizes a `preHandle` outcome: `true` allows; `false` is the default
 * denial; an {@link InterceptorDenial} is an explicit denial (stored on the
 * route). Both denials return `false` for chain compatibility.
 *
 * @param route - The route being processed.
 * @param outcome - The interceptor's `preHandle` outcome.
 * @returns `true` when processing should continue.
 *
 * @example
 * ```ts
 * resolvePreHandleOutcome(route, false);
 * ```
 */
export function resolvePreHandleOutcome(route: Route, outcome: boolean | InterceptorDenial): boolean {
    if (outcome === true) return true;
    if (outcome === false) return false;
    setInterceptorDenial(route, outcome);
    return false;
}
