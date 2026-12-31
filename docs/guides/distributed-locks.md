# Distributed Locks

When several nodes run the same scheduled job, you usually want only one to execute it. Distributed locks make a scheduled task a single-executor across nodes: exactly one node runs, others skip. A fencing token prevents stale holders from corrupting state after a lease expires.

**Use for:** ensuring exactly one node executes a task across a cluster.

**Not for:** mutual exclusion within a single process; use language-level locks or the Web Locks driver. For work that must run on every node, don't lock.

Locks are the shared primitive behind multi-node scheduling and the cluster spine.

**Audience:** Node application developers and operators · **Prerequisites:** [Scheduling](scheduling.md) · **Reference package:** `packages/ndigo-locks`

## What you'll learn

- Model a lock as a lease with a fencing token.
- Use the in-process driver on a single node.
- Coordinate same-origin contexts with the Web Locks driver.
- Move to the Redis driver across nodes.
- Make a scheduled task single-executor.
- Handle expired leases and stale holders.

## The model: leases, not booleans

A lock is a **lease**: acquiring sets a TTL, and the holder must finish (or
extend) inside it. Every acquisition receives a fresh monotonic **fencing
token**; only the handle holding the current token can renew or release — a
stale holder (its lease expired, another node acquired) can never touch a
successor's lease. Expired leases are simply expired: no sweeper, no leader,
no coordinator.

**Fencing-token numbering is backend-defined but monotonic per key.** The
durable drivers (`RedisLockDriver`, `LibSQLLockDriver`) persist a per-key
counter starting at `1` — release, expiry takeover, and pruning never reset
it. `InProcessLockDriver` issues from one process-global counter (so tokens
are unique and monotonic, just not starting at `1` per key); `WebLocksLockDriver`
uses a local token that is not a distributed fence. Code should compare
tokens for equality/ordering rather than assume a first token's value.

## Single node: nothing to configure

The default driver is in-process with a **process-wide lease table** — every
`InProcessLockDriver` in the process coordinates, so two scheduler entries can
never double-run a locked task:

```ts
import { InProcessLockDriver } from '@ndigo/locks';

const locks = new InProcessLockDriver();
const lease = await locks.acquire('payroll-window', { ttlMs: 30_000 });
if (lease === null) {
    // Another holder owns it — skip or wait (the contract is non-blocking).
} else {
    try {
        // …only one holder reaches this point…
    } finally {
        await lease.release(); // never leak the lease on a throw
    }
}
```

## Same-origin contexts: Web Locks

