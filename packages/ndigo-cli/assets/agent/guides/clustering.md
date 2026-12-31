# Clustering

When one Node process can't use all your CPU, you scale out. Clustering runs N copies of the same application under one supervisor, with each slot handling its own graceful shutdown. Single-executor work — scheduled tasks, locks, jobs — is arbitrated by the existing contracts, so no extra coordination is needed.

**Use for:** running multiple worker processes behind one supervisor.

**Not for:** horizontal scaling across machines; clustering is single-machine multi-process. For cross-node work, use [Distributed Locks](distributed-locks.md) and shared stores.

`@ndigo/cluster` is a supervisor, not a coordinator: no leader, no discovery, no state sync.

**Audience:** Node application developers and operators · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference package:** `packages/ndigo-cluster`

## What you'll learn

- Run the supervisor with a worker-slot count.
- Assign ports and slot identity to children.
- Relay signals into each child’s graceful shutdown.
- Bound restart backoff and fail closed on crash loops.
- Combine clustering with single-executor work.

## The model

`@ndigo/cluster` is a **supervisor, not a coordinator**. There is no leader,
no discovery, no state sync: job leases (`@ndigo/jobs`) and
`@scheduled({ lock })` (`@ndigo/locks`) already make replicated slots
single-executor — use `oncePerFire: true` with a cron schedule for clustered
scheduled tasks, since the default lock release lets a jittered sibling repeat
the same wall-clock fire and `fixedRate` anchors differ per process (see
[Distributed Locks](distributed-locks.md)). The package owns only the process shell:

- **Spawn** `size` children running the same command;
- **Relay** `SIGINT`/`SIGTERM` to every child — each child performs its own
  `gracefulShutdown` (server drain first, context close, deadline);
- **Respawn** crashed slots with exponential backoff, fail-closed behind a
  crash-loop window;
- **Abort** on a second signal (immediate `SIGKILL`, exit 1).

## Using it

```ts
import { ClusterRunner } from '@ndigo/cluster';

const start = new ClusterRunner({
    size: 4,
    command: ['node', 'dist/main.js'],
    basePort: 3000, // each child gets PORT = 3000 + slot
}).run(); // signal handlers installed — nothing else to do
```

Each child sees `NDIGO_CLUSTER_SLOT` (0-based) and `NDIGO_CLUSTER_SIZE`; with
`basePort` (or pinned `ports`), `PORT = base + slot`. Every child environment
is the supervisor's `process.env` merged with `env`, then the slot variables —
custom `spawner` functions receive the full merged record too (previously only
the default spawner inherited `process.env`).

## Contract details

| Event                    | Behavior                                                                                                                                                                                                                                                                                                                                                            |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| First signal / `stop`    | `SIGTERM` to every child; children drain themselves; cluster exits with the worst **final drain** child code (recovered crashes from earlier respawns do not pollute it; 0 by default). Never respawns.                                                                                                                                                             |
| Child exits unexpectedly | Respawn with backoff (`base × 2ⁿ`, clamped, jittered).                                                                                                                                                                                                                                                                                                              |
| Crash-loop guard         | `maxRestartsPerWindow` respawns per slot per window (default 5 / 60 s) — the next death **tears down the whole cluster**: the sick slot never respawns again, every sibling is force-killed, and `run` settles with `reason: 'crash-loop'` (exit `1`, or the worst sibling code seen before the trip, whichever is higher). Fail-closed: nothing outlives the trip. |
| Child ignores the signal | Force-killed after `shutdownTimeoutMs` (default **12 s** — 2 s of slack over the Node platform's 10 s graceful-teardown budget, so the child's own deadline fires first; keep it above the child budget if you raise either). The default spawner signals/kills the child's whole POSIX process group, so `tsx`-style grandchildren are not orphaned.               |
| Second signal / `abort`  | Immediate `SIGKILL` of every child, exit 1. A `stop` after an abort is a no-op — the abort outcome stands.                                                                                                                                                                                                                                                          |
| Spawn failure            | A slot that cannot spawn (e.g. a missing binary) aborts the cluster fail-closed: siblings are killed, `run` settles with `reason: 'aborted'`, exit 1 — no child is orphaned.                                                                                                                                                                                        |
| Child exits 0 on its own | Still an unexpected exit — respawned. Deliberate ends only come through the relay, `stop`, or `abort`.                                                                                                                                                                                                                                                              |
| Live inspection          | `runner.slots()` returns live snapshots (`pid`, `status`, `exitCode`, `restarts`) while `run()` is active; `onSlotEvent` receives spawn/exit events (`{ type, slot, pid, exitCode, restarts }`). You do not need app stdout lines to observe live pids.                                                                                                             |
| `ndigo serve --cluster`  | Slot count: `--cluster`, then `NDIGO_CLUSTER_SIZE` (ignored inside a slot child), then 1. Base port: `--port`, then `PORT`, then 3000 when clustered — so every slot gets a distinct `PORT` even with default flags.                                                                                                                                                |

## What single-executor needs AFTER clustering

The cluster gives you N copies; the guarantees come from the entries you
already have:

- `@scheduled({ lock: '…', oncePerFire: true })` on a cron schedule runs once
  per wall-clock fire cluster-wide (see [Distributed Locks](distributed-locks.md)).
- `@jobHandler` work claims atomically — workers may all poll, only
  one leases.
- Sessions/caches/rates with shared-store drivers keep their cross-node
  semantics ([Persistence & Shared Stores](persistence-and-shared-stores.md)).

## See also

- [Deployment & Production](deployment-and-production-readiness.md) — clustered operation and the production checklist
- `gracefulShutdown` (`@ndigo/platform-node`) — what each child runs on the
  relayed signal.
  on.
