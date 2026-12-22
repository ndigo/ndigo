# Core Concepts & Mental Model

Ndigo is one application model with two runtimes: a browser app and a Node
server share the same dependency container, the same route/dispatch vocabulary,
and the same view contracts. The difference is the platform preset that supplies
the runtime — a socket and HTTP server on Node, hash routing and DOM targets in
the browser.

This guide is the shortest path through the model. It names the pieces, shows
how a request and a render flow through them, and points at the guide that
teaches each surface. For the full philosophy and design rationale, see the
[Concepts Map](/concepts/). Read it before
[Building a Node API](building-a-node-api.md) (Node) or
[Building a Browser App](building-a-browser-app.md) (browser) if the package
names are still unfamiliar.

**Use for:** getting the mental model before building — the five nouns, the request path, and which package owns what.

**Not for:** API lookup; use the reference. For a first app, start with [Building a Node API](building-a-node-api.md) or [Building a Browser App](building-a-browser-app.md).

**Audience:** New Ndigo developers · **Prerequisites:** Workspace bootstrapped (`pnpm install`) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) (browser companion: [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views))

## What you'll learn

- The five nouns every Ndigo application uses: context, entry, route, handler, view.
- How a request becomes a handler result and a rendered representation.
- Which package family owns which concern.
- When to use signals, context events, SSE/WebSockets, jobs, or flags.

## 1. One application, one context

An application is assembled around an **application context** — a dependency
container with a lifecycle. You register configuration classes and entries; the
context creates the entries, injects their collaborators, and closes them in
order when the app stops.

```ts
import { createNodeApplication } from '@ndigo/platform-node';

const app = await createNodeApplication([AppConfiguration], { port: 3000 });
// app.context is the live container; app.server is the bound HTTP server
```

The browser preset returns the same shape:

```ts
import { createWebApplication } from '@ndigo/platform-web';

const app = await createWebApplication([AppConfiguration]);
// app.context, plus the router and DOM view target
```

Everything else in this guide is reachable from that context. An **entry** is a
named value the context owns. A **configuration class** contributes entries; an
`@entry` method is the factory that creates one. [Injection & Lifecycle](dependency-injection-and-lifecycle.md) covers the
registration and lifecycle rules in depth.

## 2. The request path

Node requests and browser navigations both produce a **route**, and both are
handled by a **dispatcher**:

```text
transport (HTTP request / hash change)
        │
        ▼
Route  ── path, method, query, params, attributes
        │
        ▼
Router / handler mapping ── picks the handler method
        │
        ▼
RouteHandlerMethod ── binds @parameters, validates, invokes
        │
        ▼
ModelAndView / value ── view name + model
        │
        ▼
View resolver ── renders the representation
```

- **Route** — the request-shaped value (`path`, `method`, query/params, headers,
  cookies, body, attributes).
- **Handler mapping** — the table that maps a route to a handler method. Ndigo
  uses metadata decorators (`@getMapping`, `@postMapping`, `@requestMapping`)
  plus optional conditions (query, matrix, method, access).
- **Handler method** — the controller method plus its parameter metadata.
- **Argument resolvers** — turn `@parameters` declarations into method
  arguments, then validation and conversion run.
- **View** — the representation. A handler returns a `ModelAndView`, a view
  name, or a value the adapter knows how to render.

Guides [Routing & Route Conditions](routing-and-route-conditions.md) (routing), [Argument Binding](argument-binding.md) (binding), [Request Validation](request-validation.md) (validation), and [Errors & Problem Details](errors-and-problem-details.md) (errors) cover each
stage. [Views & Content Negotiation](views-and-content-negotiation.md) covers the view side.

## 3. The view path

A view is a contract, not a template engine. The same handler can return:

- a named view resolved by a configured view resolver (EJS on Node, a Web
  Component in the browser);
- a serializing view (`JSONView`, `CSVView`, `TextView`, `OctetStreamView`);
- a `ProducerView` that streams a body;
- an `IslandView` that renders server HTML and hydrates on the client.

**Content negotiation** chooses the representation from the route (path
extension and `Accept` header) before the view resolver runs. The view target is
the platform half: an HTTP response on Node, a DOM element in the browser.

### Centralized and decentralized rendering

Who picks the destination? Both answers are supported, and the distinction is
orthogonal to resolution — resolvers choose _what_ renders, targeters choose
_where_.

