/**
 * Session cookie construction and mutation.
 */
import type { ServerResponse } from 'node:http';
import type { Route } from '@ndigo/router';
import { HTTPHeaders } from '@ndigo/http';
import { IllegalStateError } from '@ndigo/core';
import { NODE_RESPONSE_ATTRIBUTE } from './node-request';

/**
 * The session cookie name for opaque server sessions.
 *
 * Carries the `__Host-` security prefix: browsers
 * accept such a cookie only when it is `Secure`, `Path=/` and `Domain`-less,
 * which pins it to the exact origin and defeats cookie tossing / planting from
 * a sibling subdomain or a non-`Secure` look-alike. Both constraints are
 * satisfied by {@link buildSessionCookie}; a name that must trade them away
 * (e.g. the localhost demo over plain HTTP) can opt out through
 * {@link SessionCookieOptions.name}.
 */
export const SESSION_COOKIE = '__Host-ndigo-session';

/**
 * Options for the session cookie.
 *
 * @example
 * ```ts
 * const value = {} as SessionCookieOptions;
 * ```
 */
export interface SessionCookieOptions {
    /**
     * Add the `Secure` attribute. Default `true` — same posture as the
     * CSRF cookie: over plain HTTP the cookie would be transmitted in
     * clear. Set `false` for localhost dev only.
     */
    secure?: boolean;
    /**
     * Cookie name escape hatch for deployments (migrations, dev over plain
     * HTTP). Defaults to {@link SESSION_COOKIE}. A `__Host-`-prefixed name
     * with `secure: false` is invalid by construction and fails loudly —
     * choose an unprefixed name (and set it consistently when reading).
     */
    name?: string;
}

/**
 * Fails loudly on a cookie configuration the browser would reject: the
 * `__Host-` prefix mandates `Secure` (alongside `Path=/` and no `Domain`,
 * both always true here). Emitting the cookie anyway would silently drop it.
 */
function assertValidCookie(name: string, secure: boolean): void {
    if (name.startsWith('__Host-') && !secure) {
        throw new IllegalStateError(
            `Cookie "${name}" carries the __Host- prefix, which requires the Secure attribute. ` +
                'Enable Secure, or set `name` to an unprefixed cookie name for plain-HTTP deployments.'
        );
    }
}

/**
 * Builds the `Set-Cookie` value for a session token:
 * `__Host-ndigo-session=<token>; HttpOnly; SameSite=Lax; Path=/[; Secure]`.
 * The name is configurable via `options.name`.
 *
 * @throws When a `__Host-`-prefixed `name` is combined
 * with `secure: false` (the browser would reject the cookie).
 *
 * @param token - The session token.
 * @param options - Cookie name/security options.
 * @returns The `Set-Cookie` value.
 *
 * @example
 * ```ts
 * buildSessionCookie();
 * ```
 */
export function buildSessionCookie(token: string, options: SessionCookieOptions = {}): string {
    const name = options.name ?? SESSION_COOKIE;
    const secure = options.secure ?? true;
    assertValidCookie(name, secure);
    const attributes = ['HttpOnly', 'SameSite=Lax', 'Path=/'];
    if (secure) attributes.push('Secure');
    return HTTPHeaders.SET_COOKIE.buildValue(name, token, attributes);
}

/**
 * Builds the `Set-Cookie` value that expires the session cookie
 * immediately (`Max-Age=0` + epoch `Expires`) under the same name and
 * `Secure`/`Path` attributes it was set with (no `Domain`).
 *
 * @throws When a `__Host-`-prefixed `name` is combined
 * with `secure: false` (the browser would reject the clear).
 *
 * @param options - Cookie name/security options.
 * @returns The expiring `Set-Cookie` value.
 *
 * @example
 * ```ts
 * buildSessionCookieClear();
 * ```
 */
export function buildSessionCookieClear(options: SessionCookieOptions = {}): string {
    const name = options.name ?? SESSION_COOKIE;
    const secure = options.secure ?? true;
    assertValidCookie(name, secure);
    const attributes = ['HttpOnly', 'SameSite=Lax', 'Path=/'];
    if (secure) attributes.push('Secure');
    attributes.push('Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    return HTTPHeaders.SET_COOKIE.buildValue(name, '', attributes);
}

/**
 * Sets the session cookie on the request's node response. No-op after
 * headers were sent or without a response.
 *
 * @param route - The current route.
 * @param token - The session token.
 * @param options - Cookie name/security options.
 *
 * @example
 * ```ts
 * setSessionCookie();
 * ```
 */
export function setSessionCookie(route: Route, token: string, options?: SessionCookieOptions): void {
    const response = getNodeResponse(route);
    if (response && !response.headersSent) {
        appendSetCookie(response, buildSessionCookie(token, options));
    }
}

/**
 * Clears the session cookie on the request's node response. No-op after
 * headers were sent or without a response. Pass the same `name`/`secure`
 * options used to set the cookie so the clear targets it exactly.
 *
 * @param route - The current route.
 * @param options - Cookie name/security options.
 *
 * @example
 * ```ts
 * clearSessionCookie();
 * ```
 */
export function clearSessionCookie(route: Route, options?: SessionCookieOptions): void {
    const response = getNodeResponse(route);
    if (response && !response.headersSent) {
        appendSetCookie(response, buildSessionCookieClear(options));
    }
}

/**
 * Appends a `Set-Cookie` value instead of replacing what is already queued.
 *
 * `response.setHeader('Set-Cookie', value)` drops earlier cookies (CSRF,
 * theme, a second session cookie); Node expects an array when a response
 * carries more than one.
 *
 * @param response - The node response.
 * @param cookie - The `Set-Cookie` value to append.
 */
function appendSetCookie(response: ServerResponse, cookie: string): void {
    const name = HTTPHeaders.SET_COOKIE.name;
    const existing = response.getHeader(name);
    if (existing === undefined) {
        response.setHeader(name, cookie);
        return;
    }
    const queued = Array.isArray(existing) ? existing.map(String) : [String(existing)];
    queued.push(cookie);
    response.setHeader(name, queued);
}

function getNodeResponse(route: Route): ServerResponse | undefined {
    return route.attributes?.[NODE_RESPONSE_ATTRIBUTE] as ServerResponse | undefined;
}
