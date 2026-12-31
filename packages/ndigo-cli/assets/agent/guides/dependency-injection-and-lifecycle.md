# Injection & Lifecycle

The application context is Ndigo's dependency container. It owns every entry,
decides how long each one lives, injects the collaborators an entry asks for, and
closes resources in a defined order when the app stops. This guide covers the
registration surface, the scope strategies, and the lifecycle hooks.

**Use for:** wiring services, configuration, and request-scoped collaborators; controlling startup and shutdown order.

**Not for:** global mutable state or a service locator pattern; inject the dependency instead.

**Audience:** Node and browser application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) (Node) or [Building a Browser App](building-a-browser-app.md) (browser) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Register entries with `@configuration` classes, `@entry` methods, and tokens.
- Choose between singleton, prototype, hash, refresh, and custom scopes.
- Use the aware callbacks to receive the context and value name.
- Implement `init`, `destroy`/`close`, and smart-lifecycle phases.
- Use parent/child contexts and application events without leaking state.

## 1. The container and the entry

An **application context** is a named, hierarchical container. An **entry** is any
value the context owns under a name or a `ContextToken`. The boot presets create
the root context for you; the container API is the same everywhere.

```ts
import { GenericApplicationContext, ContextToken } from '@ndigo/context';

const context = new GenericApplicationContext('app');
const CLOCK = new ContextToken<Clock>('clock');

context.setValue(CLOCK, new SystemClock());
context.hasValue(CLOCK); // true
const clock = context.getValue(CLOCK);
```

Tokens are preferable to string names: they carry the value's type and avoid
collisions between packages. `getValue` on a name that is not registered throws;
`hasValue` is the guard. Values registered with `setValue` are instance values —
they are not re-created by a scope.

## 2. Registering entries

Most entries are declared in a configuration class. `@configuration` marks the
class as a source; `@entry` marks a method whose return value becomes an entry.
The method name is the entry name unless a token or explicit name is supplied.

```ts
import { configuration, entry } from '@ndigo/context';

@configuration
class AppConfiguration {
    @entry
    clock(): Clock {
        return new SystemClock();
    }

    @entry
    reportService(): ReportService {
        return new ReportService(this.clock());
    }
}
```

Entries are zero-argument factories: they run once when the context is prepared,
and their return value is registered under the method name (or the supplied
token/name). Compose inside the factory method, or return a class to register a
constructor and let the scope strategy create instances lazily. The boot presets
accept an array of configuration classes:

```ts
import { createNodeApplication } from '@ndigo/platform-node';

const app = await createNodeApplication([AppConfiguration], { port: 3000 });
```

A class can also act as its own factory — the **constructor-factory dual
pattern**: register the class and let the container construct it, or register a
factory that returns it. The container does not care which shape produced the
value; both are entries.

**Resolving another entry from a factory method.** The `@configuration`
instance is constructed directly and is **not** an entry — it receives no
`applicationContext`, and `@entry` methods run during configuration parsing
with no arguments. A factory therefore cannot call `context.getValue(...)`.
Return an `ApplicationContextAware` entry instead and resolve from
`this.applicationContext.getValue(TOKEN)` inside a method **after** injection
(never in a constructor or field initializer; see §4). When a factory needs to
pass an aware helper to another entry (for example a lazy publisher handed to
an `OutboxRelay`), create the helper as a field on the configuration instance,
register it with its own `@entry` so the container injects it, and pass the
same instance to the other factory — resolution is lazy, so entry order does
not matter. A complete outbox-relay wiring example is in
[Background Jobs & Outbox](jobs-and-outbox.md), §4.

### Replacing an entry

Registration is **last write wins**: a second `@entry` or `setValue` under the
same name or token overwrites the first. The container does **not** destroy the
replaced value — at close it destroys the entries still registered, so the
overwritten instance is simply dropped.

When the replaced entry owns resources (a pool, server, worker, file handle),
dispose it yourself after the swap:

```ts
import { JOB_DRIVER } from '@ndigo/jobs';
import type { Destroyable } from '@ndigo/factory';

const previous = context.hasValue(JOB_DRIVER) ? context.getValue<Destroyable>(JOB_DRIVER) : undefined;
context.setValue(JOB_DRIVER, new LibSQLJobStore({ url: 'file:./jobs.db' }));
await previous?.destroy?.(); // or close(), whichever the resource implements
```

Prefer registering your entry so the default is never created over swapping a
live one. This differs from `refresh`, which _does_ destroy the old instance of
a refresh-scoped entry before recreating it (§7).

## 3. Scopes

Scopes decide **how long an entry lives**. Declare one with a class decorator from
`@ndigo/factory`:

| Scope                 | Lifespan                                                  | Use                            |
| --------------------- | --------------------------------------------------------- | ------------------------------ |
| `singleton` (default) | One instance per factory                                  | Services, configuration, pools |
| `prototype`           | A new instance on every `getValue`                        | Short-lived collaborators      |
| `hash` / route        | One instance per active scope key, torn down at route end | Per-route request state        |
| `refresh`             | Cached until `config:refresh`, then re-created            | Configuration-derived clients  |
| custom                | Whatever the registered `Scope` implements                | App-specific lifetimes         |

```ts
import { singletonScope, prototypeScope, refreshScope, hashScope } from '@ndigo/factory';

@singletonScope
class ConnectionPool {
    /* one per application */
}

@prototypeScope
class RequestContext {
    /* a fresh instance per resolution */
}

@hashScope
class RouteState {
    /* one per active route key */
}

@refreshScope
class FeatureClient {
    /* rebuilt after the environment refreshes */
}
```

`@refreshScope` is the bridge to [Environment & Configuration](environment-configuration.md): when the environment emits
`config:refresh`, the cached instance is destroyed and the next `getValue`
re-creates it. A custom scope is registered on the factory with
`registerScope(name, scope)`; the scope owns its own cache and
`destroyValue(name)` behavior.

Scope pitfalls:

- A scope decorator belongs on the class, not on the `@entry` method.
- `prototype` entries are not cached, so nothing calls their `destroy`/`close`
  automatically; the caller owns them.
- `hash` scope requires an active key (`HashScope.setCurrentKey`); resolving
  outside a route scope fails loudly.
- `refresh` destroys the old instance; do not hold a reference to it across a
  refresh.

## 4. Aware callbacks

An **aware** entry receives a framework object after construction. The context
runs the aware processors before the entry's `init` hook. The common one is the
application context itself:

```ts
import { AsApplicationContextAware } from '@ndigo/context';
import { Null } from '@ndigo/core';

class ReportService extends AsApplicationContextAware(Null) {
    describe(): string {
        return this.applicationContext?.name ?? 'unbound';
    }
}
```

`NameAware` (from `@ndigo/factory`) receives the value name. The mixins
(`AsApplicationContextAware`, `AsNameAware`, `AsAware`) add the marker symbol and
the setter; implementing the interface directly works too if you set the marker.
Awareness is an integration point, not a service locator: prefer constructor
arguments for ordinary collaborators and use aware callbacks only when the
framework object is genuinely ambient.

## 5. Init, destroy, and managed lifecycle

Three contracts cover the common lifecycle shapes:

| Contract           | Method           | When it runs                                      |
| ------------------ | ---------------- | ------------------------------------------------- |
| `Initializable`    | `init`           | Once, after construction and aware processing     |
| `Destroyable`      | `destroy`        | When the entry is destroyed or the context closes |
| `ManagedLifecycle` | `start` / `stop` | On context refresh/close, by phase                |

`init()` and `start()` are the two halves of the lifecycle: `init()` is
one-shot setup that runs when the container creates the instance, while
`start()`/`stop()` is the reversible run phase — a managed component stops and
starts across context refreshes, and only destruction is terminal. A value
whose release is asynchronous implements `AsyncDestroyable`.

```ts
import type { Destroyable, Initializable, ManagedLifecycle } from '@ndigo/factory';

class Pool implements Initializable, Destroyable {
    #destroyed = false;

    init(): void {
        // open connections
    }

    destroy(): void {
        if (this.#destroyed) return;
        this.#destroyed = true;
        // release connections
    }
}

class Heartbeat implements ManagedLifecycle {
    readonly isAutoStartup = true;
    readonly phase = 100;
    isRunning = false;

    start(): void {
        this.isRunning = true;
    }

    stop(): void {
        this.isRunning = false;
    }
}
```

`ManagedLifecycle` entries start in **ascending** phase order on refresh and stop in
**descending** phase order on close. Use a lower phase for infrastructure that
others depend on and a higher phase for consumers. `isAutoStartup: false` opts
out of automatic start; the context still calls `stop` if the entry is running.

Teardown mirrors construction: destruction processors run in **reverse
registration order**, and managed values are released in **reverse creation
order** (per scope bucket for scoped values) — dependents release before the
dependencies they resolved. Teardown is idempotent: `destroy` may run more
than once, so guard the body. Async teardown is not awaited by the synchronous
`context.close` — the drain continues in the background; when shutdown must
wait for it, `await` the resource's `destroy()` before closing the context (or
list it in `gracefulShutdown`'s resources, [Building a Node API](building-a-node-api.md)).
A rejected `destroy()` promise is reported like the other teardown failures.

### Standard disposal (`using`)

`using` / `await using` are the _lexical_ ownership model: the language
releases the binding at scope exit. The container never recognizes
`Symbol.dispose` — registration and a `using` binding are different ownership
claims, and the same instance should never be both.

- Caller-owned, block-scoped resources use `using` directly (Node 26+; add
  `"esnext.disposable"` to your tsconfig `lib`).
