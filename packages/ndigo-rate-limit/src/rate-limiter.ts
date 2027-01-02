/**
 * The rate-limit backend contract (shared-store follow-up):
 * fixed-window budgets per client key, enforced as **429 +
 * `Retry-After`** by the platform interceptor.
 *
 * The SPI is **async**: backends decide where the counters live —
 * the in-process reference implementation ships here; shared-store drivers
 * ship in `@ndigo/redis/rate-limit` (Redis) and `@ndigo/orm-drizzle`
 * (libSQL/SQLite). The enforcement metadata (`@rateLimit`, `RATE_LIMIT_KEY`)
 * and the `RateLimitRouteHandlerInterceptor` live in `@ndigo/platform-node`.
 */
import { Constructable } from '@ndigo/core';
import { like } from '@ndigo/util/types';
import { Aware, AsAware, likeAwareAnd, awareInjection } from '@ndigo/factory';
import { RATE_LIMITER } from './context-tokens';

/**
 * A route's rate-limit policy: at most `limit` requests per `windowMs`
 * per client key.
 *
 * @example
 * ```ts
 * const policy: RateLimitPolicy = { limit: 10, windowMs: 60_000 };
 * ```
 */
export interface RateLimitPolicy {
    /** Maximum requests allowed within the window. Positive integer. */
    limit: number;
    /** Window length in milliseconds. Positive integer. */
    windowMs: number;
}

/**
 * The outcome of {@link RateLimiter.consume}.
 *
 * @example
 * ```ts
 * const result: RateLimitResult = { allowed: true, retryAfterMs: 0 };
 * ```
 */
export interface RateLimitResult {
    /** Whether the request may proceed. */
    readonly allowed: boolean;
    /**
     * When denied: milliseconds until the current window resets (the
     * basis for the `Retry-After` header). `0` when allowed.
     */
    readonly retryAfterMs: number;
}

/**
 * Rate-limit backend contract. Implementations count request keys over
 * fixed windows; the in-memory reference (single process) and the
 * shared-store drivers (Redis, libSQL/SQLite; multi-process) implement the
 * same semantics.
 *
 * @example
 * ```ts
 * const handle = await limiter.consume('client-1', { limit: 10, windowMs: 60_000 });
 * ```
 */
export interface RateLimiter {
    /** Backend identifier e.g. `'fixed-window'`, `'redis'`. */
    readonly kind: string;

    /**
     * Accounts one request for `key` under `policy`. Implementations MUST
     * fail loud (`RangeError`) on malformed policies and MUST be safe for
     * concurrent use. The async signature is deliberate: a shared
     * backend resolves its counter over a network hop.
     *
     * @param key - The client key whose budget is consumed.
     * @param policy - The window and limit to enforce.
     * @returns Whether the request may proceed and, when denied, the wait before retry.
     *
     * @example
     * ```ts
     * const result = await limiter.consume('client-1', { limit: 10, windowMs: 60_000 });
     * ```
     */
    consume(key: string, policy: RateLimitPolicy): Promise<RateLimitResult>;
}

/**
 * Structural type guard for {@link RateLimiter} — used where an entry or
 * option is resolved by shape instead of the `RATE_LIMITER` token.
 *
 * @param value - The candidate value to inspect.
 * @returns `true` when the value implements the limiter contract.
 *
 * @example
 * ```ts
 * if (likeRateLimiter(candidate)) {
 *     await candidate.consume('client-1', policy);
 * }
 * ```
 */
export function likeRateLimiter(value: unknown): value is RateLimiter {
    return like({ kind: String, consume: Function })(value);
}

/**
 * Marks an object that can receive a {@link RateLimiter}.
 *
 * @example
 * ```ts
 * const aware = new MyService(); // implements RateLimiterAware
 * aware.setRateLimiter(limiter);
 * ```
 */
export interface RateLimiterAware extends Aware {
    /**
     * Sets the rate limiter used by the receiver.
     *
     * @param rateLimiter - The rate limiter to attach.
     */
    setRateLimiter(rateLimiter: RateLimiter): void;
}

/**
 * Mixes rate-limiter awareness into a base class.
 *
 * @param superclass - Base class to extend.
 * @returns A subclass that can receive a rate limiter.
 *
 * @example
 * ```ts
 * class MyService extends AsRateLimiterAware(Base) {}
 * const service = new MyService();
 * service.setRateLimiter(limiter);
 * ```
 */
export const AsRateLimiterAware = <T extends Constructable>(superclass: T): Constructable<RateLimiterAware> & T => {
    // The declared binding rides the mixin the contract documents;
    // the marker's typed token keeps the injection compile-checked here.
    @awareInjection({ token: RATE_LIMITER, setter: 'setRateLimiter' })
    class RateLimiterAwareMixin extends AsAware(superclass) implements RateLimiterAware {
        rateLimiter: RateLimiter | null = null;

        /**
         * Attaches a rate limiter to the instance.
         *
         * @param rateLimiter - The rate limiter to store.
         */
        setRateLimiter(rateLimiter: RateLimiter): void {
            Reflect.defineProperty(this, 'rateLimiter', {
                value: rateLimiter,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    }
    return RateLimiterAwareMixin;
};

/**
 * Tests whether a value looks like rate-limiter-aware state.
 *
 * @param value - The candidate value.
 * @returns Whether the value can receive a rate limiter.
 *
 * @example
 * ```ts
 * if (likeRateLimiterAware(value)) {
 *     value.setRateLimiter(limiter);
 * }
 * ```
 */
export const likeRateLimiterAware = likeAwareAnd(like({ setRateLimiter: Function })) as (
    value: unknown
) => value is RateLimiterAware;

/**
 * Validates a {@link RateLimitPolicy} — shared by the `@rateLimit`
 * decorator (decoration-time) and every limiter (call-time).
 *
 * @param policy - The policy to validate.
 * @param where - Label used in the thrown error (defaults to `"rate limit policy"`).
 * @returns Nothing; throws on an invalid policy.
 * @throws When `limit` or `windowMs` is not a positive integer.
 *
 * @example
 * ```ts
 * validateRateLimitPolicy({ limit: 100, windowMs: 60_000 });
 * ```
 */
export function validateRateLimitPolicy(policy: RateLimitPolicy, where = 'rate limit policy'): void {
    if (!Number.isInteger(policy.limit) || policy.limit < 1) {
        throw new RangeError(`${where}: "limit" must be a positive integer, got ${String(policy.limit)}`);
    }
    if (!Number.isInteger(policy.windowMs) || policy.windowMs < 1) {
        throw new RangeError(`${where}: "windowMs" must be a positive integer, got ${String(policy.windowMs)}`);
    }
}
