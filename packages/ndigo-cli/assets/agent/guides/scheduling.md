# Scheduling

Some work should run on a clock: nightly cleanup, hourly syncs, periodic health checks. Ndigo discovers scheduled tasks automatically and runs them with configurable cron, fixed-rate, or fixed-delay specs.

**Use for:** recurring tasks that run on a schedule — cleanup, syncs, reports, health checks.

**Not for:** one-off background work; use jobs ([Background Jobs](jobs-and-outbox.md)) for that. For time-based tasks that must run on exactly one node, combine with distributed locks ([Distributed Locks](distributed-locks.md)).

Ndigo uses the `@scheduled` decorator for declaration; tasks are discovered from registered entries with no manual wiring. Scheduling is Node-only.

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/17-ndigo-telemetry-lab](https://github.com/ndigo/ndigo/tree/main/apps/17-ndigo-telemetry-lab)

## What you'll learn

- Declare tasks with `@scheduled`.
- Use cron, fixed-rate, and fixed-delay specs.
- Understand single-flight and error isolation.
- Inspect per-run spans and metrics.
- Respect the Node-only guardrails.

## 1. Quickstart

Add a `@scheduled` method to **any registered entry**, and the node platform
does the rest:

```ts
import { scheduled } from '@ndigo/scheduler';
import { configuration, entry } from '@ndigo/context';

@configuration
class HousekeepingConfiguration {
    @entry
    maintenance() {
        return new Maintenance();
    }
}

class Maintenance {
    @scheduled('*/30 * * * * *') // croner: 5/6/7 fields auto-detected
    purge() {
        /* … */
    }

    @scheduled({ cron: '0 3 * * *', timeZone: 'Europe/Paris' })
    nightlyReport() {
        /* … */
    }

    @scheduled({ fixedRate: '10s' }) // ms or '10s' | '5m' | '2h' | '1d'
    tick() {
        /* … */
    }

    @scheduled({ fixedDelay: '5m', maxRunTime: '2m' })
    pollingJob() {
        /* … */
    }
}
```

`NodeAutoConfiguration` provisions a `taskScheduler` entry and a
`scheduleRegistry` entry that:

- scans every entry's `Symbol.metadata` for `schedule:scheduled:` entries at
  refresh,
- binds each run to its owner instance,
- wraps each run in an OpenTelemetry span,
- **auto-starts** (ManagedLifecycle), and
- stops/drains on context close.

Each scheduled method registers with the scheduler under the name
`<entryName>.<methodName>` — the name `scheduler.taskNames()` lists,
`getStats(name)` addresses, and the `scheduler.task.<name>` span uses.
`scheduledTaskName(entryName, methodName)` (exported by `@ndigo/scheduler`)
produces it.

**Disabling auto-start.** The registry auto-starts in every Node context that
registers `NodeAutoConfiguration` (including a stdio MCP server or a test
context). Set `scheduler.autoStart: false` in the environment (config file,
builder properties, or `properties`) to keep that context from starting
schedules; the registry then exists but `isRunning` stays `false` until you
call `scan(context, scheduler)` or `start()` yourself. A `ScheduleRegistry`
constructed with `{ autoStart: false }` is disabled regardless of the property.

```json
{ "scheduler": { "autoStart": false } }
```

The `ndigo-api` demo ships a working heartbeat (`Heartbeat` in
[apps/05-ndigo-api/src/heartbeat.ts](https://github.com/ndigo/ndigo/blob/main/apps/05-ndigo-api/src/heartbeat.ts)).

## 2. Specs

| Spec                     | Meaning                                             | Extra                                                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cron: '*/30 * * * * *'` | croner expression — 5, 6, or 7 fields auto-detected | `timeZone` (IANA identifier)                                                                                                                                                                               |
| `{ fixedRate: '10s' }`   | every interval **from run start**                   | —                                                                                                                                                                                                          |
| `{ fixedDelay: '5m' }`   | every interval **from run completion**              | —                                                                                                                                                                                                          |
| both/formats             | `maxRunTime`                                        | caps a run; on expiry the single-flight slot is released with a warning (the task itself keeps running — Node has no cancellation)                                                                         |
| both/formats             | `lock`                                              | distributed lock key: one node executes each fire; a literal name or `(context) => string` resolved at registration; see `lockWait`/`lockWaitStep`/`lockTTL` and [Distributed Locks](distributed-locks.md) |

Bare string shorthand: `@scheduled('*/30 * * * * *')` ≡
`@scheduled({ cron: '*/30 * * * * *' })`.

Time-zone note: cron expressions evaluate in the **system time zone** when
no `timeZone` is given — pass an explicit zone for deterministic schedules.

**The tick instant.** A scheduled method receives the tick instant as its
first argument (a `Date`): the `now` passed to `TaskScheduler.tick(now)`, or the
due time the wall-clock timer fired for.

```ts
class Maintenance {
    @scheduled({ fixedRate: '5m' })
    archive(at: Date) {
        // `at` is the tick instant, so tests drive it with scheduler.tick(fixedDate)
    }
}
```

## 3. Semantics

- **Single-flight**: a task whose previous run is still in-flight (its await
  chain unresolved) is skipped that tick; the next fire slides forward. The
  skip increments `skips` and reports `reason: 'in-flight'` to `onSkip`.
- **Lock contention**: a `@scheduled({ lock })` fire whose lock stays held past
  `lockWait` is skipped; it increments `skips` and reports `reason: 'lock-held'`
  (with `lockKey`) to `onSkip`, or logs the default warning when no `onSkip` is
  configured.
- **Error isolation**: one failing task never stops the scheduler or other
  tasks. Failures are recorded in the task stats and on the run's span.
- **No overlap by default** — the Nest/AdonisJS default, not the reference framework's
  thread-pool overlap.
- **No catch-up**: schedules are declared in code, single-process, and
  restart with the process.
- **Drain on close**: `close`/context teardown stops new runs and awaits
  in-flight ones.

## 4. Observability

Every run produces an INTERNAL span `scheduler.task.<name>` with
`task.name`, `task.outcome` (`success` | `error`), and `task.duration_ms`;
failed runs carry `recordException` + ERROR status. Stats (`runs`,
`failures`, `skips`, `lastError`, `inFlight`) are available per task through the
scheduler.

```ts
const scheduler = context.getValue<TaskScheduler>('taskScheduler');
scheduler.getStats('maintenance.purge'); // → { runs, failures, skips, inFlight, … }
```

Pass `onSkip` when constructing the `taskScheduler` entry to observe skipped
fires (lock contention or single-flight) and record them:

```ts
new TaskScheduler({
    onSkip: (event) => {
        // { name, reason: 'lock-held' | 'in-flight', lockKey?, at }
        metrics.increment('scheduler.skipped', { task: event.name, reason: event.reason });
    },
});
```

## 5. Guardrails

| Where      | Behavior                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| Decoration | non-method → `TypeError`; invalid cron/duration/time zone → throws                                           |
| Platform   | no `process` (browser) → `FrameworkError`                                                                    |
| Refresh    | `@scheduled` class registered as a prototype (no instance) → `FrameworkError`                                |
| Lint       | `no-scheduled-in-browser` flags `@ndigo/scheduler` imports in files also importing browser-platform packages |

## 6. HTTP example

Scheduling integrates with the dispatcher like any entry — controllers park
tasks too:

```ts
import { requestMapping, getMapping } from '@ndigo/dispatcher';
import { scheduled } from '@ndigo/scheduler';

@requestMapping('/reports')
class ReportController {
    @getMapping('/daily')
    daily() {
        return { generatedAt: new Date() };
    }

    @scheduled({ cron: '0 6 * * *', timeZone: 'UTC' })
    warmCache() {
        // prime the daily report cache before users wake up
    }
}
```

## See also

- [ndigo-api demo](../../apps/05-ndigo-api/README.md) — the heartbeat task
- [`@ndigo/scheduler`](../../packages/ndigo-scheduler/README.md) — package surface
