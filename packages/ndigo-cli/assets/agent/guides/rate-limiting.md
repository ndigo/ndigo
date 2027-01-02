# Rate Limiting

A public endpoint can be called faster than it can serve, and a login form faster than a password can be guessed. Rate limiting caps how many requests one client may make in a window, and answers the excess with `429 Too Many Requests` before the handler runs.

**Use for:** per-client budgets on public, unauthenticated, or expensive routes (login, search, status).

**Not for:** authorization or identity — a rate limit does not know who the caller is ([Authentication & Sessions](authentication-and-sessions.md)); nor for protecting the process from a distributed flood (that is the network edge's job).

`@rateLimit` declares the policy, `RateLimitRouteHandlerInterceptor` enforces it, and a `RateLimiter` backend counts the requests.

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Declare a per-route or per-class policy.
- Understand where the counters live and how to share them.
- Make a policy configuration-driven.
- Write a limiter test double with the shipped types.

## 1. Declare a policy

```ts
import { postMapping, requestMapping } from '@ndigo/dispatcher';
import { rateLimit } from '@ndigo/platform-node';

@requestMapping('/auth')
class AuthController {
    @postMapping('/login')
    @rateLimit({ limit: 5, windowMs: 60_000 })
    login() {
        // …
    }
}
```

- The policy is validated at decoration time (`limit` and `windowMs` are positive integers), so a typo fails at import.
- Class-level `@rateLimit` applies to every handler; a method-level policy wins.
- `RateLimitRouteHandlerInterceptor` is already in the default Node mapping: a route without metadata is untouched, and a denial is `429` with `Retry-After` and the `urn:ndigo:rate-limited` problem document.

## 2. Where the budget lives

The `RATE_LIMITER` entry holds the backend. The default is `FixedWindowRateLimiter`:

- in-process, one counter map per limiter instance, so one process shares one set of budgets;
- bounded memory (`maxEntries`, default 10 000): expired buckets are swept, and at the cap the oldest bucket is evicted.

For several nodes or processes sharing one budget, register the Redis driver from `@ndigo/redis/rate-limit` under the same token:

```ts
@entry(RATE_LIMITER)
rateLimiter(): RateLimiter {
    return new RedisRateLimiter({ client });
}
```

The platform mapping's interceptor resolves the `RATE_LIMITER` entry late on
each check, so overriding the entry is all an app needs to do — the mapping's
interceptor array is never mutated.

## 3. A configuration-driven policy

`@rateLimit` writes metadata that the interceptor reads **per request**, so you can declare (or override) a policy at boot from resolved configuration through the exported `rateLimitSpec` handle:

```ts
import { rateLimitSpec } from '@ndigo/platform-node';

await createNodeApplication([NodeAutoConfiguration, AppConfiguration], {
    beforeStart: (context) => {
        const limit = Number(context.environment.getProperty('limits.login') ?? 5);
        rateLimitSpec.define(LoginController, { limit, windowMs: 60_000 }, 'login');
    },
});
```

`define(target, policy, method?)` writes the same metadata the decorator does; omitting `method` sets the class-level policy. The environment is the configuration source (a profile can then change the number without a rebuild).

## 4. Types and test doubles

`@ndigo/rate-limit` is a dependency of `@ndigo/platform-node`, and pnpm's strict layout keeps it out of an app's own `node_modules`. The platform package re-exports the vocabulary:

- `RateLimiter`, `RateLimitPolicy`, `RateLimitResult` (types) and `FixedWindowRateLimiter`
- `RATE_LIMITER` (the context token) and `likeRateLimiter` / `likeRateLimiterAware`
- `AsRateLimiterAware` (receive the limiter by injection) and `validateRateLimitPolicy`

A test double is two members:

```ts
import type { RateLimiter } from '@ndigo/platform-node';

const allowed: RateLimiter = {
    kind: 'fake',
    consume: async () => ({ allowed: true, retryAfterMs: 0 }),
};
```

Or drive the real fixed-window limiter for exact counts:

```ts
const limiter = new FixedWindowRateLimiter();
const policy = { limit: 1, windowMs: 60_000 };
console.log((await limiter.consume('client-1', policy)).allowed); // true
console.log((await limiter.consume('client-1', policy)).allowed); // false
```

## 5. Pitfalls

- **Per-process by default.** Two app instances each allow the full limit; use the Redis driver when the budget must be shared.
- **The budget key is route + client.** The interceptor keys each budget by the matched mapping pattern (or path) and the client address, so two routes never share one budget, and a parameterized route (`/orders/:id`) shares one across its ids. Behind a proxy, configure `trustedProxies` or every request shares the proxy's address ([Deployment & Production Readiness](deployment-and-production-readiness.md)).
- **Limits are not identity.** A rate limit slows an attacker; session validation and `@authorized` stop them.
- **Retry-After is milliseconds-derived.** The header is the seconds until the window resets, rounded for HTTP.

## See also

- [Security Hardening](security-hardening.md) — CSRF, CORS, and the wider request posture
- [Building a Node API](building-a-node-api.md) — controllers and mappings
- [Argument Binding](argument-binding.md) — reading the client address and headers
- [`@ndigo/rate-limit`](../../packages/ndigo-rate-limit/README.md) — the limiter contract