Browsers and Node 26+ expose `navigator.locks`, which excludes holders across
every context of the same origin/agent (tabs, workers, and the Node agent).
`WebLocksLockDriver` maps the lease contract onto it: acquisition stays
non-blocking (Web Locks' `ifAvailable`), the TTL is emulated by releasing the
underlying lock when the lease lapses, and the fencing token is local —
`renew`/`release` after expiry fail, while Web Locks itself already excludes
other holders for as long as the request is pending. The token is therefore
not a distributed fence, and a lock never outlives the request that holds it.

```ts
import { WebLocksLockDriver } from '@ndigo/locks';

const locks = new WebLocksLockDriver(); // throws where no lock manager exists
const lease = await locks.acquire('payroll-window', { ttlMs: 30_000 });
```

Use it for browser-side coordination or a Redis-free Node dev/test path; use
the Redis driver when coordination must cross machines.

## Multi-process on one host: a shared SQLite file

When several processes on one machine share a SQLite/libSQL file, register
`LibSQLLockDriver` from `@ndigo/orm-drizzle` — one lease row per lock key with
atomic claim, expiry takeover, and a per-key monotonic token:

```ts
import { LOCK_DRIVER } from '@ndigo/locks';
import { LibSQLLockDriver } from '@ndigo/orm-drizzle';

@configuration
class LocksConfiguration {
    @entry(LOCK_DRIVER)
    lockDriver() {
        // Or borrow the application client: new LibSQLLockDriver({ client: dataSource.client })
        return new LibSQLLockDriver({ url: 'file:./app.db', namespace: 'prod' });
    }
}
```

- The lease table is `ndigo_locks` (created idempotently on first use;
  provision it from a migration with `ndigoLocksStatements()` if you prefer).
  It holds one row per physical key, including release tombstones, so tokens
  stay monotonic across release/expiry.
- Options: `client`/`ownsClient`, `url`/`authToken`, `namespace` (default
  `'ndigo'`; keys are hex-encoded so namespaces never alias), `busyRetry`
  (the shared event-loop-yielding `SQLITE_BUSY` retry policy), and `clock`
  (tests). Acquisition is a single conditional `INSERT … ON CONFLICT DO UPDATE`
  statement — two processes race safely without an explicit transaction.
- Keep transactions on the shared file short; the driver retries
  `SQLITE_BUSY` between attempts and yields to other writers.
- `destroy()` tombstones only the leases this instance acquired (token-guarded)
  and closes its own client.

## Multi node: one Redis connection

Register a durable driver under the `lockDriver` entry to replace the default
(which is in-process — correct on one node, meaningless across nodes):

```ts
import { LOCK_DRIVER } from '@ndigo/locks';
import { RedisConnection } from '@ndigo/redis';
import { RedisLockDriver } from '@ndigo/redis/locks';

const connection = new RedisConnection({ url: 'redis://…' });
await connection.connect();

@configuration
class LocksConfiguration {
    @entry(LOCK_DRIVER)
    lockDriver() {
        return new RedisLockDriver({ connection, namespace: 'prod' });
    }
}
```

One namespace per environment isolates lock spaces sharing one Redis; the
driver never connects or closes the borrowed connection (manage it like the
jobs driver's). The Lua scripts are the only atomicity the fencing needs
(`SET NX PX` + compare-and-delete).

## `@scheduled({ lock })`

Locked tasks are the primary consumer. The runner acquires the lock before
the run and releases it in a `finally`, so a throwing run can never wedge a
scheduled slot:

```ts
class PayrollController {
    @scheduled({ cron: '0 2 * * *', lock: 'payroll-window' })
    async closeBooks() {
        /* … */
    }
}
```

Options (both spec forms, decoration-time validated):

| Option         | Default  | Meaning                                                                                                                      |
| :------------- | :------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `lock`         | —        | The lock key; run only while the lease is held.                                                                              |
| `lockWait`     | skip     | Wait budget for a contended lock before skipping the fire (`'5s'`, `500`).                                                   |
| `lockWaitStep` | `100 ms` | Poll interval while waiting.                                                                                                 |
| `lockTTL`      | `60 s`   | Lease duration. Must cover the whole run — a lapsed lease lets another node take over (at-least-once posture).               |
| `oncePerFire`  | `false`  | Retain a per-fire claim (`<lock>:fire:<fireInstantMs>`) until `lockTTL` instead of releasing after the run; requires `lock`. |

- Same-tick fires run concurrently: two tasks sharing a lock on the same
  node resolve by registration order, the loser skips — that is the
  contract, not a race.
- A fire that skipped on contention is logged (`lock 'x' is held`) and the
  schedule continues; nothing is queued.
- A locked task with **no** lock driver fails loud at run time — an
  unguarded run would defeat the feature's purpose.
- **Release, jitter, and per-fire single execution.** The default `lock`
  releases in the run's `finally`: it excludes overlapping runs, not duplicate
  wraps of the same wall-clock fire. A sibling slot whose timer fires a few ms
  after the first finished re-acquires the freed lease and repeats the fire.
  Set `oncePerFire: true` (with `lock`) to key the lease per fire
  (`<lock>:fire:<fireInstantMs>`, derived from the tick instant) and retain it
  until `lockTTL` — the same wall-clock fire then runs on at most one node.
- **Cron over `fixedRate` for clustered single-execution.** Cron fires at
  absolute wall-clock instants, so nodes with synchronized clocks derive the
  same fire instant (and per-fire key). `fixedRate` is anchored at each
  process's registration time and `fixedDelay` at its completion time, so
  sibling slots drift: per-fire keys differ and `oncePerFire` cannot dedupe
  them. Keep `lockTTL` above the longest run + reboot/timer jitter; a lapsed
  lease still permits an at-least-once re-run.

## See also

- [Deployment & Production](deployment-and-production-readiness.md) — clustered operation and the production checklist
- The scheduler guide (05) for single-flight and `maxRunTime` semantics —
  the lock is the cross-process half of the same wrapper.
- The jobs guide (22) — leases, at-least-once, and `NodeAutoConfiguration`
  entry wiring share the same spine.
