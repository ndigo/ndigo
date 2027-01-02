# Background Jobs

Some work does not need to finish before the response: sending a receipt, generating a thumbnail, syncing a CRM record, or retrying a webhook. Background jobs run that work after the request, retry it on failure, and keep it durable across restarts. Ndigo records the job in the same transaction as the data change, so a rollback does not leave a side effect behind.

**Use for:** side effects that can finish after the response — email, thumbnails, webhooks, third-party sync.

**Not for:** work the response depends on; keep it inline. Use [scheduling](scheduling.md) for time-based runs and [distributed locks](distributed-locks.md) when only one node should execute.

`@ndigo/jobs` provides the `JobDriver` contract, worker execution, and the transactional outbox. Jobs are Node-only.

**Audience:** Node application developers · **Prerequisites:** Guides [ORM & Migrations](orm-and-migrations.md) and [Persistence & Shared Stores](persistence-and-shared-stores.md) · **Reference package:** `packages/ndigo-jobs`

## What you'll learn

- Implement or choose a `JobDriver`.
- Discover `@jobHandler` workers.
- Apply retries, timeouts, and spans.
- Use the durable libSQL and Redis drivers.
- Commit side effects with the transactional outbox.

## 1. Quickstart

Add a `@jobHandler` method to any registered entry, enqueue a job, and start a
runner:

```ts
import { jobHandler, JOB_QUEUE, JOB_RUNNER } from '@ndigo/jobs';
import { configuration, entry } from '@ndigo/context';

class EmailWorker {
    @jobHandler('email.send', { maxAttempts: 5, timeoutMs: 30_000 })
    async send(payload: unknown) {
        // payload is the JSON value enqueued with the job
    }
}

@configuration
class AppConfiguration {
    @entry()
    emailWorker() {
        return new EmailWorker();
    }
}

// After boot:
const context = await new ApplicationBuilder([NodeAutoConfiguration, AppConfiguration]).run();
context.getValue(JOB_RUNNER).start(); // workers start explicitly
await context.getValue(JOB_QUEUE).enqueue({
    type: 'email.send',
    payload: { to: 'a@b.c' },
    delayMs: 5_000,
});
```

`NodeAutoConfiguration` provides four entries:

- `jobDriver` — the default `InProcessJobDriver` (reference semantics,
  **not durable**: jobs vanish with the process),
- `jobQueue` — the producer facade (resolves the driver entry through the
  context),
- `jobHandlerRegistry` — discovers `@jobHandler` methods on every registered
  entry at refresh (ManagedLifecycle phase 0),
- `jobRunner` — the worker engine (phase 10, explicitly started).

The runner starts explicitly because a pending poll timer keeps the process
alive — the same reason `HTTPServer` does not self-start. Worker processes
call `start`; API-only processes leave it stopped. `autoStart: true` opts
into refresh-driven start.

## 2. Delivery semantics

- **At-least-once.** `claim` leases jobs for `leaseMs` and increments
  `attempts`; a crashed or timed-out delivery consumes an attempt, and the
  next `claim` reclaims the job when the lease expires (no sweeper, no leader
  election). A reclaimed job may execute once more even at `maxAttempts` —
  handlers must be idempotent.
- **Failures retry** with exponential backoff (1 s doubling, capped at 30 s)
  until `maxAttempts` (default 3), then fail terminally. Handler options
  (`@jobHandler(type, { maxAttempts, timeoutMs })`) override per-request
  values. Set `jobs.runner.backoffMs` (for example via
  `app.properties({ jobs: { runner: { backoffMs: 50 } } })`) to change the
  base delay; an explicit `JobRunner({ backoffMs })` function still wins.
- **`timeoutMs`** aborts the handler's `AbortSignal` and settles the attempt
  as failed; a handler that ignores the signal is still settled by the runner.
- **Payloads are JSON.** Enqueue fails loud on functions, symbols, bigints,
  circulars, and **`undefined` members** (use `null`); only a payload that
  _is_ `undefined` is normalized to `null`. Queue rows are plaintext — never
  enqueue secrets.
