/**
 * Applies security response headers.
 */
import helmet from 'helmet';
import type { HelmetOptions } from 'helmet';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PreHandleOutcome, RouteHandlerInterceptor } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';
import { getNodeRequest, NODE_RESPONSE_ATTRIBUTE } from './node-request';

/**
 * Per-request security-header middleware shape — Helmet's own
 * `(req, res, next)` signature, usable without Express.
 */
type HeaderMiddleware = (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;

/**
 * Configuration for the security-headers interceptor.
 *
 * `headers` mirrors Helmet's option surface: each key accepts `false` to
 * disable that header, `true`/omitted for the framework default, or the
 * header's own option object. Construction validates (malformed options
 * throw a TypeError — Helmet's behavior, moved to entry startup).
 *
 * @example
 * ```ts
 * const value = {} as SecurityHeadersRouteHandlerInterceptorOptions;
 * ```
 */
export interface SecurityHeadersRouteHandlerInterceptorOptions {
    /**
     * Master switch: `false` sends no security headers at all.
     * Default: `true`.
     */
    enabled?: boolean;
    /**
     * Per-header configuration (see the interface doc). Omitted = the full
     * framework default set.
     */
    headers?: HelmetOptions;
}

/**
 * The framework's default CSP `connect-src`: Helmet's defaults admit
 * `'self'` only. Per CSP3, `'self'` also covers WebSocket (`ws:`/`wss:`)
 * streams to the same host-origin, so a co-located WebSocket server needs
 * no widening.
 */
// `'self'` covers same-host WebSockets under CSP3. A socket server
// on a *different* host opts in by widening `connect-src` explicitly — e.g.
// `directives: { 'connect-src': ["'self'", 'wss://<ws-host>'] }` via
// `SecurityHeadersRouteHandlerInterceptorOptions.headers.contentSecurityPolicy` — never
// bare `ws:`/`wss:`, which admit connections to ANY origin.
const DEFAULT_CONNECT_SRC = ["'self'"];

/**
 * A {@link RouteHandlerInterceptor} that attaches the security-header set on
 * every HTTP response: Helmet middlewares built at construction and
 * invoked against the route's `ServerResponse` in `preHandle`.
 *
 * - **Default-on via `NodeAutoConfiguration` (the mapping prepends a default
 * instance, so every Node app gets the set without wiring) — the CORS
 * short-circuit and CSRF denial run after it, and the fallback chain covers
 * unmatched routes (404s and errors included).
 * - **CSP `connect-src` defaults to `'self'`**, which covers
 *   same-origin WebSocket streams under CSP3. A socket server on a different
 *   host opts in by widening `directives['connect-src']` to
 *   `wss://<ws-host>` via the Helmet `contentSecurityPolicy` option —
 *   explicitly, never bare `ws:`/`wss:`.
 * - Never denies: always returns `true`; skips when no response is attached
 *   (socket upgrades) or headers were already flushed.
 * - Error handling: middleware invocation failures propagate synchronously
 *   and surface through the pipeline's normal error path; header-writing is
 *   last-write-wins with app-level `setHeader` calls that run later.
 *
 * @example
 * ```ts
 * import { IncomingMessage, ServerResponse } from 'node:http';
 * import { Socket } from 'node:net';
 * import { NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE, SecurityHeadersRouteHandlerInterceptor } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const res = new ServerResponse(new IncomingMessage(new Socket()));
 * const route = new PathRoute('/');
 * route.attributes[NODE_REQUEST_ATTRIBUTE] = { headers: {}, body: {}, cookies: {}, session: {} };
 * route.attributes[NODE_RESPONSE_ATTRIBUTE] = res;
 *
 * console.log(await new SecurityHeadersRouteHandlerInterceptor().preHandle(route, undefined)); // true
 * console.log(res.getHeader('x-content-type-options')); // 'nosniff'
 * ```
 */
export class SecurityHeadersRouteHandlerInterceptor implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "SecurityHeadersRouteHandlerInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object SecurityHeadersRouteHandlerInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'SecurityHeadersRouteHandlerInterceptor';
    }

    readonly #middlewares: HeaderMiddleware[];

    /**
     * @param options - Header configuration (see
     *   {@link SecurityHeadersRouteHandlerInterceptorOptions}).
     */
    constructor(options: SecurityHeadersRouteHandlerInterceptorOptions = {}) {
        if (options.enabled === false) {
            this.#middlewares = [];
            return;
        }
        const headers = options.headers ?? {};
        const middlewares: HeaderMiddleware[] = [];

        // Content-Security-Policy — the default pins `connect-src` to
        // `'self'` explicitly (SEC-4, see DEFAULT_CONNECT_SRC); supplied
        // directives are the caller's full directive set unless they opt into
        // `useDefaults: true`.
        const csp = headers.contentSecurityPolicy;
        if (csp !== false) {
            middlewares.push(
                helmet.contentSecurityPolicy(
                    csp === true || csp === undefined
                        ? { useDefaults: true, directives: { 'connect-src': DEFAULT_CONNECT_SRC } }
                        : csp
                )
            );
        }

        const hsts = headers.strictTransportSecurity;
        if (hsts !== false) {
            middlewares.push(helmet.strictTransportSecurity(hsts === true || hsts === undefined ? undefined : hsts));
        }
        if (headers.xFrameOptions !== false) {
            middlewares.push(helmet.xFrameOptions());
        }
        if (headers.xContentTypeOptions !== false) {
            middlewares.push(helmet.xContentTypeOptions());
        }
        const referrer = headers.referrerPolicy;
        if (referrer !== false) {
            middlewares.push(helmet.referrerPolicy(referrer === true || referrer === undefined ? undefined : referrer));
        }
        const corp = headers.crossOriginResourcePolicy;
        if (corp !== false) {
            middlewares.push(helmet.crossOriginResourcePolicy(corp === true || corp === undefined ? undefined : corp));
        }
        const coop = headers.crossOriginOpenerPolicy;
        if (coop !== false) {
            middlewares.push(helmet.crossOriginOpenerPolicy(coop === true || coop === undefined ? undefined : coop));
        }
        if (headers.originAgentCluster !== false) {
            middlewares.push(helmet.originAgentCluster());
        }
        const dnsPrefetch = headers.xDnsPrefetchControl;
        if (dnsPrefetch !== false) {
            middlewares.push(
                helmet.xDnsPrefetchControl(dnsPrefetch === true || dnsPrefetch === undefined ? undefined : dnsPrefetch)
            );
        }
        if (headers.xDownloadOptions !== false) {
            middlewares.push(helmet.xDownloadOptions());
        }
        const permitted = headers.xPermittedCrossDomainPolicies;
        if (permitted !== false) {
            middlewares.push(
                helmet.xPermittedCrossDomainPolicies(
                    permitted === true || permitted === undefined ? undefined : permitted
                )
            );
        }
        if (headers.xXssProtection !== false) {
            middlewares.push(helmet.xXssProtection());
        }
        if (headers.xPoweredBy !== false) {
            middlewares.push(helmet.xPoweredBy());
        }

        this.#middlewares = middlewares;
    }

    /**
     * Attaches the configured headers to the route's response (CORS-interceptor
     * idiom: response resolved from the route attributes). Skips when no
     * response is attached or the head was already flushed (e.g. socket
     * upgrades). Always allows the request through.
     *
     * @param route - The route being dispatched.
     * @param _handler - The route handler (unused).
     * @returns Whether to proceed.
     */
    async preHandle(route: Route, _handler: object | undefined): Promise<PreHandleOutcome> {
        if (this.#middlewares.length === 0) {
            return true;
        }
        const res = route.attributes?.[NODE_RESPONSE_ATTRIBUTE] as ServerResponse | undefined;
        if (!res || res.headersSent) {
            return true;
        }
        const request = getNodeRequest(route);
        if (!request) {
            return true;
        }
        // Helmet's middlewares type `req` as IncomingMessage but read nothing
        // off it under static directive configuration (no nonce/report
        // function directives) — the framework's normalized NodeRequest fills
        // the slot for signature compatibility.
        const req = request as unknown as IncomingMessage;
        for (const middleware of this.#middlewares) {
            middleware(req, res, () => undefined);
        }
        return true;
    }

    /**
     * Header interceptor: nothing to finalize.
     *
     * @returns Nothing.
     */
    postHandle(): void | Promise<void> {
        // Header interceptor: nothing to finalize.
    }

    /**
     * Header interceptor: nothing to finalize (errors already carry the
     * headers — written in preHandle before any denial/failure path).
     *
     * @returns Nothing.
     */
    completeHandle(): void | Promise<void> {
        // Header interceptor: nothing to finalize (errors already carry the
        // headers — written in preHandle before any denial/failure path).
    }
}