|                              | Decentralized                          | Centralized                                 |
| :--------------------------- | :------------------------------------- | :------------------------------------------ |
| **Controller knows**         | view type / surface                    | a logical name                              |
| **Placement lives in**       | the handler (or the view)              | configuration                               |
| **Change a layout**          | edit handlers                          | edit one configuration entry                |
| **First-read clarity**       | high — everything is local             | lower — follow the name                     |
| **Consistency across teams** | depends on discipline                  | enforced by the chain                       |
| **One-off layouts**          | natural                                | awkward — a chain entry for one route       |
| **Tests**                    | trivial — inject a capture target      | need the configured chain or the fallback   |
| **Node/browser parity**      | view classes differ per platform       | same name, resolver picks the platform view |
| **Failure mode**             | compile-time (missing constructor arg) | runtime (declines to fallback)              |

A render pass resolves its destination in this order, short-circuiting at the
first hit:

1. the result's own target (`new ModelAndView(view, model, { viewTarget })`);
2. a `VIEW_TARGET_ATTRIBUTE` on the route (middleware/interceptor);
3. the `viewTargeters` chain — ordered, first non-`null` wins;
4. the platform fallback (the registered `VIEW_TARGET`; the per-request
   response on Node).

- **Centralize** when the destination is part of the app's _structure_ —
  regions, layouts, shells, dashboards.
- **Decentralize** when the destination is intrinsic to the _result_ — a
  stream, a per-render iframe, a captured test buffer — or when a view owns a
  sub-layout it composes itself.
- **Mix** as needed: centralized region selection at the top, decentralized
  composition inside a region.

