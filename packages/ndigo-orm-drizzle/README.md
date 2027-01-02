# @ndigo/orm-drizzle

> SQL-backed Drizzle ORM adapter for `@ndigo/orm` — a libSQL data source with automatic table creation and an async entity manager for CRUD.

Drizzle ORM adapter for `@ndigo/orm`. Provides a SQL-backed data source and
entity manager for persistence: `DrizzleDataSource` (a libSQL-backed data
source that maps `@ndigo/orm` entity metadata to tables and creates them
automatically) and `DrizzleEntityManager` (an async entity manager for CRUD
operations). The adapter also ships the libSQL stores and drivers:
`LibSQLSessionStore` (authentication sessions), `LibSQLJobStore`,
`LibSQLOutboxStore`, `LibSQLQueueMessageStore`, `LibSQLLockDriver`,
`LibSQLRateLimiter` (a shared `RateLimiter` for SQLite/libSQL clusters), and
the durable OIDC stores (`LibSQLPendingAuthorizationStore`,
`LibSQLRefreshTokenStore`, and `LibSQLOIDCRefreshTokenVault`).

## Installation

```bash
pnpm add @ndigo/orm-drizzle @ndigo/orm
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12. The adapter
depends on `drizzle-orm` and `@libsql/client`; add them directly if you import
their types or helpers in application code.

## Getting Started

```ts
import { column, entity, generatedColumn, primaryColumn } from '@ndigo/orm';
import { DrizzleDataSource, DrizzleEntityManager } from '@ndigo/orm-drizzle';

@entity('users')
class User {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    name: string;

    constructor(name: string) {
        this.name = name;
    }
}

const dataSource = new DrizzleDataSource({ url: 'file:./app.db' });
await dataSource.init([User]); // CREATE TABLE IF NOT EXISTS from @ndigo/orm metadata

const em = new DrizzleEntityManager(dataSource);
const alice = new User('Alice');
await em.persist(alice); // backfills alice.id (generated key)
const found = await em.find(User, alice.id);
```

## Usage

### Filtered pages with predicates

`DrizzleRepository.findPage` accepts typed `where` predicates and evaluates
them in SQL before `ORDER BY`, `LIMIT`, and the count query, so `totalElements`
reflects only matching rows. JSON columns use `jsonArrayContains` (`json_each`
over the declared column, JSON scalar type identity); every non-JSON column
supports scalar operators:

- `eq` / `ne` with one JSON scalar (`null` renders `IS NULL` / `IS NOT NULL`);
- `isNull` / `isNotNull` with no operand;
- `in` / `notIn` with a non-empty list of non-null JSON scalars (NULL rows never
  match, like SQL);
- `contains` / `like` with a string, rendered as `LIKE ? ESCAPE '\'`:
  `contains` escapes `%`/`_` in the operand and wraps it in `%`, `like` binds
  the pattern unchanged. Both follow SQLite's default `LIKE` (ASCII
  case-insensitive) and never match NULL.

Top-level entries combine with AND; `{ operator: 'or' | 'and', predicates:
[...] }` groups nested predicates, rendered parenthesized in SQL.

```ts
import type { Incident } from './incident';
import type { DrizzleRepository } from '@ndigo/orm-drizzle';

// Incident declares `@column({ type: 'json' }) tags: string[];` and
// `@column({ type: 'datetime', nullable: true }) archivedAt: Date | null;`
async function activeIncidents(repository: DrizzleRepository<Incident, number>, tag: string) {
    return repository.findPage({
        page: 1,
        size: 20,
        where: [
            { property: 'archivedAt', operator: 'isNull' },
            { property: 'tags', operator: 'jsonArrayContains', value: tag },
        ],
    });
}
```

Unknown fields, the wrong column family (scalar operator on a `json` column or
`jsonArrayContains` on a scalar one), unsupported operators, and invalid
operands fail before any SQL executes; malformed or non-array JSON cells are
treated as non-matching instead of raising a SQLite JSON error.

A free-text search across several columns is an `or` group:

```ts
const page = await repository.findPage({
    page: 1,
    size: 20,
    sort: [{ property: 'id', direction: 'desc' }],
    where: [
        { property: 'archivedAt', operator: 'isNull' },
        {
            operator: 'or',
            predicates: [
                { property: 'title', operator: 'contains', value: term },
                { property: 'owner', operator: 'contains', value: term },
            ],
        },
    ],
});
// page.content: matching rows; page.totalElements: matching count from SQL
```

### Raw mapped SQL

`DrizzleRepository.query(sql, params)` runs a parameterized statement and maps every row onto
the entity through the same column codecs as other reads (dates to `Date`, `json` columns
parsed):

```ts
const rows = await repository.query('SELECT * FROM "incidents" WHERE "owner" = ? ORDER BY "id" LIMIT ?', ['ada', 10]);
```

It is the escape hatch for queries the predicate model cannot express (joins, aggregates). It
returns the mapped rows only — no totals or limit wrapping; use `findPage` for paged reads
with `totalElements`/`totalPages`.

### Scalar filters and derived queries

For equality with ordering and a per-method query, extend
`DrizzleDerivedQueryRepository` and delegate the method name to `derive`, which
parses it against entity metadata and runs one parameterized, ordered SQL
query:

```ts
import type { Comment } from './comment';
import { DrizzleDerivedQueryRepository } from '@ndigo/orm-drizzle';

class CommentRepository extends DrizzleDerivedQueryRepository<Comment, number> {
    byIncident(incidentId: number): Promise<Comment[]> {
        return this.derive('findByIncidentIdOrderByIdAsc', [incidentId]);
    }
}
```

The grammar covers `findBy<Property>`, `…And<Property>`,
`OrderBy<Property>[Asc|Desc]`, and a trailing `First`/`Top<N>` limit. Every
property is a declared entity column and every value is bound; a `null`
argument compiles to `IS NULL` (`findByArchivedAt(null)`). Prefer
`findPage` when the read needs paging, totals, or predicates.

### Foreign-key enforcement

SQLite/libSQL enforces `FOREIGN KEY` constraints only with
`PRAGMA foreign_keys = ON` per connection. The pinned `@libsql/client` 0.18.0
enables it for every connection `DrizzleDataSource` opens, so an orphan insert
fails with `SQLITE_CONSTRAINT: FOREIGN KEY constraint failed`. A custom driver
or pooled connection that does not set the pragma silently accepts orphans:
check with `PRAGMA foreign_keys` and keep it on outside a transaction. See
[ORM & Migrations](../../docs/guides/orm-and-migrations.md#foreign-key-enforcement).

### Migrations

Two layers, both additive on the runner:

- **Versioned migration files** — `db/migrations/<NNNN>-<slug>.ts`, one
  module exporting a `Migration` per file. `loadMigrations(dir)` discovers
  and orders them (versions come from the exports; filenames are cosmetic),
  `nextMigrationVersion(dir)` probes the next free version, and
  `migrateOnBoot({ dataSource, dir })` applies pending ones at startup —
  failing closed (a boot that would serve against a stale schema stops).
  The `DrizzleMigrator` contract itself is unchanged.
- **The lifecycle around the runner** — runs with pending migrations hold a
  SQLite-native lease (up-to-date databases skip it; contention fails loud by
  default, waits with `lockWaitMs`, or skips with `skipIfLocked`; release
  retries transient `SQLITE_BUSY`), `migrator.lockStatus()` /
  `migrator.releaseStaleLock()` inspect and clear stale leases without direct
  table SQL, declared checksums are verified against the journal before any
  SQL (a migration edited after it applied fails the run),
  `migrate(migrations, { to })` stages a rollout by applying only pending
  versions up to the target, and `migrator.plan()` previews a run without
  executing. The runner stays forward-fix: no `down()`, downgrade is
  restore-from-backup.
- **Generation from entity metadata** — `projectEntities(entities)` renders
  the snapshot shape (`db/schema.json`, `predicate`-versioned);
  `diffProjections(before, after)` renders the SQL delta (create/alter/drop)
  with anything the metadata predicate cannot express reported as
  unsupported; `renderMigrationFile` + `renderSnapshot`/`readSnapshot` are
  the committed artifacts. `ndigo db generate` (see [ORM & Migrations](../../docs/guides/orm-and-migrations.md)) drives the whole
  loop against the committed snapshot, so regeneration is byte-identical —
  the CI freshness gate's premise. A refused delta (unacknowledged drops or
  changes the predicate cannot express) exits non-zero without writing a
  migration or the snapshot; the guide documents the two-step
  nullable → backfill → rebuild recipe for adding a required column.

