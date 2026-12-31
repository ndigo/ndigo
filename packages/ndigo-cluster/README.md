# @ndigo/cluster

> A process supervisor for Node.js applications — replicated worker slots
> with signal relay, graceful drains, and bounded-backoff restarts.

`@ndigo/cluster` is a **supervisor, not a coordinator**: every slot
runs the same application process, and the existing contracts arbitrate
single-executor work — job leases (`@ndigo/jobs`) and
`@scheduled({ lock })` (`@ndigo/locks`). This package owns only the
process shell: spawn `size` children with slot identity env, forward
`SIGINT`/`SIGTERM` into each child's **own** graceful shutdown, and respawn
crashed slots with exponential backoff inside a fail-closed crash-loop
window.

## Installation

```bash
pnpm add @ndigo/cluster
```

Prerequisites: Node.js ≥26 and pnpm ≥12.

## Getting Started

Replicate an application across N worker processes:

```ts
import { ClusterRunner } from '@ndigo/cluster';

const start = new ClusterRunner({
    size: 4, // worker slots (one per CPU, say)
    command: ['node', 'dist/main.js'],
    basePort: 3000, // each child gets PORT = 3000 + slot
}).run(); // spawns immediately; the runner installs
// the signal handlers and relays them — there is nothing else to do. An
// application with its own loop keeps it here; `start` resolves on stop.
```

Each child runs the SAME application; `NDIGO_CLUSTER_SLOT` (0-based),
`NDIGO_CLUSTER_SIZE`, and (with `basePort`) `PORT = base + slot` are visible
in the child's environment. Every child environment starts from the
supervisor's `process.env`, merged with the configured `env` and then the slot
variables — custom spawners receive that same full environment. The child
performs its own `gracefulShutdown()` — the relayed signal drains it.

## Usage

- **Signals.** The runner installs `SIGINT`/`SIGTERM` handlers: the first
  relays to every child (which then runs their own graceful shutdown); a
  second signal aborts immediately with exit code 1. Children that do not
  exit within `shutdownTimeoutMs` (default **12 s** — 2 s of slack over the
  Node platform's 10 s graceful-teardown budget, so the child's own deadline
  wins; raise it above the child budget if you raise that) are force-killed.
  The default spawner targets the child's whole process group on POSIX
  (`detached` + `kill(-pid, …)`), so `tsx`-style wrapper processes do not
  leave Node grandchildren orphaned.
- **Restarts.** A slot that exits unexpectedly is respawned with exponential
  backoff (`restartBaseMs` × 2ⁿ, clamped at `restartMaxMs`, jittered). The
  crash-loop guard fails the cluster after `maxRestartsPerWindow` respawns
  per slot per window — no churn.
- **Exit codes.** After a clean stop the cluster exits with the worst
  **final drain** child exit code — a crash that was already recovered by a
  respawn does not pollute the clean stop (previously it did). Abort exits 1;
  crash-loop exits with the worst observed child code (floor 1).
- **A child that exits 0 on its own** (it drained itself, no signal) counts
  as an unexpected exit and is respawned — deliberate shutdowns only happen
  through the relay, `stop()`, or `abort()`.
- **Live observability.** `runner.slots()` returns live slot snapshots
  (current child `pid`, status, exit code, restarts) while `run()` is active;
  `onSlotEvent` receives `{ type: 'spawned' | 'exited', slot, pid, exitCode,
  restarts }` for every child spawn/exit (crash exits included).
- `runCluster(options)` runs one to completion; `ndigo serve --cluster <n>`
  uses the same supervisor. `ndigo serve` takes the slot count from
  `--cluster`, then `NDIGO_CLUSTER_SIZE` (ignored inside a slot child), then
  1, and derives the clustered base port from `--port`, then `PORT`, then
  3000 — so every slot gets a distinct `PORT`.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports:

- `ClusterRunner` — the supervisor (`run()` / `stop()` / `abort()`).
- `runCluster` — run-to-completion entry.
- `ClusterChild` / `ClusterSpawner` / `ClusterSignalHost` — the injectable
  process and signal seams (tests and embeddings swap them).
- `ClusterSlotSnapshot` / `ClusterSlotEvent` / `ClusterRunResult` /
  `ClusterStopReason` — the observability types.

## Development

```bash
pnpm --filter @ndigo/cluster test     # unit + real-process lanes
pnpm --filter @ndigo/cluster build:lib
```

## Contributing

Follow the repository's [contributing guide](../../CONTRIBUTING.md); lint
checks run with `--deny-warnings` (the `!` non-null assertion is banned).

## License

ISC — see the repository license.