Decentralized paths are cheap by construction: a realized view skips the
resolver chain and an explicit target skips the targeter chain. Browser apps
install no targeters by default (the preset's root target is the destination);
Node installs one behavior-preserving response targeter.

[Views & Content Negotiation](views-and-content-negotiation.md) covers view contracts, targets, negotiation, EJS, Web Components, and
themes; [View Targeting](view-targeting.md) covers the targeting strategy in depth.

## 4. The platform split

The same application code runs on two platforms; the preset decides what
"transport" and "render target" mean:

| Concern       | Node (`@ndigo/platform-node`)                  | Browser (`@ndigo/platform-web`)                 |
| ------------- | ---------------------------------------------- | ----------------------------------------------- |
| Bootstrap     | `createNodeApplication`                        | `createWebApplication`                          |
| Transport     | HTTP/1.1, HTTP/2, WebSocket server             | hash/history routing, `fetch`                   |
| View target   | HTTP response (default `ResponseViewTargeter`) | DOM element (`#app` fallback, opt-in targeters) |
| Static assets | filesystem handler / static views              | Vite dev server and bundles                     |
| Test harness  | `bootNodeApp` + `MockHTTP`                     | `bootWebApp` + `MockWebClient`                  |

Platform packages are adapters, not forks: `@ndigo/platform-node` and
`@ndigo/platform-web` wire the shared contracts to a runtime. Guides [Building a Node API](building-a-node-api.md) and [Building a Browser App](building-a-browser-app.md)
walk each preset end to end.

## 5. The package families

The 52 packages group into families. You do not need all of them; the ones you
install are the ones your app imports. The enforced dependency ranks live in
[`src/oxlint/_layers.ts`](../../src/oxlint/_layers.ts) (see also the
[package map](../architecture/package-map.md)).

| Layer         | Packages                                                                                                                                                | What it gives you                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Foundation    | `@ndigo/core`, `@ndigo/util`, `@ndigo/factory`, `@ndigo/context`, `@ndigo/boot`                                                                         | primitives, DI, configuration, lifecycle, presets |
| Web           | `@ndigo/router`, `@ndigo/dispatcher`, `@ndigo/view`, `@ndigo/view-ejs`, `@ndigo/view-webcomponent`, `@ndigo/view-toon`, `@ndigo/http`, `@ndigo/openapi` | routes, binding, views, client, API docs          |
| Platforms     | `@ndigo/platform-node`, `@ndigo/platform-web`                                                                                                           | runtime adapters                                  |
| Data          | `@ndigo/orm`, `@ndigo/orm-drizzle`, `@ndigo/cache`, `@ndigo/redis`                                                                                      | persistence, caching, shared stores               |
| Security      | `@ndigo/auth-core`, `@ndigo/auth-server`, `@ndigo/auth-client`, `@ndigo/rate-limit`                                                                     | credentials, sessions, JWT, OIDC, limits          |
| Async         | `@ndigo/scheduler`, `@ndigo/jobs`, `@ndigo/locks`, `@ndigo/cluster`, `@ndigo/socket`                                                                    | scheduled/background work, coordination, realtime |
| Cross-cutting | `@ndigo/log`, `@ndigo/telemetry*`, `@ndigo/management`, `@ndigo/advice`, `@ndigo/resilience`, `@ndigo/flags`, `@ndigo/content`                          | observability, advice, flags, i18n                |
| Browser       | `@ndigo/signals`, `@ndigo/host`                                                                                                                         | reactive state, micro-frontend shell              |

The package READMEs are the per-package reference; the guides are the
task-shaped paths through them.

Decorators are classified on two independent axes: by **role** for naming
([Style Guide §3.17](../../STYLE_GUIDE.md#317-decorator-categories--naming)),
and by **mechanism** for runtime behaviour — annotation, advice, or member
transformer ([Annotation, Advice & Transformer](../architecture/annotation-and-transformer-model.md)).

## 6. Choosing a communication primitive

One of the most common design questions is "where does this update live?". The
framework deliberately separates four mechanisms:

| Need                                                      | Use                                                  | Guide                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Local, synchronous derived state in one component/service | signals (`signal`, `computed`, `effect`)             | [Signals & Islands](signals-and-islands.md)                              |
| Cross-context notification inside one application         | application events (`context.emit` / `EventGateway`) | [Injection & Lifecycle](dependency-injection-and-lifecycle.md)           |
| Server → client live push                                 | SSE (`ServerSentEventView`) or WebSockets            | [WebSockets](websockets.md), [Signals & Islands](signals-and-islands.md) |
| Work that must survive a restart or run later             | jobs + outbox                                        | [Background Jobs](jobs-and-outbox.md)                                    |
| Work that runs on a clock                                 | `@scheduled`                                         | [Scheduling](scheduling.md)                                              |
| Boot-time or request-time feature decision                | `@whenFeature` / feature flags                       | [Feature Flags](feature-flags.md)                                        |

Signals are **not** an event bus, and context events are **not** a durable
queue. Picking the right one up front avoids most of the "why did this update
twice?" bugs.

## 7. Lifecycle at a glance

```text
create builder
    │
    ▼
register configuration classes
    │
    ▼
refresh() ── create entries, inject aware values, run init hooks, start lifecycles
    │
    ▼
serve / render
    │
    ▼
close() ── stop lifecycles (reverse phase order), destroy entries, close children
```

`refresh` is idempotent while active; `close` is idempotent after
destruction. Child contexts close depth-first before the parent. [Injection & Lifecycle](dependency-injection-and-lifecycle.md)
covers the hooks and ordering in detail; the reference doc is
Application Context Lifecycle.

## 8. Where to go next

- **Build a Node API:** [Building a Node API](building-a-node-api.md), then [Environment & Configuration](environment-configuration.md) → [Routing & Route Conditions](routing-and-route-conditions.md) → [Argument Binding](argument-binding.md) → [Request Validation](request-validation.md) → [Errors & Problem Details](errors-and-problem-details.md) → [Views & Content Negotiation](views-and-content-negotiation.md).
- **Build a browser app:** [Building a Browser App](building-a-browser-app.md), then [Signals & Islands](signals-and-islands.md) → [UI Components & Integration](component-integration.md) → [Micro Frontends](micro-frontends.md).
- **Learn the container:** [Injection & Lifecycle](dependency-injection-and-lifecycle.md).
- **See the full map:** [Architecture Overview](../../ARCHITECTURE.md).

## See also

- [Building a Node API](building-a-node-api.md) — the Node tutorial
- [Building a Browser App](building-a-browser-app.md) — the browser tutorial
- [Injection & Lifecycle](dependency-injection-and-lifecycle.md) — the container in depth
- [Annotation, Advice & Transformer](../architecture/annotation-and-transformer-model.md) — what decorators declare, what runs around a call, and what replaces a member
- [Architecture Overview](../../ARCHITECTURE.md) — layers, core building blocks, and the request lifecycle
