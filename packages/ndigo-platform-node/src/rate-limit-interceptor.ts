/**
 * Applies rate-limit policies to routes.
 */
import type { Route } from '@ndigo/router';
import {
    type ModelAndView,
    type InterceptorDenial,
    type RouteHandlerInterceptor,
    type RouteHandlerMethod,
    denialOf,
} from '@ndigo/dispatcher';
import { dualAnnotation, IllegalStateError } from '@ndigo/core';
import type { ApplicationContext, ApplicationContextAware } from '@ndigo/context';
import { $aware } from '@ndigo/factory';
import { getNodeRequest } from './node-request';
import { HTTPHeaders } from '@ndigo/http';
import {
    FixedWindowRateLimiter,
    likeRateLimiter,
    RATE_LIMITER,
    type RateLimiter,
    type RateLimitPolicy,
    validateRateLimitPolicy,
} from '@ndigo/rate-limit';
import { ProblemTypes } from '@ndigo/http';
import { writeProblem } from './problem-details';
import type { ServerResponse } from 'node:http';
import { NODE_RESPONSE_ATTRIBUTE } from './node-request';

/**
 * Metadata key for `@rateLimit` — class-level under `RATE_LIMIT_KEY`,
 * method-level under `${RATE_LIMIT_KEY}:<methodName>` (method wins).
 */
export const RATE_LIMIT_KEY = 'rate:limit';

/**
 * The `@rateLimit` handle: the decorator writes it, the interceptor reads it.
 *
 * Exported for the configuration-driven recipe: the interceptor reads the
 * metadata per request, so a boot-time `rateLimitSpec.define(...)` (from
 * values resolved out of the environment) takes effect without re-decorating
 * the class.
 */
export const rateLimitSpec = dualAnnotation<RateLimitPolicy>(RATE_LIMIT_KEY, { advised: false });

/**
 * Declares a rate-limit policy for a class or method (passive metadata —
 * enforcement is {@link RateLimitRouteHandlerInterceptor}, default-on in the node
 * platform mapping).
 *
 * ```ts
 * @postMapping('/login')
 * @rateLimit({ limit: 5, windowMs: 60_000 })
 * async login(credentials: unknown) { … }
 * ```
 *
 * The policy is validated at decoration time (fail loud at definition).
 *
 * @param options - The rate-limit policy.
 * @returns The class/method decorator.
 *
 * @example
 * ```ts
 * rateLimit({ limit: 5, windowMs: 60_000 });
 * ```
 */
export function rateLimit(options: RateLimitPolicy) {
    validateRateLimitPolicy(options, '@rateLimit');
    return rateLimitSpec(options);
}

/**
 * Enforces `@rateLimit` policies: a fixed-window budget per client
 * key, denied as **429 + `Retry-After`** problem documents.
 *
 * - **Key**: `NodeRequest.remoteAddress` — the socket peer unless the
 *   direct connection matches the adapter's `trustedProxies` allowlist
 *   (`NDIGO_TRUSTED_PROXIES` env; see node-request.ts:35 and guide 26
 *   §9): then `X-Forwarded-For` is walked rightmost-first and the first
 *   non-trusted valid IP wins, so spoofed leftmost values can never win;
 *   with no trusted proxies configured the socket peer is used.
 *   Requests without an address share the `'unknown'` key (fail-safe:
 *   they can never bypass a budget, only share one).
 * - **Opt-in**: handlers without `@rateLimit` metadata are untouched —
 *   the interceptor is a metadata gate, so registering it on the default
 *   mapping changes no existing route's behavior.
 * - **Late-bound limiter**: when constructed without a limiter (the platform
 *   mapping's default), the limiter is resolved from the injected
 *   application context's `RATE_LIMITER` entry per check, so an app override
 *   (e.g. a shared-store driver) applies without mutating the mapping's
 *   interceptor array. An explicit constructor limiter is an embedding/test
 *   override.
 *
 * @example
 * ```ts
 * import '@tsmetadata/polyfill';
 * import { FixedWindowRateLimiter } from '@ndigo/rate-limit';
 * import { RateLimitRouteHandlerInterceptor, rateLimit } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 * class LoginController {
 *     @rateLimit({ limit: 1, windowMs: 60_000 })
 *     login() {}
 * }
 * const interceptor = new RateLimitRouteHandlerInterceptor(new FixedWindowRateLimiter());
 * const handler = { handler: LoginController, method: 'login' };
 * const route = new PathRoute('/login');
 * console.log(await interceptor.preHandle(route, handler)); // true
 * const denial = await interceptor.preHandle(route, handler);
 * console.log(typeof denial === 'object' ? denial.statusCode : denial); // 429
 * ```
 */
export class RateLimitRouteHandlerInterceptor implements RouteHandlerInterceptor, ApplicationContextAware {
    get [Symbol.toStringTag](): string {
        return 'RateLimitRouteHandlerInterceptor';
    }

