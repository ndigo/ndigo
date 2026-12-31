# @ndigo/scheduler

> Node-only scheduling for Ndigo: declarative `@scheduled` tasks behind a declarative decorator shape.

Node-only scheduling for Ndigo: a `@scheduled` method decorator, a
schedule registry, and a task-execution engine. The declarative decorator shape
with Nest/AdonisJS runtime semantics.

## Installation

```bash
pnpm add @ndigo/scheduler
```

## Getting Started

```typescript
import { scheduled } from '@ndigo/scheduler';

class Maintenance {
    @scheduled('*/30 * * * * *') // croner: 5/6/7-field syntax, auto-detected
    purge() {
        // …
    }

    @scheduled({ cron: '0 3 * * *', timeZone: 'Europe/Paris' })
    nightlyReport() {
        // …
    }

    @scheduled({ fixedRate: '10s' }) // ms numbers or '10s' | '5m' | '2h' | '1d'
    tick() {
        // …
    }

    @scheduled({ fixedRate: '5s', maxRunTime: '2m' }) // stuck-task race (releases the overlap lock + warns)
    heartbeat() {
        // …
    }
}
```

Schedules are declared on **any registered class** in a Node application.
Provisioning comes from the node platform's auto-configuration (the
`taskScheduler` entry) — no extra wiring.

## Usage

### Semantics

- **Single-flight**: a task whose previous run is still in-flight is skipped
  for that tick — the Nest/AdonisJS default.
- **Error isolation**: one failing task never stops the scheduler or other
  tasks; runs are logged and metered.
- **No catch-up**: schedules are declared in code, not persisted (single
  process; no distribution).
- **Node-only**: the decorator throws in environments without `process`.

### Guardrails

Invalid spec → throws at decoration time (bad cron, malformed durations,
unknown time zones via an `Intl` probe). Non-method application → throws.
Unresolvable owner instances fail refresh. The `no-scheduled-in-browser`
lint rule flags browser-platform files importing this package.

### Distributed locks and skipped runs

`@scheduled({ lock })` acquires a `lockDriver` lock before each fire and releases it in a `finally`, so only one node runs a task at a time. `lock` accepts a literal name or a resolver called once at registration with the application context — e.g. to read the lock name from configuration:

```ts
class MaintenanceSchedule {
    @scheduled({
        fixedRate: '5m',
        lock: (context) => String(context.environment.getProperty('maintenance.lock') ?? 'maintenance'),
    })
    archive() {
        // …
    }
}
```

The resolver's result is validated like a literal (`[A-Za-z0-9._:-]`); a resolver that throws or returns an invalid name fails registration loudly.

The default lock is released after the run (`finally`) — it excludes overlaps, not a sibling slot's duplicate fire a few milliseconds later. Add `oncePerFire: true` (with `lock`) to retain a per-fire claim keyed `<lock>:fire:<fireInstantMs>` until `lockTTL`, so the same wall-clock fire runs on at most one node. Prefer cron over `fixedRate`/`fixedDelay` for clustered single-execution: cron's fire instants are absolute and shared across synchronized nodes, while interval anchors are process-local. `SCHEDULE_REGISTRY` is the typed `ContextToken` for the schedule registry entry (pairs with `TASK_SCHEDULER`).

A contended fire (the lock is held past `lockWait`, immediate by default) is skipped, and so is a fire whose previous run is still in flight. Every skip increments `scheduler.getStats(name).skips` and is reported to the `onSkip` option:

```ts
const scheduler = new TaskScheduler({
    onSkip: (event) => {
        // event: { name, reason: 'lock-held' | 'in-flight', lockKey?, at }
        if (event.reason === 'lock-held') recordSkippedRun(event.name, event.lockKey);
    },
});
```

Without `onSkip`, a contended lock still logs the default warning; supplying `onSkip` replaces that log.

### Deterministic tests

`TaskScheduler.tick(now)` advances the scheduler and awaits every run it
starts, so a test never waits on the wall clock. Inject a fixed clock through
the `TASK_SCHEDULER` entry; the platform's default scheduler is replaced for
that context:

```ts
import '@tsmetadata/polyfill';
import { configuration, entry } from '@ndigo/context';
import { createNodeContext } from '@ndigo/platform-node';
import { TASK_SCHEDULER, TaskScheduler, scheduled } from '@ndigo/scheduler';

const FIXED = new Date('2026-12-01T08:00:00.000Z');

class Heartbeat {
    runs = 0;

    @scheduled({ fixedRate: '30s' })
    tick(): void {
        this.runs += 1;
    }
}

@configuration
export class TestSchedulerConfiguration {
    @entry()
    heartbeat(): Heartbeat {
        return new Heartbeat();
    }

    @entry(TASK_SCHEDULER)
    scheduler(): TaskScheduler {
        return new TaskScheduler({ clock: () => FIXED });
    }
}

const context = await createNodeContext([TestSchedulerConfiguration, AppConfiguration]);
const scheduler = context.getValue(TASK_SCHEDULER);
const heartbeat = context.getValue<Heartbeat>('heartbeat');

// The first 30s window is due at FIXED + 30s.
expect(await scheduler.tick(new Date(FIXED.getTime() + 30_000))).toBe(1);
expect(heartbeat.runs).toBe(1);

// The same instant is not due again.
expect(await scheduler.tick(new Date(FIXED.getTime() + 30_000))).toBe(0);
context.close();
```

Notes:

- **Task names** are `<entryName>.<methodName>` — the string `scheduler.taskNames()`
  lists, `getStats(name)` addresses, and the `scheduler.task.<name>` span uses.
  `scheduledTaskName('housekeeping', 'purge')` builds it.
- **The tick instant** is passed to the scheduled method as its first argument
  (`@scheduled({ fixedRate: '30s' }) tick(at: Date)`) — the `now` passed to
  `tick(now)`, or the due time the timer fired for.
- **Auto-start** is on in every Node context that registers `NodeAutoConfiguration`
  (a stdio MCP server or a test context included). Set `scheduler.autoStart:
  false` in the environment (or construct `new ScheduleRegistry({ autoStart:
  false })`) to keep that context from starting the scheduler; drive it manually
  with `registry.scan(context, scheduler)` or `registry.start()`.
- A `@scheduled` method runs on its **registered owner instance** (`this` is
  the entry), so it can resolve services, repositories, or `DATA_SOURCE` from
  `this.applicationContext` when the owner extends
  `AsApplicationContextAware`.
- A fixed clock makes the internal `setTimeout` delay the interval, so a fast
  test does not race the loop; close the context to clear it.
- `tick` is single-flight and has no catch-up: an in-flight run is skipped and
  its next window slides forward. Assert the task's effect, not just the run
  count, when the task is idempotent.

### Overriding the platform scheduler

`createNodeContext` / `createNodeApplication` register `NodeAutoConfiguration`
**before** the application sources. Its `taskScheduler` entry is a normal
entry, and entry registration is **last-write-wins**, so a later
`@entry(TASK_SCHEDULER)` in an application configuration replaces the platform
default. Duplicate entries are not an error. `ScheduleRegistry` resolves the
final entry on refresh and registers the `@scheduled` tasks on it.

```ts
const FIXED = new Date('2026-12-01T08:00:00.000Z');
const fixedScheduler = new TaskScheduler({ clock: () => FIXED });

@configuration
export class TestSchedulerConfiguration {
    @entry(TASK_SCHEDULER)
    scheduler(): TaskScheduler {
        return fixedScheduler;
    }
}

const context = await createNodeContext([TestSchedulerConfiguration, AppConfiguration]);
console.log(context.getValue(TASK_SCHEDULER) === fixedScheduler); // true
```

With `platform: false` there is no default scheduler entry; the application
must provide one or `ScheduleRegistry` fails before serving.

## API

Complete generated reference (all exports): [`api/`](api/README.md) (run `pnpm doc:api`).

- `@scheduled(spec)` — marks a method as a scheduled task
- `resolveScheduledSpec(spec)` — normalize + validate a spec
- `getScheduledSpec(cls, method)`, `scheduledSpec` / `SCHEDULED_METADATA_KEY`
  (`schedule:scheduled`) — metadata access (used by the registry)
- `TimeZones` — curated common IANA identifiers
- `isValidTimeZone(zone)` — `Intl`-backed validation
- `parseDuration(value)` — `'10s'`-style → milliseconds

## Development

```bash
pnpm --filter @ndigo/scheduler build:lib
pnpm --filter @ndigo/scheduler test
```

## See Also

- [@ndigo/platform-node](../ndigo-platform-node/README.md) — auto-provisions the scheduler in a Node app via its `taskScheduler` entry

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