```ts
// db/migrations/0001-initial.ts
import type { Migration } from '@ndigo/orm-drizzle';
import { createTableStatements } from '@ndigo/orm-drizzle'; // or a generated file's ctx.batch body

const migration: Migration = {
    version: 1,
    description: 'initial schema',
    up: (ctx) => ctx.batch(createTableStatements([User])),
};

export default migration;
```

### Wire it into a Node application

The application owns the data source lifecycle. Register it under the ORM's
`DATA_SOURCE` token, then initialize the schema in the platform's
`beforeStart` hook — after the context is refreshed, before the server binds:

```ts
// src/data-configuration.ts
import { configuration, entry } from '@ndigo/context';
import { DATA_SOURCE } from '@ndigo/orm';
import { DrizzleDataSource } from '@ndigo/orm-drizzle';

@configuration
export class DataConfiguration {
    @entry(DATA_SOURCE)
    dataSource() {
        return new DrizzleDataSource({ url: 'file:./data/app.db' });
    }
}
```

```ts
// src/index.ts
import { createNodeApplication } from '@ndigo/platform-node';
import { DATA_SOURCE } from '@ndigo/orm';
import { DrizzleDataSource, migrateOnBoot } from '@ndigo/orm-drizzle';
import { AppConfiguration } from './app-configuration';
import { DataConfiguration } from './data-configuration';
import { Incident } from './incident';

const app = await createNodeApplication([DataConfiguration, AppConfiguration], {
    beforeStart: async (context) => {
        const dataSource = context.getValue(DATA_SOURCE) as DrizzleDataSource;
        await dataSource.init([Incident]); // CREATE TABLE IF NOT EXISTS; idempotent
        await migrateOnBoot({ dataSource, dir: 'db/migrations' }); // versioned files, when present
    },
});
```

`beforeStart` runs after the context is refreshed and before the HTTP server
binds; a throw closes the context and fails boot. `dataSource.init()` is
idempotent, so a fresh database and a migrated one can share the same call.

An `@entry` method receives no arguments. To consume the data source, extend
`AsApplicationContextAware` on the entry-created class and resolve it from
`this.applicationContext` inside a method — the context is injected after
construction, so do not read it in a field initializer or the constructor:

```ts
import { AsApplicationContextAware, configuration, ContextToken, entry } from '@ndigo/context';
import { DrizzleDataSource } from '@ndigo/orm-drizzle';

const DRIZZLE_DATA_SOURCE = new ContextToken<DrizzleDataSource>('drizzleDataSource');

class IncidentRepository extends AsApplicationContextAware(class {}) {
    #dataSource?: DrizzleDataSource;

    get dataSource(): DrizzleDataSource {
        return (this.#dataSource ??= this.applicationContext!.getValue(DRIZZLE_DATA_SOURCE));
    }
}

@configuration
export class AppConfiguration {
    @entry()
    incidents() {
        return new IncidentRepository();
    }
}
```

The configuration instance itself is not an entry and does not receive
`applicationContext`; resolve dependencies from entry-created instances.

The test harness (`bootNodeApp`) processes entry instances the same way, but
does not run `beforeStart`. Initialize the source in `beforeAll` (or a test
configuration) when a test needs persistence.

The `apps/05-ndigo-api` demo uses a module-level lazy singleton instead of
`beforeStart`; that works when the first controller call can initialize the
source. Prefer `beforeStart` when the app must fail closed before serving.