- The framework marks its caller-owned types so they compose with `using`:
  `ctx[Symbol.dispose]()` on a context, `await app[Symbol.asyncDispose]()` on
  a running application or server, and the same on `@reactive` instances. All
  are idempotent.
- A standard resource that should live (and release) with the context is
  wrapped explicitly: `context.setValue('db', toDestroyable(client))` — or
  `toAsyncDestroyable(client)` listed in `gracefulShutdown`'s resources, where
  the release is actually awaited.
- **Never `using` an instance the container also owns** — an entry, a
  scope-cached value. The teardown is idempotent, but the early release is
  still a bug.

### Annotation form

The same hook positions are available as method annotations. They are
metadata-only declarations: they write a marker and run nothing on their own;
the container's processor invokes the declared method at the matching position.
Standalone `new` instances stay inert.

| Annotation    | Runs                                                           |
| ------------- | -------------------------------------------------------------- |
| `@preInit`    | After property population and aware injection, before `init()` |
| `@postInit`   | After `init()`, before the instance is served                  |
| `@preDestroy` | Before the release verb, on every release path                 |

Method shape: no arguments, return value ignored, synchronous. A `@preInit` /
`@postInit` failure propagates like an `init()` failure (a half-initialized
instance is never served); a `@preDestroy` failure follows the container's
teardown isolation. `@postConstruct` is deliberately absent — the post-DI
moment is named `@preInit`.

```ts
import { preDestroy, preInit, postInit } from '@ndigo/factory';

class Pool {
    @preInit()
    prepare(): void {
        // runs after injection, before init()
    }

    init(): void {
        // open connections
    }

    @postInit()
    afterInit(): void {
        // runs after init()
    }

    @preDestroy()
    beforeRelease(): void {
        // runs before destroy()
    }

    destroy(): void {
        // release connections
    }
}
```

## 6. Parent/child contexts and events

A child context inherits **entry lookups** and shared dependencies from its
parent but keeps its own values, entries, and lifecycle. It also has its **own
environment**: it does not see the parent's property values. Micro-frontend
features use this shape:

```ts
import { GenericApplicationContext } from '@ndigo/context';

const shell = new GenericApplicationContext('shell');
const feature = shell.newChild('catalog');
feature.setValue('catalogTitle', 'Catalog');
shell.hasValue('catalogTitle'); // false — children do not leak upward
feature.getValue('catalogTitle'); // 'Catalog' — local value
```

`children` is plural: a shell normally hosts several features, and a preserved
feature stays alive across navigations. `close()` cascades depth-first through
all of them.

Events are addressed explicitly:

- `context.emit(type, payload)` — local listeners only.
- `context.root.emit(type, payload)` — the shared application-wide channel; the
  root is an ordinary context, so listeners subscribe with `root.on(...)`.
- `context.parent?.emit(type, payload)` — a child notifying its direct owner.
- `for (const child of context.children) child.emit(...)` — an owner notifying
  its direct children.
- `ContextEventGateway` — an allowlisted relay with managed teardown.

Use application events for cross-context notification (a feature mounted, a
configuration refreshed), not for durable work — that is jobs ([Background Jobs](jobs-and-outbox.md)) — and
not for local derived state — that is signals ([Signals & Islands](signals-and-islands.md)).
[Micro Frontends](micro-frontends.md) covers the micro-frontend relay wiring, and
[Config Layering & Contexts](configuration-layering-and-context-composition.md) covers the
composition and event model end to end.

Closing a context closes its children depth-first, then stops its lifecycle
coordinator, destroys its entries, and detaches from the parent. `close` is a
safe no-op after the first call.

## 7. Pitfalls

- **Registering an instance with `setValue` bypasses scopes.** It is an
  instance value for the lifetime of the context; use `@entry` for scoped
  entries.
- **Circular constructor dependencies fail at refresh.** Break the cycle with a
  setter/aware callback, a provider method, or a separate collaborator.
- **An entry captured before `refresh` is not initialized.** Resolve entries after
  the context is active; boot presets return the refreshed context.
- **Async cleanup is not automatic.** `AsyncDestroyable` teardown is not
  awaited by `context.close`; `await destroy()` explicitly before closing the
  context, or list the resource in `gracefulShutdown`'s resources.
- **Do not use the context as a global.** Pass it only to infrastructure that
  genuinely needs the container; application services should take their
  collaborators as constructor arguments.

## See also

- [Building a Node API](building-a-node-api.md) — the boot preset that creates the root context
- [Building a Browser App](building-a-browser-app.md) — the browser twin
- [Lifecycle & Resource Ownership](../architecture/lifecycle-and-ownership.md) — the async/resource doctrine
- [`@ndigo/factory`](../../packages/ndigo-factory/README.md) — scopes, aware mixins, lifecycle contracts
- [`@ndigo/context`](../../packages/ndigo-context/README.md) — the container and environment
