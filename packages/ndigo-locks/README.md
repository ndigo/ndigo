# @ndigo/locks

> Distributed locks with fencing tokens for Node.js.

A lock is a **lease**: acquiring sets a TTL, and the holder must finish (or
extend via `renew`) inside it. Every acquisition gets a fresh monotonic
**fencing token**, and only the handle holding the current token can renew or
release the lease — a stale holder (its lease expired, another node acquired)
can never interfere with a successor. That is the exact protection
`@scheduled({ lock })` needs across processes.

## Installation

```bash
pnpm add @ndigo/locks
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

Durable backends are optional and owned by the integration packages:
`@ndigo/redis` (`@ndigo/redis/locks` — `RedisLockDriver`) for multi-machine
coordination, and `@ndigo/orm-drizzle` (`LibSQLLockDriver`) for multi-process
apps sharing one SQLite/libSQL file on a host. For same-origin coordination
without either, `WebLocksLockDriver` uses `navigator.locks` (browsers and
Node 26+).

## Getting Started

Single node (default, zero config):

```ts
import { InProcessLockDriver } from '@ndigo/locks';

const locks = new InProcessLockDriver();
const lease = await locks.acquire('payroll-window', { ttlMs: 30_000 });

if (lease === null) {
    // Another holder owns the lease — skip or wait (non-blocking contract).
} else {
    try {
        // …only one holder ever reaches this point…
    } finally {
        await lease.release(); // never leak the lease on a throw
    }
}
```

Multi-process on one host: register a `LibSQLLockDriver` from
`@ndigo/orm-drizzle` over the shared SQLite/libSQL file. Multi-node: register a
`RedisLockDriver` entry (see [Distributed Locks](../../docs/guides/distributed-locks.md));
the same code coordinates across processes.

## Usage

- `@scheduled({ lock: 'key' })` — the primary consumer: the runner acquires
  the named lock before each fire and releases it in the `finally`, so one
  node executes the schedule while others skip (contended fires are logged).
  Tune with `lockWait` / `lockWaitStep` / `lockTTL`.
- `NodeAutoConfiguration` registers a `lockDriver` entry automatically
  (in-process default; replace with the Redis driver for multi-node).

### Driver parity notes

- **Tokens are consecutive.** Only a successful `acquire` advances the
  per-key counter — a contended attempt returns `null` and burns nothing — so
  both drivers emit the same sequence (1, 2, 3, …) for the same acquire
  history, and a released key's successor sees exactly `prior + 1`.
- **`close()` releases this driver's own leases**, token-checked: a
  successor's lease (another driver, or a re-acquisition) is never touched
  (same fencing rule as `release()`).
- **Clock skew (Redis).** `LockHandle.expiresAt` is captured from the
  **client** clock (`now + ttlMs`) while the Redis TTL runs on the **server**
  clock. With skew, `expiresAt` is a diagnostic approximation; fencing is
  unaffected because every mutation re-checks the live server state via Lua.
  Healthy deployments keep NTP-synchronized clocks.
- **Redis `EXISTS`-based acquire** treats an expired key as free (the TTL
  reaps it lazily), exactly matching the in-process table — a lapsed lease is
  simply gone, no sweeper.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports:

- `LockDriver` / `LockHandle` / `LockAcquireOptions` — the contract
  (`acquire` is non-blocking; `renew`/`release` are token-checked).
- `InProcessLockDriver` — the process-wide default.
- `likeLockDriver` — structural guard for entries and options.
- `LOCK_DRIVER` — the context token for entry resolution.
- `LockDriverAware` / `AsLockDriverAware` / `likeLockDriverAware` — aware mixin
  for components that receive a lock driver via the application context.

## Development

```bash
pnpm --filter @ndigo/locks test    # vitest lane
pnpm --filter @ndigo/locks build:lib
```

## Contributing

Follow the repository's [contributing guide](../../CONTRIBUTING.md); lint
checks run with `--deny-warnings` (the `!` non-null assertion is banned).

## License

ISC — see the repository license.