### Repository contract

`DrizzleRepository<T, ID>` implements `AsyncRepository<T, ID>` from
`@ndigo/orm`. Backend-neutral consumers can await its CRUD, relation, and
pagination methods, or use an in-memory repository through
`toAsyncRepository`. Synchronous `Repository` remains a separate contract;
database operations are not made synchronous.

### Durable opaque sessions

`LibSQLSessionStore` implements the capability-owned `SessionStore` contract.
Opt in by passing it to `CredentialsAuthAdapter` or `NodeSessionRouteHandlerInterceptor`;
memory sessions remain the default. No Redis dependency or universal storage
API is introduced.

```ts
import { LibSQLSessionStore } from '@ndigo/orm-drizzle';

const sessions = new LibSQLSessionStore({ url: 'file:./sessions.db', maxSessions: 512 });
await sessions.initialize(); // explicit application provisioning/startup
// Pass sessions to your credentials adapter and cookie-session interceptor.
// Register sessions as a container value, or dispose it after draining consumers:
sessions.dispose();
```

Construction performs no SQL. `initialize()` explicitly and idempotently
creates only `ndigo_sessions` and its expiry index; it never drops or migrates
application tables. The same layout can be provisioned from an application
migration instead — `ndigoSessionsStatements()` exports the exact statements
(`initialize` runs) so the DDL comes from the documented source, not copied
compiled constants:

```ts
import { ndigoSessionsStatements } from '@ndigo/orm-drizzle';

// e.g. inside a Drizzle migration, against the app's own client:
for (const sql of ndigoSessionsStatements()) client.run(sql);
```

Isolate applications/environments by database: the fixed table is a
database-wide namespace, not a tenant boundary.

The store persists principal id/name/roles, token version, issue time and
absolute expiry, restoring `DefaultPrincipal` role methods on read. Malformed
rows and backend faults reject rather than becoming misses or triggering
memory fallback. IDs are opaque random 32-byte base64url tokens. Reads purge
expired sessions; rotation is one atomic conditional SQL update, invalidating
the old id and returning `{ id, expiresAt }` with the original absolute
expiry. Exactly one contender can rotate an id; unknown/expired ids reject.
TTLs are positive integer milliseconds. Creation purges expired rows and
atomically enforces the shared live-session cap (default 512). Configure the
same cap across instances and keep their clocks synchronized.

Injected `client` values are borrowed unless `ownsClient: true` transfers
ownership; internally-created clients are owned. Injected clients must use the
default `intMode: 'number'` for strict integer decoding. `dispose()` and
`destroy()` are idempotent, close only owned clients and reject subsequent store
operations. `destroy()` is the supported application-context shutdown bridge
(`Destroyable`); stop and drain session consumers first because disposal does
not drain pending operations.

Four wiring rules the demos hit in practice:

- **Share the app's data-source client for transactional parity.** Pass
  `client: dataSource.client` — the borrowed `TransactionScopedClient`
  routes statements into an open `@transactional` boundary exactly like the
  outbox store does, so a session rotation inside a transactional method
  joins it. A standalone `url` gives the store its own client and its own
  transaction scope.
- **`:memory:` is per client.** Every internally-created client gets its own
  private database; two `LibSQLSessionStore` instances with
  `url: ':memory:'` never see each other's sessions. Sharing the app client
  (above) is the only way several stores end up in one `:memory:` database.
- **Keep `ndigo_sessions` out of the entity snapshot.** The table is
  framework-owned and provisioned by `initialize()`/the DDL statements — it
  is not an application entity, so it must not appear in `db/schema.json`
  (or the schema snapshot check drifts).
- **Dispose the store before the shared client.** A borrowing store closes
  nothing, but its operations must finish before the data-source client
  closes: drain consumers → `sessions.dispose()` → the data source's own
  teardown.
