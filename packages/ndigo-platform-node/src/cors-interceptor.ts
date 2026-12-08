/**
 * Server-side CORS enforcement for Node applications.
 */
import type { ServerResponse } from 'node:http';
import {
    ACCESS_CONTROL_ALLOW_CREDENTIALS,
    ACCESS_CONTROL_ALLOW_HEADERS,
    ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN,
    ACCESS_CONTROL_EXPOSE_HEADERS,
    ACCESS_CONTROL_MAX_AGE,
    ACCESS_CONTROL_REQUEST_METHOD,
    ORIGIN,
    VARY,
} from '@ndigo/http';
import { type InterceptorDenial, type RouteHandlerInterceptor, type ModelAndView, denialOf } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';
import { getNodeRequest, getNodeResponse } from './node-request';

/**
 * Configuration for the server-side CORS interceptor.
 *
 * @example
 * ```ts
 * const value = {} as CORSRouteHandlerInterceptorOptions;
 * ```
 */
export interface CORSRouteHandlerInterceptorOptions {
    /**
     * Allowed origins (scheme://host[:port], case-insensitive). Defaults to
     * `[]` — no cross-origin requests are allowed unless configured. Use
     * `['*']` for a public API WITHOUT credentials.
     */
    allowedOrigins?: string[];
    /**
     * Allowed methods for preflight. Defaults to
     * `['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']`.
     */
    allowedMethods?: string[];
    /**
     * Allowed request headers for preflight. Defaults to
     * `['Content-Type', 'Authorization', 'X-Requested-With']`.
     */
    allowedHeaders?: string[];
    /**
     * Whether credentialed requests are allowed. When `true`, `*` origins are
     * rejected at construction (a wildcard cannot be combined with
     * credentials) and the echoed origin is returned instead.
     */
    allowCredentials?: boolean;
    /** Headers exposed to browser JS via `Access-Control-Expose-Headers`. */
    exposedHeaders?: string[];
    /** Preflight cache lifetime in seconds (default 86400). */
    maxAgeSeconds?: number;
}

/** Preflight short-circuit: `OPTIONS` with `Access-Control-Request-Method`. */
const PREFLIGHT_STATUS = 204;

/** Default allowed methods. */
const DEFAULT_ALLOWED_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

/** Default allowed request headers. */
const DEFAULT_ALLOWED_HEADERS = ['Content-Type', 'Authorization', 'X-Requested-With'];

/**
 * A {@link RouteHandlerInterceptor} enforcing the configured CORS policy on
 * the Node HTTP pipeline: preflights are short-circuited with 204 and actual
 * responses receive the allow headers.
 *
 * @throws when `allowedOrigins: ['*']` is combined with
 *   `allowCredentials: true` — the browser forbids that combination and the
 *   misconfiguration must fail at startup, not at request time.
 *
 * @example
 * ```ts
 * import { IncomingMessage, ServerResponse } from 'node:http';
 * import { Socket } from 'node:net';
 * import { CORSRouteHandlerInterceptor, NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const cors = new CORSRouteHandlerInterceptor({ allowedOrigins: ['https://app.example'] });
 * const res = new ServerResponse(new IncomingMessage(new Socket()));
 * const route = new PathRoute('/api/items');
 * route.method = 'OPTIONS';
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = { headers: { origin: 'https://app.example', 'access-control-request-method': 'GET' }, body: {}, cookies: {}, session: {} };
 * route.attributes[NODE_RESPONSE_ATTRIBUTE] = res;
 *
 * const outcome = await cors.preHandle(route, undefined);
 * console.log(typeof outcome === 'object' ? outcome.statusCode : outcome); // 204
 * console.log(res.getHeader('access-control-allow-origin')); // 'https://app.example'
 * ```
 */
