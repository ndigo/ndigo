# Rate Limiting

A public endpoint can be called faster than it can serve, and a login form faster than a password can be guessed. Rate limiting caps how many requests one client may make in a window, and answers the excess with `429 Too Many Requests` before the handler runs.

**Use for:** per-client budgets on public, unauthenticated, or expensive routes (login, search, status).

**Not for:** authorization or identity — a rate limit does not know who the caller is ([Authentication & Sessions](authentication-and-sessions.md)); nor for protecting the process from a distributed flood (that is the network edge's job).

`@rateLimit` declares the policy, `RateLimitRouteHandlerInterceptor` enforces it, and a `RateLimiter` backend counts the requests.

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Declare a per-route or per-class policy.
- Know the exact budget key `(windowMs, route pattern, peer)`.
- Understand where the counters live and how to share them.
- Know where rate limiting sits relative to feature gates and authentication.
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

Every budget is keyed by **`(windowMs, route pattern, peer)`**:

- **`windowMs`** comes from the route's policy and is prepended by the limiter to its bucket key (`${windowMs}:${key}` for `FixedWindowRateLimiter`; `ndigo:rl:<namespace>:${windowMs}:${key}` for `RedisRateLimiter`).
- **route pattern** is the matched mapping pattern (`route.pattern`), falling back to `route.path`, then `'route'`. A parameterized route (`/orders/:id`) shares one budget across its ids; different routes never share a budget even for the same peer.
- **peer** is the resolved client address (`NodeRequest.remoteAddress` after the trusted-proxy walk), falling back to `'unknown'`. Behind a proxy, configure `trustedProxies` or every request shares the proxy's peer ([Deployment & Production Readiness](deployment-and-production-readiness.md)).

`RateLimitRouteHandlerInterceptor` passes `${routeKey}:${peer}` as `key` to `RateLimiter.consume(key, policy)`; the limiter adds `windowMs` to the bucket key.

For several processes sharing one libSQL/SQLite database (a `file:` database or a remote libSQL URL), register `LibSQLRateLimiter` from `@ndigo/orm-drizzle` under the same token — no Redis server required:

```ts
import { LibSQLRateLimiter } from '@ndigo/orm-drizzle';

@entry(RATE_LIMITER)
rateLimiter(): RateLimiter {
    return new LibSQLRateLimiter({ url: 'file:./app.db', namespace: 'prod' });
}
```

It stores one row per bucket in `ndigo_rate_limits` under the same `ndigo:rl:<namespace>:<windowMs>:<key>` shape, increments with one atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING` statement, retries `SQLITE_BUSY` with an event-loop-yielding pause, and sweeps expired rows every 30 s by default (`maxEntries` 10 000, oldest-expiry eviction; `sweep()` runs it deterministically). It is fail-closed by default (`onError: 'fail-open'` logs and allows). Provision the table from an application migration with `ndigoRateLimitsStatements()` when the app owns migrations.

When the cluster already shares Redis instead of a SQL database, register the Redis driver from `@ndigo/redis/rate-limit` under the same token:

```ts
@entry(RATE_LIMITER)
rateLimiter(): RateLimiter {
    return new RedisRateLimiter({ connection, namespace: 'prod' });
}
```

`connection` is a connected, borrowed `RedisConnection` — see [Persistence & Shared Stores §3](persistence-and-shared-stores.md).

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

The shared-store drivers (`LibSQLRateLimiter` in `@ndigo/orm-drizzle`, `RedisRateLimiter` in `@ndigo/redis/rate-limit`) implement the same `RateLimiter` contract.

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

A direct `consume(key, policy)` call uses whatever key you pass; through the platform interceptor, `key` is `<route pattern>:<peer>` and the limiter prepends `windowMs` ([§2](#2-where-the-budget-lives)).

## 5. Pitfalls

- **Per-process by default.** Two app instances each allow the full limit; register a shared-store driver when the budget must be shared: `LibSQLRateLimiter` (`@ndigo/orm-drizzle`) over a shared libSQL/SQLite database, or `RedisRateLimiter` (`@ndigo/redis/rate-limit`) over Redis.
- **The budget key is `(windowMs, route pattern, peer)`.** See [§2](#2-where-the-budget-lives) for the exact composition: different windows, routes, or peers never share a budget, while a parameterized route (`/orders/:id`) shares one across its ids.
- **Rate limiting runs before authentication.** The default Node mapping runs `SecurityHeadersRouteHandlerInterceptor` → `FeatureGateRouteHandlerInterceptor` → `RateLimitRouteHandlerInterceptor` → `CORSRouteHandlerInterceptor`. Interceptors an app appends (`mapping.interceptors.push(...)` — session restore, `AuthRouteGuard`, CSRF) run after that chain. An anonymous request to a rate-limited `@authenticated` route is therefore charged to its `(windowMs, route pattern, peer)` budget **before** the auth guard returns `401`; once the budget is exhausted, the next anonymous call gets `429` before auth runs. A disabled feature is not charged, because the feature gate runs before rate limiting. Apps that must not charge anonymous traffic need a custom mapping with auth ahead of the rate limiter (or a separate route without `@rateLimit`).
- **Limits are not identity.** A rate limit slows an attacker; session validation and `@authorized` stop them.
- **Retry-After is milliseconds-derived.** The header is the seconds until the window resets, rounded for HTTP.

## See also

- [Security Hardening](security-hardening.md) — CSRF, CORS, and the wider request posture
- [Building a Node API](building-a-node-api.md) — controllers and mappings
- [Argument Binding](argument-binding.md) — reading the client address and headers
- [`@ndigo/rate-limit`](../../packages/ndigo-rate-limit/README.md) — the limiter contract
- [`@ndigo/orm-drizzle`](../../packages/ndigo-orm-drizzle/README.md) — `LibSQLRateLimiter` and the other libSQL stores