- **Expiry tests need no sleeping.** Pass `clock: () => now` (default
  `Date.now`) and advance a fake clock instead of creating 1 ms sessions
  and sleeping:

    ```ts
    let now = Date.now();
    const sessions = new LibSQLSessionStore({ url: 'file:./sessions.db', clock: () => now });
    await sessions.initialize();
    const id = await sessions.create(record, 30 * 60 * 1000);
    now += 30 * 60 * 1000 + 1; // expire it
    await sessions.get(id); // null — TTL enforced on read
    ```

    Before provisioning runs, the store's operations reject with a
    provisioning hint instead of LibSQL's raw `no such table` error:
    `LibSQL session store is not provisioned: the 'ndigo_sessions' table is
  missing. Run await store.initialize() during application startup, or
  provision the same layout from an application migration via
  ndigoSessionsStatements()`.

### Durable OIDC stores

`LibSQLPendingAuthorizationStore` (`PendingAuthorizationStore`),
`LibSQLRefreshTokenStore` (`RefreshTokenStore`), and
`LibSQLOIDCRefreshTokenVault` (`OIDCRefreshTokenVault`) persist the OIDC
authorization-code and server-session seams in libSQL/SQLite, so redirects,
refreshes, and the server-held provider refresh token survive restarts and
work across instances:

```ts
import {
    LibSQLOIDCRefreshTokenVault,
    LibSQLPendingAuthorizationStore,
    LibSQLRefreshTokenStore,
} from '@ndigo/orm-drizzle';

const url = 'file:./auth.db';
const pendingStore = new LibSQLPendingAuthorizationStore({ url });
const refreshStore = new LibSQLRefreshTokenStore({ url });
const refreshTokenVault = new LibSQLOIDCRefreshTokenVault({ url });

// OIDCAdapter({ ..., pendingStore, refreshStore }) or
// OIDCSessionBridge({ oidc: { ..., pendingStore, refreshStore }, refreshTokenVault, ... })
```

- **Tables and provisioning.** `ndigo_oidc_pending_authorizations`,
  `ndigo_oidc_refresh_bindings`, and `ndigo_oidc_session_refresh_tokens` are
  framework-owned and ensured lazily on first operation (construction performs
  no SQL). `ndigoOidcStatements()` exports the exact DDL for application
  migrations; keep the tables out of `db/schema.json`.
- **Expiry and caps.** Pending requests purge when expired on read/write and
  evict the oldest above `maxEntries` (default 20). Refresh bindings default
  to 100 and the vault to 256, evicting oldest-`stored_at` rows first.
  `clock` injects a deterministic clock for tests.
- **Shared-storage semantics.** Same `LibSQLConnectionOptions` and
  owned/borrowed client lifecycle as the other libSQL stores: a borrowed
  `client` stays open on `destroy()` unless `ownsClient: true`, statements
  retry `SQLITE_BUSY` via `busyRetry`, and `initialize()` explicitly provisions
  the schema. Pending/refresh values and vault tokens are bearer credentials —
  restrict database access and never log them.
