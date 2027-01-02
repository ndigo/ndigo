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
 * Per-route resolver for additional CSP `connect-src` sources. May return the
 * sources synchronously or as a promise; called from `preHandle`.
 *
 * @example
 * ```ts
 * const resolver: SecurityHeadersConnectSrcResolver = (route) =>
 *     route.path.startsWith('/auth/oidc') ? ["'self'", 'https://id.example.com'] : [];
 * ```
 */
export type SecurityHeadersConnectSrcResolver = (route: Route) => readonly string[] | Promise<readonly string[]>;

/** Resolved or deferred extra CSP `connect-src` sources. */
type ConnectSrcConfig = readonly string[] | Promise<readonly string[]> | SecurityHeadersConnectSrcResolver;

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
 * const value = {} as SecurityHeadersRouteHandlerInterceptorInit;
 * ```
 */
export interface SecurityHeadersRouteHandlerInterceptorInit {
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
    /**
     * Extra CSP `connect-src` sources merged into the emitted
     * `Content-Security-Policy` header after Helmet writes it. Accepts a static
     * list, a promise of one, or a per-route resolver (sync or async). Sources
     * are exact CSP source expressions (`'self'`, `https://id.example.com`,
     * `wss://ws.example.com`); duplicates are removed and existing tokens are
     * preserved. When the policy has no `connect-src` directive, one is added
     * seeded with `'self'` plus the extra sources. Resolve provider origins
     * once at boot (for example with `resolveOidcConnectSources` from
     * `@ndigo/auth-client`) instead of rewriting headers in handlers. Ignored
     * when CSP is disabled or no `Content-Security-Policy` header is emitted.
     */
    connectSrc?: readonly string[] | Promise<readonly string[]> | SecurityHeadersConnectSrcResolver;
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
// `SecurityHeadersRouteHandlerInterceptorInit.headers.contentSecurityPolicy` — never
// bare `ws:`/`wss:`, which admit connections to ANY origin.
const DEFAULT_CONNECT_SRC = ["'self'"];

function isSourceList(value: unknown): value is readonly string[] {
    return Array.isArray(value);
}

function isPromiseLike(value: unknown): value is PromiseLike<readonly string[]> {
    return typeof value === 'object' && value !== null && typeof (value as PromiseLike<unknown>).then === 'function';
}

function normalizeConnectSources(sources: readonly string[]): readonly string[] {
    if (!isSourceList(sources)) {
        throw new TypeError('SecurityHeadersRouteHandlerInterceptor connectSrc must resolve to an array');
    }
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const source of sources) {
        if (typeof source !== 'string') {
            throw new TypeError('SecurityHeadersRouteHandlerInterceptor connectSrc entries must be strings');
        }
        const value = source.trim();
        if (value.length === 0 || /[\s;]/.test(value)) {
            throw new TypeError(
                `SecurityHeadersRouteHandlerInterceptor connectSrc source must be one CSP source token, got ${JSON.stringify(source)}`
            );
        }
        if (!seen.has(value)) {
            seen.add(value);
            normalized.push(value);
        }
    }
    return normalized;
}

function extendCspPolicy(policy: string, sources: readonly string[]): string {
    const directives = policy
        .split(';')
        .map((directive) => directive.trim())
        .filter((directive) => directive.length > 0);
    let widened = false;
    const updated = directives.map((directive) => {
        const match = /^connect-src\b(.*)$/i.exec(directive);
        if (match === null) {
            return directive;
        }
        widened = true;
        const tokens = (match[1] ?? '')
            .trim()
            .split(/\s+/)
            .filter((token) => token.length > 0 && token !== "'none'");
        const present = new Set(tokens);
        for (const source of sources) {
            if (!present.has(source)) {
                tokens.push(source);
                present.add(source);
            }
        }
        return `connect-src ${tokens.join(' ')}`;
    });
    if (!widened) {
        // No connect-src to extend: seed with the framework default so
        // same-origin fetches stay allowed alongside the added sources.
        const tokens = ["'self'"];
        const present = new Set(tokens);
        for (const source of sources) {
            if (!present.has(source)) {
                tokens.push(source);
                present.add(source);
            }
        }
        updated.push(`connect-src ${tokens.join(' ')}`);
    }
    return updated.join('; ');
}

function widenCspConnectSrc(
    header: string | readonly string[] | undefined,
    sources: readonly string[]
): string | string[] | undefined {
    if (header === undefined) {
        return undefined;
    }
    if (sources.length === 0) {
        return Array.isArray(header) ? [...header] : (header as string);
    }
    if (Array.isArray(header)) {
        return header.map((value) => extendCspPolicy(String(value), sources));
    }
    return extendCspPolicy(String(header), sources);
}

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
 *   explicitly, never bare `ws:`/`wss:`. The additive `connectSrc` option
 *   merges extra origins (static, promised, or per-route) into whichever
 *   `connect-src` directive Helmet emitted, preserving the rest of the policy.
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
    readonly #connectSrc: ConnectSrcConfig | undefined;

    /**
     * @param init - Header configuration (see
     *   {@link SecurityHeadersRouteHandlerInterceptorInit}).
     */
    constructor(init: SecurityHeadersRouteHandlerInterceptorInit = {}) {
        if (init.enabled === false) {
            this.#middlewares = [];
            this.#connectSrc = undefined;
            return;
        }
        let connectSrc: ConnectSrcConfig | undefined;
        if (init.connectSrc !== undefined) {
            if (typeof init.connectSrc === 'function') {
                connectSrc = init.connectSrc;
            } else if (isPromiseLike(init.connectSrc)) {
                connectSrc = Promise.resolve(init.connectSrc).then((sources) => normalizeConnectSources(sources));
            } else if (isSourceList(init.connectSrc)) {
                connectSrc = normalizeConnectSources(init.connectSrc);
            } else {
                throw new TypeError(
                    'SecurityHeadersRouteHandlerInterceptor connectSrc must be an array, promise, or resolver function'
                );
            }
        }
        this.#connectSrc = connectSrc;
        const headers = init.headers ?? {};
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
        if (this.#connectSrc !== undefined) {
            const raw = typeof this.#connectSrc === 'function' ? this.#connectSrc(route) : this.#connectSrc;
            const sources = normalizeConnectSources(await raw);
            if (sources.length > 0) {
                const header = res.getHeader('content-security-policy');
                const widened = widenCspConnectSrc(typeof header === 'number' ? String(header) : header, sources);
                if (widened !== undefined) {
                    res.setHeader('Content-Security-Policy', widened);
                }
            }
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
