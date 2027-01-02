# @ndigo/rate-limit

> Fixed-window rate limiting for Node.js.

A route declares a budget with `@rateLimit({ limit, windowMs })` (the
decorator lives in `@ndigo/platform-node` beside the enforcing
`RateLimitRouteHandlerInterceptor`); the **limiter holds the counters**. This package
owns the backend contract — `RateLimiter` — and the in-process reference
implementation. Shared-store drivers are optional and owned by integration
packages: `@ndigo/redis` (`@ndigo/redis/rate-limit` — `RedisRateLimiter`) and
`@ndigo/orm-drizzle` (`LibSQLRateLimiter`, over a shared SQLite/libSQL
database — no Redis required).

## Installation

```bash
pnpm add @ndigo/rate-limit
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

Single node (default, zero config — `NodeAutoConfiguration` registers a
`FixedWindowRateLimiter` entry automatically):

```ts
import { FixedWindowRateLimiter } from '@ndigo/rate-limit';

const limiter = new FixedWindowRateLimiter();
const policy = { limit: 5, windowMs: 60_000 };
const result = await limiter.consume('203.0.113.7', policy);

if (result.allowed) {
    // …serve the request…
} else {
    // 429 + Retry-After (result.retryAfterMs) — see the [Rate Limiting](../../docs/guides/rate-limiting.md) guide
}
```

The SPI is **async**: the in-process limiter resolves immediately,
a shared backend resolves over its network hop. All implementations share
one contract — the interceptor awaits it. A direct `consume(key, policy)` call
uses whatever key you pass; the platform interceptor passes
`${routeKey}:${peer}` (`routeKey = route.pattern ?? route.path ?? 'route'`,
`peer = NodeRequest.remoteAddress ?? 'unknown'`) and the limiter prepends
`windowMs`, so the platform's effective budget key is
**`(windowMs, route pattern, peer)`**.

Multi node: register a shared-store driver entry — `RedisRateLimiter`
(`@ndigo/redis/rate-limit`) or `LibSQLRateLimiter` (`@ndigo/orm-drizzle`) —
(see [Persistence & Shared Stores](../../docs/guides/persistence-and-shared-stores.md));
every process counts against the **same** budgets.

## Usage

- `@rateLimit({ limit, windowMs })` — passive class/method metadata
  (method wins), enforced by `RateLimitRouteHandlerInterceptor` (default-on in
  `NodeAutoConfiguration.handlerMapping`) as **429 + `Retry-After`**
  problem documents. Routes without metadata are untouched.
- **Budget key `(windowMs, route pattern, peer)`.** The interceptor builds
  `${routeKey}:${peer}` from the matched mapping pattern (`route.pattern`,
  else `route.path`, else `'route'`) and the resolved client address
  (`NodeRequest.remoteAddress` after the trusted-proxy walk, else `'unknown'`);
  each limiter prepends `windowMs` to its bucket key. The interceptor owns the
  route+peer key, the limiter owns the counters and window.
- **Ordering vs authentication.** The default Node mapping runs security
  headers → feature gate → rate limit → CORS; interceptors an app appends
  (session restore, `AuthRouteGuard`, CSRF) run after them. Anonymous calls to
  a limited `@authenticated` route are charged before the auth guard returns
  `401`; once the budget is exhausted they get `429` before auth. A disabled
  feature is not charged because the feature gate runs first. See
  [Rate Limiting §5](../../docs/guides/rate-limiting.md#5-pitfalls).

### Driver parity notes

- **One budget per `(windowMs, route pattern, peer)` through the platform**
  (and per `(windowMs, key)` at the `RateLimiter` SPI). Every backend includes
  the policy's window in its counter key — fixed-window `${windowMs}:${key}`,
  Redis `ndigo:rl:<namespace>:${windowMs}:${key}` — so two routes or windows on
  the same peer never share a budget, and `retryAfterMs` is the same exact
  window-reset value everywhere (Redis derives it from the key's TTL).
- **Fail-closed by default.** `RedisRateLimiter` and `LibSQLRateLimiter`
  reject when the store is unreachable (the request fails with a platform
  error rather than passing unthrottled or looking like a 429);
  `onError: 'fail-open'` is the documented availability escape hatch and logs
  every allowance.
- **Per-process default = one entry.** `FixedWindowRateLimiter` state is
  per instance; the platform's single default mapping exports one entry, so
  one process shares one budget. More than one process — or multiple
  mappings with separate limiters — needs a shared-store driver
  (`RedisRateLimiter` or `LibSQLRateLimiter`).

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports:

- `RateLimiter` / `RateLimitPolicy` / `RateLimitResult` — the contract
  (`consume` accounts one request; `retryAfterMs` is the `Retry-After`
  basis).
- `FixedWindowRateLimiter` — the process-local default; bounded memory
  with deterministic oldest-bucket eviction (SEC-2).
- `validateRateLimitPolicy` — shared decoration/call-time validation.
- `likeRateLimiter` — structural guard for entries and options.
- `RateLimiterAware` / `AsRateLimiterAware` / `likeRateLimiterAware` — aware mixin
  for components that receive a rate limiter via the application context.
- `RATE_LIMITER` — the context token for entry resolution
  (`NodeAutoConfiguration.rateLimiter()` registers under it); the platform
  mapping's interceptor resolves the entry late per check, so overriding it
  reaches `@rateLimit` routes without touching the interceptor chain.

## Development

```bash
pnpm --filter @ndigo/rate-limit test    # vitest lane
pnpm --filter @ndigo/rate-limit build:lib
```

## Contributing

Follow the repository's [contributing guide](../../CONTRIBUTING.md); lint
checks run with `--deny-warnings` (the `!` non-null assertion is banned).

## License

ISC — see the repository license.
