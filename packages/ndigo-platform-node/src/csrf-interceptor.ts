/**
 * CSRF protection for Node applications (Double-Submit Cookie pattern).
 *
 * The default cookie name is `__Host-`-prefixed (`__Host-ndigo-csrf`):
 * browsers only accept a `__Host-` cookie when it is `Secure`, `Path=/`,
 * and carries no `Domain` attribute — the interceptor's defaults satisfy
 * all three. The prefix pins the cookie to the exact host, so a sibling
 * subdomain (or any origin able to set cookies for a parent domain) cannot
 * toss a forged token into the double-submit comparison. Overriding
 * `cookieName` with a non-prefixed name gives the pinning up — only do so
 * when every sibling subdomain is trusted. Dropping `Secure`/`Path=/` (or
 * adding a `Domain`) while keeping the prefix makes browsers reject the
 * cookie outright, so mutating requests fail closed.
 */
import { timingSafeEqual } from 'node:crypto';
import { randomToken } from '@ndigo/util';
import { Route } from '@ndigo/router';
import { RouteHandlerInterceptor } from '@ndigo/dispatcher';
import { HTTPHeaders } from '@ndigo/http';
import { getNodeRequest, getNodeResponse, NodeRequest } from './node-request';
import { ProblemTypes } from '@ndigo/http';
import { writeProblem } from './problem-details';

/**
 * The cookie name holding the CSRF token.
 *
 * `__Host-`-prefixed (Secure + `Path=/` + no `Domain` are required by
 * browsers for the prefix; the defaults here provide them) so a sibling
 * subdomain cannot overwrite the cookie — see the module docs.
 */
export const CSRF_COOKIE = '__Host-ndigo-csrf';

/** Mutating HTTP methods that require CSRF validation. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH', 'QUERY']);

/** Whether `path` is one of the prefixes or below one (segment-aware). */
const coversPath = (path: string, prefixes: readonly string[]): boolean =>
    prefixes.some((prefix) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));

/**
 * Route attribute carrying the token the interceptor resolved for this
 * request (read from the cookie, or freshly minted). Read it with
 * {@link csrfToken}.
 */
export const CSRF_TOKEN_ATTRIBUTE = 'csrfToken';

/**
 * Reads the CSRF token the interceptor resolved for this request.
 *
 * Safe requests mint the cookie when absent, so a form handler can render the
 * token on first visit without re-implementing the cookie attributes.
 *
 * @param route - The current route.
 * @returns The token, or `undefined` when the interceptor did not cover it.
 *
 * @example
 * ```ts
 * import { csrfToken } from '@ndigo/platform-node';
 * import type { Route } from '@ndigo/router';
 *
 * declare const route: Route;
 * const token = csrfToken(route); // undefined when the interceptor did not cover this route
 * ```
 */
export function csrfToken(route: Route): string | undefined {
    const value = route.attributes?.[CSRF_TOKEN_ATTRIBUTE];
    return typeof value === 'string' ? value : undefined;
}

/** Header used to echo the token back (a constant from the \@ndigo/http vocabulary). */
const CSRF_HEADER = String(HTTPHeaders.X_CSRF_TOKEN);

/**
 * Options for the CSRF interceptor.
 *
 * @example
 * ```ts
 * const value = {} as CSRFRouteHandlerInterceptorInit;
 * ```
 */
export interface CSRFRouteHandlerInterceptorInit {
    /**
     * Cookie name; defaults to `'__Host-ndigo-csrf'`. A name without the
     * `__Host-` prefix gives up the sibling-subdomain cookie-tossing
     * protection — see the module docs.
     */
    cookieName?: string;
    /** Body/form field accepted as an alternative to the header. */
    fieldName?: string;
    /** Header name; defaults to `X-CSRF-Token`. */
    headerName?: string;
    /** Cookie attributes appended to the Set-Cookie value. Defaults to `'SameSite=Lax; Secure; Path=/'`. */
    cookieOptions?: string;
    /** Token length in bytes (default 32; must be an integer in 16–1024). */
    tokenBytes?: number;
    /**
     * Path prefixes this interceptor covers; omitted covers every route. Use
     * it when only some handlers need CSRF (a browser form next to a JSON
     * API): the interceptor then neither mints nor validates elsewhere.
     */
    paths?: readonly string[];
    /**
     * Path prefixes to leave alone. Wins over {@link paths}.
     */
    excludePaths?: readonly string[];
}

/**
 * A {@link RouteHandlerInterceptor} enforcing double-submit-cookie CSRF.
 *
 * Register on a handler mapping alongside the logging interceptor:
 *
 * ```ts
 * const mapping = new RadixMetadataHandlerMapping();
 * mapping.interceptors.push(new CSRFRouteHandlerInterceptor());
 * ```
 *
 * @example
 * ```ts
 * import { IncomingMessage, ServerResponse } from 'node:http';
 * import { Socket } from 'node:net';
 * import { CSRFRouteHandlerInterceptor, NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const res = new ServerResponse(new IncomingMessage(new Socket()));
 * const route = new PathRoute('/checkout');
 * route.method = 'GET';
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = { headers: {}, body: {}, cookies: {}, session: {} };
 * route.attributes[NODE_RESPONSE_ATTRIBUTE] = res;
 *
 * console.log(new CSRFRouteHandlerInterceptor().preHandle(route)); // true
 * console.log(String(res.getHeader('set-cookie')).startsWith('__Host-ndigo-csrf=')); // true
 * ```
 */