- **Handlers are cooperative.** `close` drains in-flight executions: a
  handler without `timeoutMs` that never resolves blocks shutdown — every
  handler with potentially-stalling work should set one.
- **Heartbeats settle before the terminal transition.** The runner awaits its
  last lease heartbeat before `complete`/`retry`/`fail`, and drivers treat a
  beat for a missing job as a no-op — the check and the extend are one atomic
  unit in the Redis driver.

Every execution records one INTERNAL span `jobs.job.<type>` (`job.id`,
`job.type`, `job.attempt`, `job.outcome`, `job.duration_ms`); retries log a
warning and terminal failures an error through `@ndigo/log`.

## 3. Durable drivers

| Driver               | Package              | Claim mechanism                                       |
| -------------------- | -------------------- | ----------------------------------------------------- |
| `InProcessJobDriver` | `@ndigo/jobs`        | In-memory map + runAt ordering (not durable)          |
| `LibSQLJobStore`     | `@ndigo/orm-drizzle` | One `UPDATE … RETURNING` statement (SQLite)           |
| `RedisJobDriver`     | `@ndigo/redis/jobs`  | One Lua script over ready/lease ZSETs + record hashes |

Register a durable driver under the `jobDriver` entry to replace the default:

```ts
import { JOB_DRIVER } from '@ndigo/jobs';
import { LibSQLJobStore } from '@ndigo/orm-drizzle';

@configuration
class JobsConfiguration {
    @entry(JOB_DRIVER)
    jobDriver() {
        return new LibSQLJobStore({ url: 'file:./jobs.db' });
    }
}
```

The libSQL store should own its connection (pass `url`) so the worker's claim
statements never share the application's transactional connection. The Redis
driver borrows a `RedisConnection` (the `RedisSocketFanout` pattern) and
isolates queues by `namespace`.

### Multiple connections to one store

The outbox and the worker often use different connections: the outbox shares
the application data source's client (it must see the same transaction), while
the job store owns a worker connection. Whether they see the same data depends
on the URL:

| Topology                                    | Same database? | Notes                                                                                                    |
| :------------------------------------------ | :------------- | :------------------------------------------------------------------------------------------------------- |
| Both `url: 'file:./app.db'`                 | ✅             | Two connections, one file. Reads see committed writes.                                                   |
| Both `url: ':memory:'`                      | ❌             | Each client is its own private in-memory database. A job enqueued by the app is invisible to the worker. |
| `:memory:` plus an injected shared `client` | ✅             | Pass the same `Client` to every store (`{ client }`).                                                    |
| `file:` mixed with `:memory:`               | ❌             | Different databases.                                                                                     |

For in-memory tests, either inject one client into every store, or use a temp
file per test. `DrizzleDataSource` takes a `url` (not a client), so a test that
needs the data source and the job store to share state should use a temp file.

When two connections write the same file, SQLite can answer `SQLITE_BUSY`.
**Do not use a large native `busy_timeout` in Node.** The native wait is
synchronous and blocks the event loop: a sibling writer in the same process
whose commit runs from a timer cannot commit while the waiting call blocks
(an in-process experiment with `PRAGMA busy_timeout = 5000` only failed after
5005 ms). Keep the native timeout small (the libSQL client default of `0` —
immediate failure — is ideal) and let the framework retry in JavaScript:

- The libSQL stores (`LibSQLJobStore`, `LibSQLOutboxStore`,
  `LibSQLQueueMessageStore`, `LibSQLSessionStore`, `LibSQLRateLimiter`, and the
  OIDC stores) retry `SQLITE_BUSY` / `database is locked` in JS with an
  **event-loop-yielding timer pause**
  between attempts — default 20 attempts × 25 ms (≈ 0.5 s). The timer yields,
  so a same-process writer can commit and the next attempt succeeds.
- Tune or disable the policy per store with `busyRetry`:
  `new LibSQLJobStore({ url, busyRetry: { attempts: 10, delayMs: 20 } })`
  (`attempts: 1` disables retries).
