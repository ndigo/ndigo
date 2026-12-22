# Building a Node API

This guide walks through the primary Ndigo server-side workflow end-to-end:
DI-scaffolded bootstrap, dependency configuration, controllers, request
binding, validation, the error contract, and graceful shutdown.

The finished shape of every pattern here lives in [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) — use it as
the canonical reference.

**Use for:** your first Ndigo server app — bootstrap, DI, controllers, binding, validation, errors, and shutdown.

**Not for:** browser apps ([Building a Browser App](building-a-browser-app.md)) or deep dives into individual subsystems ([Injection & Lifecycle](dependency-injection-and-lifecycle.md)).

**Audience:** Node application developers · **Prerequisites:** Workspace bootstrapped (`pnpm install`) and the Node platform packages built (`pnpm --filter @ndigo/platform-node build:lib`) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) (minimal companion: [apps/02-ndigo-hello-node](https://github.com/ndigo/ndigo/tree/main/apps/02-ndigo-hello-node))

## What you'll learn

- Bootstrap with `createNodeApplication` and control the manual `ApplicationBuilder` path.
- Bind configuration classes and register `@entry` entries.
- Map controllers and bind request arguments across every source.
- Return the [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) error contract and shut the server down cleanly.

## 1. Bootstrap: `createNodeApplication`

An application is assembled around a DI container. The Node preset
(`@ndigo/platform-node`) wires the standard assembly — platform
auto-configuration, a `NodeEnvironment`, config files, the managed server,
and graceful shutdown — and returns the refreshed context plus a runtime
handle:

```ts
import 'node:process';
import { createNodeApplication } from '@ndigo/platform-node';

const app = await createNodeApplication([AppConfiguration], { port: 3000 });
// app.context — the refreshed DI container (every entry stays reachable)
// app.server  — the started HTTPServer
// app.port    — the bound port
// app.close() — programmatic teardown
```

The preset composes, it does not replace:

- registers `NodeAutoConfiguration` plus your sources (`platform: false`
  leaves the platform out);
- builds the environment from `NodeEnvironment` (`process.env` arrives in
  the `systemEnvironment` source) and applies `profiles` / `properties`;
- loads `config/application*.json` through the platform reader by default
  (`configFiles: false` disables file loading; a
  `StandardConfigFileLoader` instance overrides it);
- runs `configureBuilder(builder)` before refresh — the seam for secrets,
  the remote config source, interception processors, and defaults;
- runs `beforeStart(context)` after refresh and before the socket binds —
  the seam for migrations and pre-listen wiring;
- starts the managed `HTTP_SERVER` and installs the `SIGINT`/`SIGTERM`
  teardown (`shutdown: false` opts out; `resources` adds teardown
  resources — a standard `Symbol.asyncDispose` resource joins them through
  `toAsyncDestroyable(resource)` from `@ndigo/factory`, where the release is
  actually awaited).

When you need to own the sequence, the manual path stays fully supported:

```ts
import 'node:process';
import { ApplicationBuilder } from '@ndigo/boot';
import { NodeAutoConfiguration, HTTPServer, gracefulShutdown } from '@ndigo/platform-node';

const context = await new ApplicationBuilder([NodeAutoConfiguration, AppConfiguration]).run();
```

`ApplicationBuilder.run`:

1. prepares a `StandardEnvironment` (Node apps can pass their own — see
   `NodeEnvironment`), applying any `@propertySource` / profiles,
2. registers each source conditionally (`@whenNode` gates platform
   configs),
3. `refresh`es the context: entries are created, and the lifecycle
   processor initializes managed entries (see 5),
4. returns the ready `ApplicationContext`.

`NodeAutoConfiguration` provisions the server-side stack: the 6 argument
resolvers, the handler mapping, the dispatcher, the error-resolver chain
and the managed `httpServer` entry.

## 2. Configuration classes and entries

A `@configuration` class declares entries with `@entry` methods. Each entry
method is called eagerly during `register` and its return value becomes a
named context value — the factory names it after the method.

```ts
import '@tsmetadata/polyfill';
import { configuration, entry } from '@ndigo/context';

@configuration
export class AppConfiguration {
    @entry greetingController() {
        return new GreetingController();
    }
    @entry todoService() {
        return new TodoService();
    }
}
```

Entries that implement framework awareness contracts are injected automatically
when they are entries — e.g. `ApplicationContextAware` values receive the
context during registration (`ApplicationContextAwareProcessor`). Your own
entries typically don't need this; controllers are plain classes.

The configuration instance itself is not an entry: `this.applicationContext`
is not injected into the `@configuration` object, so an `@entry` method must
not read it. Entry-created instances that extend
`AsApplicationContextAware` do receive the context after construction; resolve
dependencies from those instances. For a worked persistence example, see
[the ORM adapter's Node wiring](../../packages/ndigo-orm-drizzle/README.md#wire-it-into-a-node-application).

## 3. Controllers and mapping

Controllers are plain classes whose methods carry mapping decorators.
`@getMapping` / `@postMapping` (from `@ndigo/dispatcher`) describe path and
method; `@parameters` describes how method arguments are bound. The full
routing surface — patterns, conditions, precedence, partitions — is
[Routing & Route Conditions](routing-and-route-conditions.md).

```ts
import '@tsmetadata/polyfill';
import { getMapping, postMapping, parameters, queryValue, bodyValue, pathValue } from '@ndigo/dispatcher';

@requestMapping('/api')
export class GreetingController {
    @getMapping('/hello')
    @parameters({ name: queryValue('name') })
    hello(name?: string) {
        return { message: `Hello, ${name ?? 'World'}!` };
    }

    @postMapping('/echo')
    @parameters({ payload: bodyValue() })
    echo(payload: unknown) {
        return { echo: payload };
    }

    @getMapping('/greet/:name')
    @parameters({ name: pathValue('name') })
    greet(name: string) {
        return { greeting: `Greetings, ${name}!` };
    }
}
```

Notes:

- Plain object returns are serialized as JSON — no view name is applied to
  non-`ModelAndView` returns.
- The handler mapping discovers controllers at refresh time and
  auto-initializes, so routes are live as soon as `run` returns (no manual
  `init` calls).

## 4. Request binding: extractors

`@parameters` maps argument names to _extractors_ — declarative sources for
the argument's value. The Node platform resolves them through
`AbstractPlatformArgumentResolver` subclasses.

| Extractor                   | Source                      | Whole-source                            |
| --------------------------- | --------------------------- | --------------------------------------- |
| `queryValue(name)`          | query string (`route.data`) | `queryValue`                            |
| `pathVariable(name)`        | path parameter              | —                                       |
| `matrixValue(name)`         | segment matrix params       | —                                       |
| `headerValue(name)`         | request header              | —                                       |
| `cookieValue(name)`         | cookie                      | —                                       |
| `requestSessionValue(name)` | server session bag          | —                                       |
| `requestSignalValue()`      | request cancellation signal | —                                       |
| `bodyValue(name)`           | request body field          | `bodyValue` binds the whole parsed body |
| `dataBinderValue('body')`   | whole body → DTO object     | binds flat fields into a nested object  |
| `requestPart(name)`         | multipart JSON/text part    | —                                       |

Omitting the name binds the entire source object (`queryValue` =
whole query, `bodyValue` = whole body — the `*Value(name)` whole-source
rule, amendment). Whole-source **data
binding** (`dataBinderValue`) and multipart JSON parts (`requestPart`) are
covered in guide [Argument Binding](argument-binding.md). Follow
guide [Request Validation](request-validation.md) for coercion and
validation on top of extractors.

### Request cancellation

Every HTTP route carries a request-scoped `AbortSignal`: it aborts when the
client disconnects before the response completes, or when the shutdown
deadline forces in-flight requests closed. Bind it with
`requestSignalValue()` and derive cancellation for downstream work — client
calls, ORM queries, AI calls — instead of letting them run against a dead
socket:

```ts
import { parameters, requestSignalValue } from '@ndigo/dispatcher';

class ReportsController {
    @getMapping('/reports/export')
    @parameters({ signal: requestSignalValue() })
    async export(signal: AbortSignal): Promise<ModelAndView> {
        const rows = await this.repository.stream(signal);
        return new ModelAndView(rows);
    }
}
```

Interceptors and platform code read the same signal from the route
(`getRequestSignal(route)`); `NodeRequest.signal` is the Node-platform
convenience. A graceful shutdown still gives in-flight requests
`shutdownTimeoutMs` to finish — the abort marks the point where the server can
no longer complete them.

## 5. Managed entries and the server

Entries can participate in the context lifecycle by implementing
`ManagedLifecycle` (from `@ndigo/factory`): on `refresh` the lifecycle
processor starts entries that are `isAutoStartup`; on `close` it stops them.
`HTTPServer` is such an entry — `NodeAutoConfiguration` provisions it as the
`httpServer` entry.

Because `refresh` must never bind sockets, the server is
`isAutoStartup = false`: the app starts it explicitly and awaits readiness.
`createNodeApplication` (1) does this for you and returns the started server;
on the manual path:

```ts
const server = context.getValue<HTTPServer>('httpServer');
await server.start(); // bound + listening
gracefulShutdown(context, { resources: [server] });
```

`gracefulShutdown` wires `SIGINT`/`SIGTERM` to a teardown that closes the
`resources` (the server) in order, then `context.close`, then exits `0`. A
second signal, a throwing close, or a teardown past `timeoutMs` (default 10s)
force-exits non-zero. Programmatic `context.close` also stops the server via
the lifecycle processor.

## 6. The error contract (RFC 9457)

The extension surface — `@errorMapping`, custom resolvers, and the error
lineage — is [Errors & Problem Details](errors-and-problem-details.md). This section shows
the shape every handler can rely on.

Every 4xx/5xx response is an `application/problem+json` document:

```json
{
    "type": "urn:ndigo:not-found",
    "title": "Not Found",
    "status": 404,
    "instance": "/nope"
}
```

The framework maps errors deterministically:

| Condition                                                | Status                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| Malformed URL / body, missing or unconvertible parameter | 400                                                                |
| Missing/invalid credentials (handler or guard)           | 401 + `WWW-Authenticate`                                           |
| Insufficient role                                        | 403                                                                |
| No route / no view                                       | 404                                                                |
| Path exists, method not allowed                          | 405 + `Allow`                                                      |
| Zod validation failure                                   | 422 + `errors[]` (see [Request Validation](request-validation.md)) |
| Anything unhandled                                       | 500 (internals never leaked)                                       |

Handlers can return a `ResponseEntity<ProblemDetails>` for full control, or
rely on the default chain. The `urn:ndigo:*` problem-type scheme is a
placeholder — replace with real HTTPS URIs before first public release.

## 6b. WebSockets

Real-time endpoints use `@socketMapping` and async-iterable producer-consumers.
The session registry, rooms, heartbeat, client, STOMP, and cross-node fan-out
are [WebSockets](websockets.md) and [STOMP & Cross-Node Fan-Out](stomp.md). A minimal handler:

```ts
import { requestMapping, socketMapping, type SocketSession } from '@ndigo/dispatcher';

@requestMapping('/chat')
class ChatController {
    @socketMapping('/room')
    async *room(session: SocketSession) {
        for await (const message of session.messages) {
            yield { event: 'chat', data: String(message) };
        }
    }
}
```

## 6c. Parameter source compatibility (the `@parameters` matrix)

`@parameters` is **mapping-agnostic**: the same decorator + `*Value`
extractors work across `@routeMapping`, `@requestMapping`, and
`@socketMapping`. Each mapping kind exposes different sources, and using a
binder without a source for its mapping is a configuration error — the
framework throws at registration:

| Mapping kind                  | Available `*Value` sources                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `@routeMapping` (method-less) | any source (transport-agnostic: query, path, matrix, header, cookie, request-session, attribute, body, history-state, storage, `data-*`) |
| `@requestMapping` / verbs     | query, path, matrix, header, cookie, request-session, attribute, body, `data-body`, `data-cookie`, `request-part`, multipart-file        |
| `@socketMapping`              | query, path, header, cookie (no body; no browser state)                                                                                  |

So `bodyValue` on a socket mapping is rejected (no body on an upgrade), as is
`historyStateValue`/`sessionStorageValue`/`localStorageValue` on a verbed HTTP
mapping (browser-only sources) — the error says which sources the mapping
kind allows. Method-less `@routeMapping` accepts anything because it may
dispatch on either platform.

## 7. Putting it together

[apps/02-ndigo-hello-node/src/index.ts](https://github.com/ndigo/ndigo/blob/main/apps/02-ndigo-hello-node/src/index.ts) is the minimal complete app — the
snippet below is that file:

```ts
import 'node:process';
import { ApplicationBuilder } from '@ndigo/boot';
import { getEnv } from '@ndigo/context';
import { NodeAutoConfiguration, HTTP_SERVER, gracefulShutdown } from '@ndigo/platform-node';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { HelloConfiguration } from './hello-configuration';

// The managed server reads `process.env.PORT` (defaulting to 3000) when no
// explicit port is passed — without this seeding line it would bind 3000 while
// the log lines claim the app default.
process.env['PORT'] ??= '3010';
const PORT = Number(getEnv('PORT', '3010'));
const logger = getLogger('ndigo-hello-node');

async function main() {
    const context = await new ApplicationBuilder([NodeAutoConfiguration, HelloConfiguration]).run();
    const server = context.getValue(HTTP_SERVER);
    await server.start();
    gracefulShutdown(context, { resources: [server] });
    logger.info(`listening on http://127.0.0.1:${PORT}`);
}

main().catch((err) => {
    logger.error(`failed to start: ${getErrorMessage(err)}`);
    process.exit(1);
});
```

Run it with `pnpm --filter @ndigo/hello-node start` (or
`pnpm --filter @ndigo/hello-node exec tsx src/index.ts`) and set `PORT` to
override the default. Logging comes from the dependency-light `@ndigo/log`
leaf; `@ndigo/telemetry` re-exports the same surface when an app already
depends on it.

Module-level `getLogger(...)` is the right choice at the bootstrap/entry-point
boundary (as above). Inside managed components, prefer the context-injected
logger: implement `LoggerAware` (or `AsLoggerAware`) and let the context
inject it via `applicationContext.getLogger(name)`, or call
`applicationContext.getLogger('my-component')` directly. Both paths share the
same `LoggerFactory`, so appender/threshold settings apply uniformly, and both
stamp the active span's `traceId`/`spanId` — records from either API
correlate to the same trace tree. See [Telemetry](telemetry.md) for the full logging guidance.

## 8. Deployment topology

The production checklist — TLS/HTTP2–3 at the edge or `NDIGO_TLS_KEY`/`CERT`,
trusted proxies, health probes, graceful shutdown, clustering, and static
caching — is [Deployment & Production](deployment-and-production-readiness.md). Keep the
local dev server plaintext; terminate TLS at the edge unless you are running
the Node listener as the public origin.

## See also

- [Request Validation](request-validation.md): coercion,
  `validatedBody`, and entity-derived schemas.
- [Static Files](static-files.md): serving a directory over
  HTTP — ETag/Range, precompressed variants, SPA fallback (the reference demo
  is [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)'s `/static/`).
- [`@ndigo/platform-node`](../../packages/ndigo-platform-node/README.md) — the platform and runtime surface.
- [`@ndigo/dispatcher`](../../packages/ndigo-dispatcher/README.md) — dispatch and handler mapping.
- [`@ndigo/boot`](../../packages/ndigo-boot/README.md) — boot-time wiring.
- [`@ndigo/orm`](../../packages/ndigo-orm/README.md) — ORM and migrations.