    readonly #limiterOverride: RateLimiter | undefined;
    #applicationContext: ApplicationContext | null = null;
    #fallbackLimiter: RateLimiter | null = null;

    /**
     * @param limiter - Explicit limiter override for embedding and tests.
     *   Omit it in the wired application so each check resolves the
     *   `RATE_LIMITER` entry from the application context.
     */
    constructor(limiter?: RateLimiter) {
        this.#limiterOverride = limiter;
    }

    /**
     * Marks the value as aware so the factory's aware injection calls
     * {@link setApplicationContext} when the interceptor entry registers.
     */
    get [$aware](): boolean {
        return true;
    }

    /**
     * Injected by the aware processor when the interceptor entry registers.
     *
     * @param context - The application context.
     */
    setApplicationContext(context: ApplicationContext): void {
        this.#applicationContext = context;
    }

    /**
     * Enforces the route's rate-limit policy.
     *
     * @param route - The route being dispatched.
     * @param handler - The route handler carrying `@rateLimit` metadata.
     * @returns Whether to proceed, or a 429 denial.
     */
    async preHandle(route: Route, handler: object | undefined): Promise<boolean | InterceptorDenial> {
        const policy = this.#policyFor(handler);
        if (!policy) return true;

        const request = getNodeRequest(route);
        // One budget per route (the matched mapping pattern, so `/orders/:id`
        // shares) times client address: equal windows on different routes must
        // not drain each other. The Redis driver receives the same key.
        const routeKey = route.pattern ?? route.path ?? 'route';
        const key = `${routeKey}:${request?.remoteAddress ?? 'unknown'}`;
        const result = await this.#limiter().consume(key, policy);
        if (result.allowed) return true;

        this.#reject(route, result.retryAfterMs);
        return denialOf(429, { body: { error: 'Too Many Requests' } });
    }

    /**
     * No-op post-handle hook.
     *
     * @param _route - The dispatched route.
     * @param _handler - The handler that ran.
     * @param _modelAndView - The produced model and view.
     * @returns A promise that resolves immediately.
     */
    async postHandle(_route: Route, _handler: object | undefined, _modelAndView: ModelAndView): Promise<void> {
        // no-op — rate limiting is a pre-handler concern.
    }

    /**
     * No-op completion hook.
     *
     * @param _route - The dispatched route.
     * @param _handler - The handler that ran.
     * @param _error - The error raised, if any.
     * @returns A promise that resolves immediately.
     */
    async completeHandle(_route: Route, _handler: object | undefined, _error: Error | null): Promise<void> {
        // no-op.
    }

    /**
     * The limiter for this check: the explicit override, else the
     * `RATE_LIMITER` entry resolved late so entry overrides apply.
     */
    #limiter(): RateLimiter {
        if (this.#limiterOverride !== undefined) {
            return this.#limiterOverride;
        }
        const context = this.#applicationContext;
        if (context?.hasValue?.(RATE_LIMITER) === true) {
            const limiter = context.getValue(RATE_LIMITER);
            if (!likeRateLimiter(limiter)) {
                throw new IllegalStateError(
                    `RateLimitRouteHandlerInterceptor: '${RATE_LIMITER.description}' entry is not a RateLimiter`
                );
            }
            return limiter;
        }
        return (this.#fallbackLimiter ??= new FixedWindowRateLimiter());
    }

    /**
     * Reads `@rateLimit` metadata: method-level policy wins over
     * class-level; none → `undefined` (allow).
     */
    #policyFor(handler: object | undefined): RateLimitPolicy | undefined {
        const methodHandler = handler as RouteHandlerMethod | undefined;
        const methodName: string | null = typeof methodHandler?.method === 'string' ? methodHandler.method : null;

        // Method-level policy wins over class-level; none → `undefined` (allow).
        if (methodName !== null) {
            const methodPolicy = rateLimitSpec.of(methodHandler?.handler, methodName);
            if (methodPolicy) return methodPolicy;
        }
        return rateLimitSpec.of(methodHandler?.handler);
    }

    /**
     * Writes the 429 problem document with `Retry-After` (seconds) and
     * ends the response — the platform denial finalizer skips ended
     * responses, so the header survives.
     */
    #reject(route: Route, retryAfterMs: number): void {
        const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
        const res = route.attributes?.[NODE_RESPONSE_ATTRIBUTE] as ServerResponse | undefined;
        if (res && !res.writableEnded && !res.destroyed) {
            writeProblem(
                res,
                {
                    type: ProblemTypes.rateLimited,
                    title: 'Too Many Requests',
                    status: 429,
                    detail: `Rate limit exceeded — retry in ${seconds} second${seconds === 1 ? '' : 's'}`,
                },
                { [String(HTTPHeaders.RETRY_AFTER)]: String(seconds) }
            );
        }
    }
}