- The stores (and `DrizzleDataSource`) also take the shared libSQL connection
  options: `timeout` sets the native busy timeout on **every** pooled connection
  (libSQL's default pool is 20 connections; a per-connection `PRAGMA` does not
  reach connections opened later), and `concurrency` caps the pool size —
  e.g. `new LibSQLJobStore({ url: 'file:./jobs.db', timeout: 100, concurrency: 4 })`.
  Keep `timeout` small for the event-loop reason above.
- Schema initialization is recoverable: a transient failure is retried within
  the same call when busy, and a failed schema batch clears its memo so the
  next operation re-runs the DDL instead of rejecting forever.
- WAL is still worth enabling (`PRAGMA journal_mode = WAL`) for concurrent
  readers, and write transactions must stay short — never hold one open across
  unrelated I/O.

```ts
// A small native timeout is fine; avoid blocking waits like 5000.
// WAL is per-database (persistent), set it once on a client you own:
const setup = createClient({ url: 'file:./jobs.db', timeout: 100 });
await setup.execute('PRAGMA journal_mode = WAL');
setup.close();

// The store's JS retry handles SQLITE_BUSY without blocking the event loop.
const store = new LibSQLJobStore({ url: 'file:./jobs.db' });
```

**Will my queued job see the app's data?** With a shared file or a shared
client, yes once the transaction commits. With two `:memory:` connections, no.

## 4. The transactional outbox

The failure mode every application hits: sending the message inside the
transaction risks announcing a rolled-back order; sending after commit risks
losing it on a crash. The outbox removes both: record the side effect in the
same transaction, publish it afterwards.

```ts
import { DrizzleTransactionManager, LibSQLOutboxStore } from '@ndigo/orm-drizzle';
import { JobOutboxPublisher, OutboxRelay, JOB_QUEUE } from '@ndigo/jobs';

const outbox = new LibSQLOutboxStore({
    client: dataSource.client, // SAME client as the data source
    autoInitialize: false,
});
await outbox.initialize(); // after migrations/pool pragmas
const relay = new OutboxRelay({
    store: outbox,
    publisher: new JobOutboxPublisher(context.getValue(JOB_QUEUE)),
});
relay.start(); // or register the relay and let the container auto-start it

// Manager-started transaction: append joins the same boundary.
const transactions = new DrizzleTransactionManager(dataSource);
await transactions.run(async () => {
    await saveOrder(order);
    await outbox.append({ type: 'order.placed', payload: { id: order.id } });
    // commit ⇒ the relay publishes; throw ⇒ neither survives
});
```

`DrizzleTransactionManager.run()` opens an interactive transaction (`client.transaction('write')`)
and binds it to the callback's async context; `outbox.append()` on the same
client routes its `INSERT` into that open boundary. A nested `run()` joins the
outer transaction instead of starting a second one, and a throw rolls back
both the business write and the outbox row.

The advised `@transactional` decorator is the annotation-driven equivalent —
the instance has to be advised for the boundary to exist: register a rule
pairing `hasAnnotation(transactionalMethod)` with
`TransactionalMethodInterceptor` on the builder, or use `interceptMethods` for
a hand-built service ([Resilience & Retries](method-interception-and-resilience.md), §7). Both paths use the
same manager/client routing.

### Wiring a relay from a `@configuration` class

`@configuration` instances are constructed directly and are **not entries** —
they receive no `applicationContext`, and `@entry` factory methods take no
arguments, so `context.getValue(JOB_QUEUE)` cannot be called inside a factory.
The pattern is an **`ApplicationContextAware` entry**: resolve other entries
from `this.applicationContext.getValue(TOKEN)` inside a method (never a
constructor or field initializer). For the relay, register the aware publisher
as its own entry so the container injects it, and pass the same instance to the
relay entry:

```ts
import { AsApplicationContextAware, configuration, entry } from '@ndigo/context';
import { Null } from '@ndigo/core';
import { JOB_QUEUE, JobOutboxPublisher, OutboxRelay, type OutboxEntry, type OutboxPublisher } from '@ndigo/jobs';
import { DATA_SOURCE } from '@ndigo/orm';
import { DrizzleDataSource, LibSQLOutboxStore } from '@ndigo/orm-drizzle';

class ContextJobPublisher extends AsApplicationContextAware(Null) implements OutboxPublisher {
    async publish(entry: OutboxEntry): Promise<void> {
        const context = this.applicationContext;
        if (context === undefined || context === null) {
            throw new Error('ContextJobPublisher used before context injection');
        }
        await new JobOutboxPublisher(context.getValue(JOB_QUEUE)).publish(entry);
    }
}

@configuration
class OutboxConfiguration {
    readonly #dataSource = new DrizzleDataSource({ url: 'file:./app.db' });
    // Same client as the data source → appends join the transaction boundary.
    readonly #outbox = new LibSQLOutboxStore({ client: this.#dataSource.client, autoInitialize: false });
    readonly #publisher = new ContextJobPublisher();

    @entry(DATA_SOURCE)
    dataSource() {
        return this.#dataSource;
    }

    @entry()
    outbox() {
        return this.#outbox;
    }

    // Registered as an entry → the container injects its applicationContext.
    @entry()
    outboxPublisher() {
        return this.#publisher;
    }

    @entry()
    outboxRelay() {
        return new OutboxRelay({ store: this.#outbox, publisher: this.#publisher, autoStart: false });
    }
}
```

Because `ContextJobPublisher` resolves `JOB_QUEUE` lazily inside `publish()`,
entry registration order does not matter: the publisher's context is injected
when its entry is configured, and by first publish/relay-start the queue entry
exists. Call `await outbox.initialize()` from `beforeStart` after migrations
(see the recipe below). For a generic look at the aware pattern, see
[Dependency Injection & Lifecycle](dependency-injection-and-lifecycle.md), §2.

**Construction is the wiring.** `LibSQLOutboxStore` joins the caller's
transaction because it writes through the _same_ libSQL client the
`DrizzleTransactionManager` brackets with an interactive transaction
(`client.transaction('write')`) — the client routes the statements of the
boundary's async context into it. Hand it anything else and the guarantee is
gone. A statement issued from _another_ async context (a different request, a
worker) stays out of the boundary rather than joining it.

