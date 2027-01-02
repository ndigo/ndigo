# Persistence & Shared Stores

Ndigo is memory-first: every shared capability ships an in-process default,
and external backends are **explicit opt-ins**. This guide covers the
persistence baseline: durable sessions on LibSQL, the shared Redis cache,
shared rate-limit budgets on libSQL or Redis, and cross-node
WebSocket/STOMP fan-out — plus what stays deliberately deferred.

```sh
pnpm add @ndigo/redis @ndigo/orm-drizzle @ndigo/cache @ndigo/socket
# node only: @ndigo/redis requires Node 26+; standalone Redis 7.2+
```

**Use for:** durable sessions, shared caches, and cross-node fan-out with external backends.

**Not for:** in-memory defaults (they work out of the box) or database schema design ([ORM & Migrations](orm-and-migrations.md)).

**Audience:** Node application developers and operators · **Prerequisites:** Guides [Caching](caching.md) and [Authentication & Sessions](authentication-and-sessions.md) · **Reference app (monorepo only):** [apps/16-ndigo-redis-fanout](https://github.com/ndigo/ndigo/tree/main/apps/16-ndigo-redis-fanout), [apps/18-ndigo-auth-playground](https://github.com/ndigo/ndigo/tree/main/apps/18-ndigo-auth-playground)

## What you'll learn

- Apply the memory-first backend doctrine.
- Persist sessions in LibSQL.
- Share the cache through Redis.
- Share rate-limit budgets across processes on libSQL/SQLite or Redis.
- Respect owned vs borrowed client lifecycle.
- Observe backend failures instead of hiding them.

## 1. The doctrine

- **Capability-owned contracts, no universal store.** Sessions implement
  `SessionStore` (`@ndigo/auth-core`), messages implement `QueueMessageStore`,
  caches implement `Cache` — there is no generic storage superclass and no
  `@ndigo/store` package. Add a backend where a contract already exists.
- **Memory is the default; backends are explicit.** Installing `@ndigo/redis`
  never connects to anything and never changes auto-configuration.
- **Ownership is explicit.** Created clients are _owned_ (you close them);
  injected clients are _borrowed_ unless `ownsClient: true` transfers
  ownership. Disposal is idempotent; disposing an adapter never closes a
  client another adapter uses. Stop/drain producers before disposal —
  disposal does not guarantee pending writes complete.
- **Failures are observed, never hidden.** Backend faults are not empty
  history, memory fallback, or unhandled rejections; initialization failures
  surface on first use (operations await the original initialization
  promise).
- **No entry auto-registration.** Container wiring is application-owned;
  lifecycle must bridge to the container's `Destroyable` teardown explicitly.

## 2. Durable sessions with LibSQL

`LibSQLSessionStore` (`@ndigo/orm-drizzle`) implements the same `SessionStore`
contract as the reference `InMemorySessionStore` — same `kind`-guarded
surfaces, same rotation semantics, durable across restarts. It is the one
backend the auth stack ships; the auth contract itself is unchanged.

```ts
import { LibSQLSessionStore } from '@ndigo/orm-drizzle';
import { CredentialsAuthAdapter } from '@ndigo/auth-server';
import { ScryptPasswordEncoder } from '@ndigo/auth-core/scrypt'; // Node-only (node:crypto)

const sessions = new LibSQLSessionStore({
    url: 'file:./sessions.db', // or an injected { client } with intMode: 'number'
    maxSessions: 512, // default 512; shared live-session cap
});
await sessions.initialize(); // explicit: provisions ndigo_sessions + expiry index

const auth = new CredentialsAuthAdapter({
    userStore: undefined /* your user store */,
    // Default cost is the OWASP floor (ln=17, ~128 MiB) — see
    // [Authentication & Sessions §2](authentication-and-sessions.md).
    passwordEncoder: new ScryptPasswordEncoder(),
    sessionStore: sessions, // the durable store; memory remains the default
});
```

Guarantees (verified in
[`libsql-session-store.spec.ts`](https://github.com/ndigo/ndigo/blob/main/packages/ndigo-orm-drizzle/test/libsql-session-store.spec.ts)):

- **Explicit provisioning.** `initialize` idempotently creates only
  `ndigo_sessions` and its expiry index — never drops or migrates application
  tables. An application-owned migration may provision the same layout.
- **Atomic rotation.** Refresh issues a new id via one conditional
  `UPDATE … WHERE session_id = ? AND expires_at > ?` — exactly one
  contender wins; expired or unknown ids never resurrect; the _original_
  absolute expiry is preserved and reported (no TTL reset on refresh).
- **Strict decode.** Records contain only principal id/name/roles, token
  version, issue timestamp, absolute expiry; malformed rows reject rather
  than becoming silent auth misses.
- **Cap + purge.** Creation purges expired rows and enforces
  `maxSessions` atomically; instances sharing a database should agree on the
  cap and keep clocks synchronized.
- **Lifecycle.** `destroy` bridges `dispose` to the container's
  `Destroyable` teardown; owned clients are destroyed exactly once, borrowed
  clients stay usable. LibSQL destroy is synchronous — drain consumers first.

Namespaces: the fixed table is a **database-wide namespace** — isolate
applications/envs by database (or by migration-owned schema), exactly like
the queue store. No auth contract changes were made for persistence.

**Wiring rules** (the orm-drizzle
[README](../../packages/ndigo-orm-drizzle/README.md) carries the detail):

- **Share the app's data-source client** for transactional parity:
  `client: dataSource.client` routes the store's statements into an open
  `@transactional` boundary exactly like the outbox store does; a standalone
  `url` gives the store its own client and transaction scope.
- **`:memory:` is per client.** Two stores constructed with
  `url: ':memory:'` never see each other's sessions; sharing the app client
  is the only way several stores share one `:memory:` database.
- **Keep `ndigo_sessions` out of `db/schema.json`.** The table is
  framework-owned, provisioned by `initialize()` — or, from an application
  migration, by the exported `ndigoSessionsStatements()` (the exact DDL,
  no copied compiled constants). It is not an application entity, so it
  must not enter the entity snapshot.
- **Dispose the store before the shared client.** Drain consumers →
  `sessions.dispose()` (a borrowing store closes nothing) → the data
  source's own teardown.

## 3. Shared stores: Redis and libSQL

`@ndigo/redis` is the Node-only Redis foundation: `RedisConnection` lifecycle
plus the capability subpaths. Root export does not load capability contracts,
so the package is dependency-light for connection-only use.

```ts
import { RedisConnection } from '@ndigo/redis';
const publisher = new RedisConnection({ url: process.env.REDIS_URL! });
await publisher.connect();
// … await publisher.destroy(); // owned; drained, no QUIT (destroy, not QUIT)

// The connection can also be registered as the `redisConnection` context entry
// (`REDIS_CONNECTION` from `@ndigo/redis`) so components implementing
// `RedisConnectionAware` receive it via the aware processor.
```

Shared cache lives in `@ndigo/redis/cache` (`RedisCacheManager` /
`RedisCache`) against the awaitable `Cache` contract — same API as
`MemoryCacheManager` — the same API, including the async cutover. Redis values are
restricted to JSON-value trees (plus a tagged whole-entry undefined);
unsupported and corrupt values reject rather than silently losing data. See
[Caching §6](caching.md) for the full backend policy (no per-cache
eviction, server-side expiry, namespace-safe `clear`/`size`, no
`FLUSHDB`).

### Shared-store rate limiting

Multi-process rate limiting uses the `RateLimiter` SPI from
`@ndigo/rate-limit`. Two shared-store drivers ship, both keyed
`(windowMs, route pattern, peer)` ([Rate Limiting §2](rate-limiting.md#2-where-the-budget-lives))
and both **fail-closed by default**: a store failure rejects the request
instead of passing it unthrottled; `onError: 'fail-open'` logs through
`@ndigo/log` and allows (the documented availability escape hatch). Override
the platform's `RATE_LIMITER` entry with either driver; the default mapping
resolves the entry late, so no interceptor mutation is needed.

**libSQL / SQLite (no Redis).** `LibSQLRateLimiter` (`@ndigo/orm-drizzle`)
keeps one row per bucket in `ndigo_rate_limits`, stored as
`ndigo:rl:<namespace>:<windowMs>:<key>` where `<key>` is the interceptor's
`<route pattern>:<peer>`. Consume is one atomic
`INSERT … ON CONFLICT DO UPDATE … RETURNING` statement with `SQLITE_BUSY`
retry, windows anchored at the first request, and expiry checked through
`expires_at`. Expired rows are swept every 30 s by default and live rows above
`maxEntries` (10 000) are evicted oldest-expiry first (`sweep()` runs it
deterministically). It accepts the shared `LibSQLConnectionOptions` and
owned/borrowed client lifecycle from §2. Provision the table with
`ndigoRateLimitsStatements()` when an application migration owns the schema,
and keep `ndigo_rate_limits` out of `db/schema.json`.

```ts
import { LibSQLRateLimiter } from '@ndigo/orm-drizzle';

const limiter = new LibSQLRateLimiter({ url: 'file:./app.db', namespace: 'prod' });
// …register `limiter` under the RATE_LIMITER token; destroy it on shutdown…
```

**Redis.** When the cluster already shares Redis, `@ndigo/redis/rate-limit` —
`RedisRateLimiter` — implements the same SPI: fixed-window budgets keyed
`ndigo:rl:<namespace>:<windowMs>:<key>` where `<key>` is the interceptor's
`<route pattern>:<peer>`, windows anchored at the first request, and expiry
server-side by TTL.

```ts
import { RedisConnection } from '@ndigo/redis';
import { RedisRateLimiter } from '@ndigo/redis/rate-limit';

const connection = new RedisConnection({ url: process.env.REDIS_URL! });
await connection.connect(); // borrowed; readiness is the app's contract

const shared = new RedisRateLimiter({ connection, namespace: 'prod' });
// …register `shared` under the RATE_LIMITER token; the default platform
// mapping resolves the entry late, so no interceptor mutation is needed…
```

See [Authentication & Sessions §5](authentication-and-sessions.md) for the
`@rateLimit` metadata and the 429 + `Retry-After` denial.

### Durable OIDC stores

Server-side OIDC sign-in (`OIDCSessionBridge` and `OIDCAdapter`) needs three
persistence seams shared across instances: pending authorization requests
(`PendingAuthorizationStore`), refresh-token bindings (`RefreshTokenStore`),
and the server-side provider refresh-token vault (`OIDCRefreshTokenVault`).
Both shared-store packages ship implementations of all three:

- **libSQL** (`@ndigo/orm-drizzle`): `LibSQLPendingAuthorizationStore`,
  `LibSQLRefreshTokenStore`, and `LibSQLOIDCRefreshTokenVault`, backed by the
  framework-owned `ndigo_oidc_*` tables (`ndigoOidcStatements()` exports the
  DDL; keep them out of `db/schema.json`). Pending rows expire and purge;
  oldest rows are evicted above the caps (defaults 20 / 100 / 256).
- **Redis** (`@ndigo/redis/oidc`): `RedisPendingAuthorizationStore`,
  `RedisRefreshTokenStore`, and `RedisOIDCRefreshTokenVault`, keyed under
  `ndigo:oidc:<namespace>:*`; pending keys carry a Redis expiry at `expiresAt`.

Wire the pending/refresh stores into the adapter config and the vault into the
server bridge (see [Browser Authentication & OIDC §6](browser-authentication-and-oidc.md#6-the-server-callback-bridge)
and the [`@ndigo/auth-server` README](../../packages/ndigo-auth-server/README.md#server-side-oidc-session-bridge)).
The adapter's defaults are in-memory and instance-affine; a multi-instance
deployment must inject these stores or callbacks/refreshes will fail closed
with `invalid_state`/`invalid_token` on another instance.

## 4. Cross-node live fan-out (opt-in)

`SocketFanout` (`@ndigo/socket`) is a capability-owned transport contract and
`RedisSocketFanout` (`@ndigo/redis/pubsub`) is its live implementation:
`subscribe(scope, receive)` / `publish(scope, { key, body, headers? })` for
paths, rooms, and STOMP `/topic/*`. Wire it through
`new NodeSocketSessionRegistry({ fanout })` and/or
`new STOMPBroker({ fanout })`; the server must have the registry before
serving, and all consumers connect before `server.start`.

Details — delivery semantics (live at-most-once, no replay/reconnect/global
ordering), echo suppression, Redis limits, stop/shutdown ordering, and
deployment policy — are in [STOMP & Cross-Node Fan-Out](stomp.md#3-cross-node-live-fan-out-opt-in).

## 5. Shutdown ordering

Stop producers and serving first, then close consumers, then transports,
inside `try`/`finally`, before synchronous `context.close`:

1. `registry.destroy` / `broker.close` — unsubscribes consumers
2. `fanout.destroy` — unsubscribes its owned subscriber
3. `publisher.destroy` — by its owner (never the fanout)
4. `sessions.close` (or container `Destroyable` teardown) after draining

Startup failure requires the same cleanup path. Container destruction
recognizes `Destroyable`; a dispose-only object is not proof of cleanup.

## 6. Deployment policy

- **Redis 7.2+ standalone**; no modules, no cluster/sentinel guarantees, no
  Redis 8.4-only commands. Base client `@redis/client` pinned at 6.3.0.
- **Namespaces** are your isolation unit: cache namespaces
  (`app:production`) separate keys; pubsub namespaces
  (`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`, no colon) separate channels and are
  **not authorization** — protect channels with Redis ACLs and trusted
  network/TLS.
- **Message limits**: pubsub envelopes ≤ 1 MiB (complete UTF-8 JSON,
  including base64 + headers); keys 1–1024 chars; ≤ 128 headers, values
  ≤ 8192 chars; invalid outbound envelopes reject before I/O.
- No localhost defaults anywhere — URLs are explicit (`redis://`/`rediss://`,
  file paths for LibSQL); adapters never connect automatically.

## 7. Deferred, deliberately

Not built, with an explicit decision and revisit triggers:

- **Distributed scheduling** — no leader election, no durable job queue; the
  in-process `TaskScheduler` remains ([Scheduling](scheduling.md)). Revisit only when a real
  consumer needs at-most-once-per-schedule across workers, restart-surviving
  queued jobs, deployable schedule definitions, or cross-process task
  observation — then the precedent is 's hook seam plus the
  `@ndigo/redis` / SQL-store patterns above.
- **Cross-node queue consumption** — LibSQL `/queue` persistence is storage,
  not distributed consumption; durable pub/sub replay, offline queues, and
  global ordering are out of scope for the live fan-out.

## See also

- Related guides: [WebSockets](websockets.md) (fan-out),
  [Caching](caching.md) §6, [Authentication & Sessions](authentication-and-sessions.md)
- Packages: `@ndigo/redis` (README), `@ndigo/orm-drizzle` (README:
  `LibSQLSessionStore`, `LibSQLQueueMessageStore`), `@ndigo/socket`,
  `@ndigo/cache`
- [Redis documentation](https://redis.io/docs/) — the store and pub/sub backend