export class CSRFRouteHandlerInterceptor implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CSRFRouteHandlerInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CSRFRouteHandlerInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'CSRFRouteHandlerInterceptor';
    }

    #cookieName: string;
    #fieldName: string;
    #headerName: string;
    #cookieOptions: string;
    #tokenBytes: number;
    #paths: readonly string[] | undefined;
    #excludePaths: readonly string[];

    /**
     * Creates the CSRF interceptor.
     *
     * @param init - Interceptor options.
     */
    constructor(init: CSRFRouteHandlerInterceptorInit = {}) {
        this.#cookieName = init.cookieName ?? CSRF_COOKIE;
        this.#fieldName = init.fieldName ?? 'csrf_token';
        this.#headerName = init.headerName ?? CSRF_HEADER;
        // `Secure` by default: on HTTPS deployments served alongside an HTTP
        // listener, a cookie without it would be transmitted in clear.
        this.#cookieOptions = init.cookieOptions ?? 'SameSite=Lax; Secure; Path=/';
        this.#tokenBytes = init.tokenBytes ?? 32;
        this.#paths = init.paths;
        this.#excludePaths = init.excludePaths ?? [];
        if (!Number.isInteger(this.#tokenBytes) || this.#tokenBytes < 16 || this.#tokenBytes > 1024) {
            throw new RangeError(
                `CSRFRouteHandlerInterceptor tokenBytes must be an integer between 16 and 1024, received ${String(this.#tokenBytes)}`
            );
        }
    }

    /** No post-processing — CSRF is a pre-handler concern. */
    postHandle(): void {
        // No post-processing — CSRF is a pre-handler concern.
    }

    /** No completion hook needed. */
    completeHandle(): void {
        // No completion hook needed.
    }

    /**
     * Validates the request's CSRF token for mutating methods, issuing the
     * cookie on first (safe) visit.
     *
     * @param route - The current route.
     * @returns `false` (with a 403 written) when the token is missing/mismatched.
     */
    preHandle(route: Route): boolean {
        if (!this.#appliesTo(route.path)) {
            return true;
        }
        const request = getNodeRequest(route);

        // The token lives in the session cookie. If absent, mint one and issue it.
        const cookie = request?.cookies?.[this.#cookieName];
        const token = cookie || this.#issueToken(route, request);
        if (route.attributes) {
            route.attributes[CSRF_TOKEN_ATTRIBUTE] = token;
        }

        const method = route.method;
        if (!method || !MUTATING_METHODS.has(method)) {
            return true;
        }

        const submitted =
            request?.headers?.[this.#headerName.toLowerCase()] ??
            (typeof request?.body === 'object' && request.body !== null
                ? (request.body[this.#fieldName] as string | undefined)
                : undefined);

        // Constant-time compare of the bearer secret. Both buffers are
        // constructed first and compared by BYTE length: a length guard on
        // the JS strings would pass a same-character-count multibyte value
        // (`é`.repeat(43)) whose UTF-8 encoding is longer, and
        // `timingSafeEqual` throws `RangeError` on unequal buffer lengths —
        // turning a clean 403 into a 500.
        const submittedBuffer = typeof submitted === 'string' && submitted.length > 0 ? Buffer.from(submitted) : null;
        const tokenBuffer = Buffer.from(token);
        if (submittedBuffer !== null && submittedBuffer.length === tokenBuffer.length) {
            if (timingSafeEqual(submittedBuffer, tokenBuffer)) {
                return true;
            }
        }

        this.#reject(route, 'Invalid CSRF token');
        return false;
    }

    /**
     * Whether this interceptor covers the path (`excludePaths` wins over
     * `paths`; no `paths` covers everything).
     */
    #appliesTo(path: string): boolean {
        if (coversPath(path, this.#excludePaths)) {
            return false;
        }
        return this.#paths === undefined || coversPath(path, this.#paths);
    }

    /**
     * Issues a fresh CSRF cookie (via `Set-Cookie`) and returns the token.
     */
    #issueToken(route: Route, request: NodeRequest | undefined): string {
        const token = randomToken(this.#tokenBytes);
        const res = getNodeResponse(route);
        if (res && !res.headersSent) {
            res.setHeader(
                HTTPHeaders.SET_COOKIE.name,
                HTTPHeaders.SET_COOKIE.buildValue(this.#cookieName, token, [this.#cookieOptions])
            );
        }
        return token;
    }

    /**
     * Writes a 403 problem document for a rejected request.
     */
    #reject(route: Route, reason: string): void {
        const res = getNodeResponse(route);
        if (res && !res.headersSent) {
            writeProblem(res, {
                type: ProblemTypes.forbidden,
                title: 'Forbidden',
                status: 403,
                detail: reason,
            });
        }
    }
}