- **Server bridge.** Pass the pending/refresh stores to `OIDCAdapter` (or
  `OIDCSessionBridge.oidc`) and the vault to `OIDCSessionBridge` — see
  [Browser Authentication & OIDC §6](../../docs/guides/browser-authentication-and-oidc.md#6-the-server-callback-bridge)
  and [`@ndigo/auth-server`](../ndigo-auth-server/README.md#server-side-oidc-session-bridge).

### Shared rate limiter on libSQL

`LibSQLRateLimiter` implements the `RateLimiter` SPI from `@ndigo/rate-limit`
over a libSQL/SQLite database, so a multi-process cluster sharing one database
file (or one remote libSQL database) enforces one rate-limit budget **without
Redis**. Register it under the platform's `RATE_LIMITER` entry:

```ts
import { LibSQLRateLimiter } from '@ndigo/orm-drizzle';

const limiter = new LibSQLRateLimiter({
    url: 'file:./app.db',
    namespace: 'prod',
});
// Register `limiter` under the RATE_LIMITER entry (the platform mapping
// resolves the entry late); destroy it on shutdown.
```

- **Bucket key.** One row per `ndigo:rl:<namespace>:<windowMs>:<key>` in the
  fixed `ndigo_rate_limits` table. Through the platform interceptor `key` is
  `<route pattern>:<peer>`, so the full budget key is
  `(windowMs, route pattern, peer)`; different windows and routes never share a
  budget.
- **Atomic and shared.** Consume is one
  `INSERT … ON CONFLICT DO UPDATE … RETURNING` statement that increments a live
  bucket or resets an expired one, so concurrent writers in any process cannot
  lose an update. `SQLITE_BUSY` contention retries with an event-loop-yielding
  pause (`busyRetry`, default 20 × 25 ms). Windows are anchored at the first
  request of the window, and `retryAfterMs` is the exact remaining window.
- **Bounded storage.** Expired rows are swept every 30 s by default; rows above
  `maxEntries` (default 10 000) are evicted oldest-expiry first. Call `sweep()`
  deterministically, or pass `sweepIntervalMs: 0` to disable automatic sweeps.
- **Provisioning.** The table and its expiry index are created idempotently on
  first use, or provision them from an application migration with
  `ndigoRateLimitsStatements()`. `ndigo_rate_limits` is framework-owned — keep
  it out of `db/schema.json`, like the other libSQL framework tables.
- **Failure policy.** Fail-closed by default: a store failure rejects the
  consume. `onError: 'fail-open'` logs through `@ndigo/log` and allows the
  request. Malformed policies always throw `RangeError`.

Connection options match the other libSQL stores: `url`/`authToken` or a
borrowed `client` (`ownsClient: true` transfers ownership), `timeout`/
`concurrency` for the pool, and `clock` for deterministic window tests.
`destroy()` seals the limiter and closes an owned client; borrowed clients
stay open. `ndigoRateLimitsStatements()` exports the exact DDL.
Multi-process tests (`test/libsql-rate-limiter.spec.ts`) spawn two separate
Node processes against one file database to prove the shared budget.

### Durable jobs and the transactional outbox

`LibSQLJobStore` implements the `JobDriver` contract from `@ndigo/jobs`, and
`LibSQLOutboxStore` implements its `OutboxStore` contract. Together they close
the "commit side effect with the data" gap: an `append()` made inside a
`@transactional` method joins the open transaction when the store shares the
`DrizzleDataSource` client — the client routes the statements of the transaction
boundary's async context into it (`@libsql/client` 0.18 pools connections, so
sharing the client, not merely the database file, is what carries the
guarantee).

```ts
import { LibSQLJobStore, LibSQLOutboxStore } from '@ndigo/orm-drizzle';

// Worker processes: an isolated connection per runner.
const jobs = new LibSQLJobStore({ url: 'file:./jobs.db' });

// The application: append joins @transactional boundaries.
const outbox = new LibSQLOutboxStore({ client: dataSource.client });
```

`claim` is a single `UPDATE … WHERE id IN (SELECT …) RETURNING` statement, so
two workers on one database never lease the same job; expired leases are
reclaimed by the next `claim`. Borrowed clients stay open on `dispose()`
unless `ownsClient` transfers ownership.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

## Development

```bash
pnpm --filter @ndigo/orm-drizzle build:lib
pnpm --filter @ndigo/orm-drizzle test
```

## See Also

- [@ndigo/orm](../ndigo-orm/README.md) — the entity metadata and repository contracts this adapter implements
- [Authentication & Sessions](../../docs/guides/authentication-and-sessions.md) — wiring `LibSQLSessionStore` into credentials auth and cookie sessions
- [Browser Authentication & OIDC](../../docs/guides/browser-authentication-and-oidc.md) — the OIDC adapter, durable OIDC stores, and server callback bridge
- [Rate Limiting](../../docs/guides/rate-limiting.md) — the `@rateLimit` policy, bucket key, and shared-store selection
- [Persistence & Shared Stores](../../docs/guides/persistence-and-shared-stores.md) — the memory-first persistence baseline, shared rate limiting, and durable-session posture

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