The relay claims unpublished entries with a lease, publishes through an
`OutboxPublisher` (the shipped `JobOutboxPublisher` enqueues the entry as a
job — type → job type, payload → job payload, and the entry's optional
`maxAttempts` / `timeoutMs` → the job's retry and timeout policy), then marks
the entry published. Pass the policy on `append` when it differs from the
queue/handler defaults:

```ts
await outbox.append({
    type: 'notification.send',
    payload: { id: order.id },
    maxAttempts: 10,
    timeoutMs: 30_000,
});
```

`JobOutboxPublisher` forwards those fields to `JobQueue.enqueue`; omitting
them leaves the job on the queue/driver defaults (no silent override). A
crashed relay or a failed publish leaves the entry claimable after its lease
expires: at-least-once, so consumers (the job handlers) must be idempotent.
Set `retainPublishedMs` to prune published history.

The relay auto-starts when registered as an entry (`ManagedLifecycle`). Pass
`autoStart: false` to `new OutboxRelay(...)` to register an inert entry and
call `start()` yourself — e.g. when the app's `startJobs` switch is off.

### A minimal outbox recipe

1. **Entity** — nothing to declare. `LibSQLOutboxStore` owns its `ndigo_outbox`
   table and must use the application data source's client so it joins the open
   transaction. Construction starts the DDL eagerly by default; pass
   `autoInitialize: false` to defer it past `beforeStart` migrations and pool
   pragmas, then call `await outbox.initialize()` before transactional work
   (a lazy first use inside an open transaction would join — and roll back
   with — that transaction). Provisioning is idempotent (`CREATE TABLE IF NOT
   EXISTS` + `SQLITE_BUSY` retry), so concurrent slots booting the same file
   are safe.
2. **Wiring** — construct the store and relay once; register them as entries
   if the container should close them.
3. **Relay schedule** — call `relay.start()` after boot, or let the container
   auto-start a registered relay (`autoStart: false` opts out). Tune
   `pollIntervalMs` for latency, keep `leaseMs` above the longest publish,
   and set `retainPublishedMs` to prune history.
4. **Deterministic test drain** — `await relay.tick()` is one asynchronous
   pass that returns how many entries were published; then drive the runner
   with `runner.tick()` / `runner.drain()`. For lease-expiry tests pass
   `clock: () => now` to `LibSQLOutboxStore` and a short `leaseMs` on the relay
   or `claimPending` instead of spying on `Date.now`.
5. **What `outbox.size()` measures** — only **unpublished** rows
   (`published_at IS NULL`, the relay backlog). `markPublished` stamps a row
   as published but does not delete it; published rows remain in
   `ndigo_outbox` until `relay`'s `retainPublishedMs` pruning runs or you call
   `await outbox.prunePublished(ageMs)`. So `size() === 0` after a relay pass
   means the backlog is drained, **not** that the table is empty — assert
   pruning with the number `prunePublished` returns (or a direct table count),
   never with `size()`.

```ts
// wiring
const outbox = new LibSQLOutboxStore({ client: dataSource.client });
const relay = new OutboxRelay({
    store: outbox,
    publisher: new JobOutboxPublisher(context.getValue(JOB_QUEUE)),
    pollIntervalMs: 250,
    retainPublishedMs: 24 * 60 * 60 * 1000,
});
relay.start();

// deterministic test: no timers (construct the relay without start(),
// or stop() it first)
await orderService.placeOrder(order); // appends inside the transaction
expect(await relay.tick()).toBe(1); // publish
expect(await runner.tick()).toBe(1); // claim
await runner.drain(); // execute the handler
expect(await outbox.size()).toBe(0); // backlog drained — published rows remain until pruned
```

A crash between the domain commit and the enqueue is now safe: the entry
commits with the domain row and the relay publishes it later. Delivery is
at-least-once, so the handler still has to be idempotent.

The store and relay behaviors above are covered by
`packages/ndigo-jobs/test/outbox.spec.ts` and
`packages/ndigo-orm-drizzle/test/libsql-outbox-store.spec.ts`.

## 5. Lifecycle and shutdown

- `jobHandlerRegistry` scans on refresh; `jobRunner.start` arms the poll
  loop; `stop` stops claiming while in-flight executions continue;
  `destroy` drains them and closes the runner (the container calls it on
  context close). Register them as container values, or leave them to
  `NodeAutoConfiguration`.
- Drivers close only clients they own; borrowed clients stay open. Stop and
  drain the runner (and relay) before closing their stores.
- Graceful shutdown order: stop accepting requests → `JOB_RUNNER.destroy()` →
  `OUTBOX_RELAY.destroy()` → close drivers/stores → close the context.
  `destroy()` stops claiming and drains in-flight executions; `stop()` stops
  claiming without waiting, and `drain()` waits without stopping new claims.
  For the relay, `destroy()` stops polling and awaits the pass in flight;
  `stop()` stops polling while the pass in flight completes on its own. There
  is no `close()` method on the relay.
- **Stalled-slot diagnostics:** `runner.diagnostics` returns
  `{ running, inFlight, lastPollAt, lastPollError, consecutivePollFailures }`.
  Poll-cycle failures (e.g. repeated `SQLITE_BUSY`) log as before and leave
  `lastPollError` + the consecutive count set until a cycle succeeds — log
  `runner.diagnostics` from a boot-readiness timeout or health endpoint to
  diagnose a slot that never becomes ready.

## 6. What is deliberately not here

Dead-letter inspection (`fail` is terminal; the error lives in the span and
log), distributed locks / leader election (`@scheduled` and jobs coordinate
through the driver's atomic claim only; keeps distributed scheduling
deferred), cron-persistent schedules, and a CLI. Each needs its own decision
record — see 's consequences.

## See also

- [Scheduling](scheduling.md): the trigger side — `@scheduled`
  for time-based work, jobs for delivered work.
- [Persistence & Shared Stores](persistence-and-shared-stores.md):
  the memory-first doctrine and the durable-store family the job stores join.
  record behind this surface.
