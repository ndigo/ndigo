/**
 * Public API of `@ndigo/rate-limit` — fixed-window rate limiting
 * (shared-store seam).
 *
 * @example
 * ```ts
 * import { FixedWindowRateLimiter } from '@ndigo/rate-limit';
 *
 * const limiter = new FixedWindowRateLimiter();
 * const policy = { limit: 2, windowMs: 60_000 };
 *
 * console.log((await limiter.consume('client-1', policy)).allowed); // true
 * console.log((await limiter.consume('client-1', policy)).allowed); // true
 * console.log((await limiter.consume('client-1', policy)).allowed); // false — limit reached
 * ```
 */

export {
    likeRateLimiter,
    likeRateLimiterAware,
    AsRateLimiterAware,
    validateRateLimitPolicy,
    type RateLimitPolicy,
    type RateLimitResult,
    type RateLimiter,
    type RateLimiterAware,
} from './rate-limiter';
export { FixedWindowRateLimiter } from './fixed-window-rate-limiter';
export { RATE_LIMITER } from './context-tokens';