export class CORSRouteHandlerInterceptor implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CORSRouteHandlerInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CORSRouteHandlerInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'CORSRouteHandlerInterceptor';
    }

    readonly #allowedOrigins: string[];
    readonly #allowedMethods: string[];
    readonly #allowedHeaders: string[];
    readonly #allowCredentials: boolean;
    readonly #exposedHeaders: string[];
    readonly #maxAgeSeconds: number;
    readonly #allowAnyOrigin: boolean;

    constructor(options: CORSRouteHandlerInterceptorOptions = {}) {
        const allowedOrigins = (options.allowedOrigins ?? []).map((origin) => normalizeOrigin(origin));
        const allowCredentials = options.allowCredentials ?? false;

        if (allowCredentials && allowedOrigins.includes('*')) {
            throw new TypeError(
                "CORSRouteHandlerInterceptor: allowCredentials cannot be combined with a wildcard allowedOrigins ('*'). " +
                    'List explicit origins when credentials are enabled.'
            );
        }

        this.#allowedOrigins = allowedOrigins;
        this.#allowAnyOrigin = allowedOrigins.includes('*');
        this.#allowedMethods = options.allowedMethods ?? DEFAULT_ALLOWED_METHODS;
        this.#allowedHeaders = options.allowedHeaders ?? DEFAULT_ALLOWED_HEADERS;
        this.#allowCredentials = allowCredentials;
        this.#exposedHeaders = options.exposedHeaders ?? [];
        this.#maxAgeSeconds = options.maxAgeSeconds ?? 86_400;
    }

    /**
     * Attaches CORS headers and short-circuits preflight requests.
     *
     * @param route - The route being dispatched.
     * @param _handler - The route handler (unused).
     * @returns Whether to proceed, or a preflight denial.
     */
    async preHandle(route: Route, _handler: object | undefined): Promise<boolean | InterceptorDenial> {
        const res = getNodeResponse(route);
        if (!res || res.headersSent) return true;

        const request = getNodeRequest(route);
        const originHeader = request?.headers ? ORIGIN.get(request.headers) : null;
        const origin = typeof originHeader === 'string' ? normalizeOrigin(originHeader) : null;

        // No Origin → same-origin request: no CORS processing.
        if (origin === null) return true;
        // Disallowed origin → attach nothing; the browser enforces the block.
        if (!this.#allows(origin)) return true;

        this.#attachAllowHeaders(res, origin);

        const method = route.method ?? '';
        const requestedMethod = request?.headers ? ACCESS_CONTROL_REQUEST_METHOD.get(request.headers) : undefined;
        const isPreflight = method === 'OPTIONS' && typeof requestedMethod === 'string';

        if (isPreflight) {
            res.setHeader(ACCESS_CONTROL_ALLOW_METHODS.name, this.#allowedMethods.join(', '));
            res.setHeader(ACCESS_CONTROL_ALLOW_HEADERS.name, this.#allowedHeaders.join(', '));
            res.setHeader(ACCESS_CONTROL_MAX_AGE.name, String(this.#maxAgeSeconds));
            return denialOf(PREFLIGHT_STATUS);
        }

        return true;
    }

    /**
     * Ensures the allow headers reach actual (non-preflight) responses.
     *
     * @param route - The route being dispatched.
     * @param _handler - The route handler (unused).
     * @param _modelAndView - The produced model and view (unused).
     * @returns A promise that resolves once handled.
     */
    async postHandle(route: Route, _handler: object | undefined, _modelAndView: ModelAndView): Promise<void> {
        const res = getNodeResponse(route);
        if (!res || res.headersSent) return;
        const request = getNodeRequest(route);
        const originHeader = request?.headers ? ORIGIN.get(request.headers) : null;
        const origin = typeof originHeader === 'string' ? normalizeOrigin(originHeader) : null;
        if (origin !== null && this.#allows(origin)) {
            this.#attachAllowHeaders(res, origin);
        }
    }

    /**
     * Completion hook is not needed for CORS.
     *
     * @param _route - The dispatched route.
     * @param _handler - The handler that ran.
     * @param _error - The error raised, if any.
     * @returns A promise that resolves immediately.
     */
    async completeHandle(_route: Route, _handler: object | undefined, _error: Error | null): Promise<void> {
        // no-op
    }

    #allows(origin: string): boolean {
        return this.#allowAnyOrigin || this.#allowedOrigins.includes(origin);
    }

    #attachAllowHeaders(res: ServerResponse, origin: string): void {
        // Echo the actual origin (never `*` with credentials); always Vary on
        // Origin so shared caches do not serve a cross-origin response.
        res.setHeader(ACCESS_CONTROL_ALLOW_ORIGIN.name, this.#allowAnyOrigin && !this.#allowCredentials ? '*' : origin);
        // Extend (never overwrite) any existing `Vary` — other middleware
        // (static variants, compression, negotiation) may already key the
        // response on `Accept-Encoding`/`Accept`, and clobbering it would let
        // a shared cache replay the wrong representation (PLN-F8).
        appendVary(res, 'Origin');
        if (this.#allowCredentials) {
            res.setHeader(ACCESS_CONTROL_ALLOW_CREDENTIALS.name, 'true');
        }
        if (this.#exposedHeaders.length > 0) {
            res.setHeader(ACCESS_CONTROL_EXPOSE_HEADERS.name, this.#exposedHeaders.join(', '));
        }
    }
}

/** Normalizes an origin for comparison: lowercase, trailing slash stripped. */
function normalizeOrigin(origin: string): string {
    return origin.trim().toLowerCase().replace(/\/+$/, '');
}

/**
 * Appends a `Vary` token to any value already on the response, preserving
 * existing tokens. Token comparison is case-insensitive and the
 * result is deduplicated, so repeated `preHandle`/`postHandle` passes over the
 * same response never grow the header.
 *
 * @param res - The response whose `Vary` header is extended.
 * @param token - The field name to add (`Origin` for CORS).
 */
function appendVary(res: ServerResponse, token: string): void {
    const existing = res.getHeader(VARY.name);
    const tokens: string[] = [];
    if (Array.isArray(existing)) {
        for (const value of existing) {
            tokens.push(...String(value).split(','));
        }
    } else if (existing !== undefined) {
        tokens.push(...String(existing).split(','));
    }
    const trimmed = tokens.map((value) => value.trim()).filter((value) => value !== '');
    if (!trimmed.some((value) => value.toLowerCase() === token.toLowerCase())) {
        trimmed.push(token);
    }
    res.setHeader(VARY.name, trimmed.join(', '));
}
