# @ndigo/inspect

> Programmatic manifest generator for Ndigo apps — a deterministic, versioned JSON description of a running application.

`@ndigo/inspect` answers "what does this application actually expose?" without a
language server or a second source of truth: routes, registered handler
mappings, and declared configuration keys are read straight from the live
context and dispatcher metadata, and background jobs from a structural
job-handler source. Configuration **values are never read or decrypted** — only
whether a key is present and which source won it — so the manifest is safe to
print and diff, and a wired secret decryptor is never consulted.

## Installation

```bash
pnpm add @ndigo/inspect
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { ApplicationBuilder } from '@ndigo/boot';
import { DISPATCHER, type AbstractDispatcher } from '@ndigo/dispatcher';
import { inspectApplication } from '@ndigo/inspect';
import { RouteRegistry } from '@ndigo/router';
import { AppConfiguration, ServerConfig } from './app-configuration';

const context = await new ApplicationBuilder([AppConfiguration]).run();

const routes = new RouteRegistry();
routes.scanSources([MyController], context);

const manifest = inspectApplication({
    context,
    routes,
    mappings: context.getValue<AbstractDispatcher>(DISPATCHER),
    configurationClasses: [ServerConfig],
});

console.log(JSON.stringify(manifest, null, 2));
context.close();
```

`context` is typed `ApplicationContext`, so the same `inspectApplication` call
works with the context injected by `AsApplicationContextAware`; type manifest
helper functions with `ApplicationContext` rather than
`ConfigurableApplicationContext`.

## Usage

### The manifest shape

```jsonc
{
    "version": 1,
    "generatedAt": "2026-01-01T00:00:00.000Z",
    "app": { "name": "my-app", "profiles": ["dev"] },
    "routes": [{ "name": "api.hello", "path": "/api/hello" }],
    "mappings": [
        {
            "pattern": "/api/items/{id}",
            "name": "itemById",
            "httpMethods": ["GET"],
            "queryParams": ["view=compact"],
            "matrixParams": ["color=red"],
            "handler": { "class": "ItemController", "method": "item" },
            "parameters": [{ "name": "id", "source": "path:variable" }],
            "cachePolicy": {
                "etag": true,
                "cacheControl": "private, max-age=0, must-revalidate",
                "vary": ["Cookie"],
            },
        },
    ],
    "config": [{ "key": "server.port", "type": "number", "origin": "boot", "hasValue": true }],
    "jobs": [{ "type": "email.send", "name": "outbox.flush", "maxAttempts": 3 }],
    "management": {
        "endpoints": [{ "id": "health", "path": "/health", "exposed": true }],
    },
}
```

Every collection is sorted and de-duplicated: two runs over the same
application produce identical output apart from `generatedAt`. Inject a fixed
timestamp with `now` for byte-identical results (useful in snapshots and CI
drift checks).

The manifest version stays `1` for additive optional slices (like `jobs`); a
removed or renamed field bumps it.

### Derivation defaults

Routes and mappings default to the context's own registrations — the
`routeRegistry` entry `@ndigo/boot` publishes (every served route, including
`@entry()` controllers) and the `DISPATCHER` entry the platform
auto-configuration provides. An explicit `routes`/`mappings` input always
wins; an explicitly `null` one is still a caller error. An inspect entry that
names only its configuration classes is therefore enough:

```ts
const manifest = inspectApplication({ context, configurationClasses: [ServerConfig] });
```

### Routes

Pass a `RouteRegistry`, an iterable of its `entries()` (`[key, RouteDefinition]`
pairs), an iterable of bare `RouteDefinition`s, or explicit `{ name, path }`
descriptors. The emitted `name` is input-shape independent for the same
controller: a `RouteRegistry` and an iterable of its `entries()` both
contribute the dotted registry key, and explicit descriptors contribute their
`name`. Only a bare iterable of `RouteDefinition`s (no key supplied) falls back
to `deriveKey(pattern)`. Conditioned route definitions also carry optional
`method`, `queryParams`, and `matrixParams` fields (present when the mapping
declares conditions) — unconditioned rows keep the `{ name, path }` shape.
Handlers declaring `@apiDocs({ cachePolicy })` add the optional `cachePolicy`
object (`etag`, `cacheControl`, `vary`) to the route row. Give same-path
variants explicit `@routeMapping({ name })` values so the
`RouteRegistry` keys (and therefore these rows) stay distinct.

### Mappings

Pass the dispatcher (its `handlerMappings` collection is inspected), an array
of mapping tables, or a single table. Each `AbstractHandlerMethodMapping`
exposes `getMappingEntries()` — the read-only enumeration seam this package
reads — with a `getHandlerMethods()` fallback for structural compatibility.
Rows are flattened per claimed pattern and de-duplicated first-registration
wins, mirroring dispatch precedence. Each row carries the handler `class` +
`method`, `httpMethods` when fixed (omitted for methodless `@requestMapping`
mappings such as a `/mcp` catch-all), the explicit mapping `name` when declared
(`@routeMapping({ name })`), the canonical `queryParams` / `matrixParams`
condition expressions when present, and the optional `cachePolicy` declared by
`@apiDocs({ cachePolicy })`. A methodless route still appears in
`ndigo routes`, named from its class and method paths (class `/mcp` + method
`/` → `mcp.index`). Handlers declaring `@toolMapping` also carry the
projected `tool` name, `toolReadOnly: true` for read-only tools, and `toolUi`
(the `ui://` resource URI linked from the tool's `ui` option). An explicit `null` source is rejected with
a `FrameworkError`; omit `mappings` (or pass `undefined`) to derive from the
context's dispatcher, or to inspect none when the context has no `DISPATCHER`
entry.

### Jobs

Pass the application's job-handler registry (`JOB_HANDLER_REGISTRY`), or any
structural equivalent with a `handlers` array of `{ type, name, maxAttempts?,
timeoutMs? }`. Rows are sorted by job type; the handler function is never
carried, so the manifest stays printable and diffable. Omit `jobs` to inspect
none. `@ndigo/inspect` takes no dependency on the jobs package — the source is
read structurally.

### Management exposure

When the context publishes the `managementExposure` entry (registered by
`@ndigo/management`'s `ManagementAutoConfiguration`), the manifest carries an
additive optional `management` slice with one `{ id, path, exposed }` row per
management endpoint, sorted by id. Disabled endpoints answer `404` per request
even though their routes stay registered and listed in `routes` — `exposed:
false` identifies them. The source is read structurally (`{ endpoints }`), so
this package takes no dependency on `@ndigo/management`; contexts without
management omit the slice. Apps without management are unchanged.

### Configuration

Declared keys come from `@ndigo/context`'s `declaredConfigurationProperties()`
(the metadata seam `@ndigo/boot` binds against, re-exported unchanged — REU-9),
which walks `@property`/`@nestedConfig` fields (or a schema-mode `schema` shape).
Presence is probed with `hasProperty` over the exact key plus every
relaxed-binding spelling (`relaxedKeyCandidates`), and the winning source origin
is read from `originOf` — no value is ever read or decrypted.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in [`src/index.ts`](src/index.ts).

- `inspectApplication(input)` — build an `InspectManifest` from a context
- `collectJobs(source)` — the job-handler enumeration
- `InspectManifest` + companions — the manifest type model (`InspectManagement` / `InspectManagementEndpoint` describe the optional management exposure slice)
- `InspectInput` / `RouteSource` / `MappingSource` / `InspectJobSource` — the accepted inputs

## Development

```bash
pnpm --filter @ndigo/inspect build:lib
pnpm --filter @ndigo/inspect test
```

## See Also

- [apps/05-ndigo-api](../../apps/05-ndigo-api/README.md) — `pnpm --filter @ndigo/api inspect` prints a manifest for the demo API
- [@ndigo/openapi](../ndigo-openapi/README.md) — the served API document built from the same dispatch metadata
- [@ndigo/dispatcher](../ndigo-dispatcher/README.md) — owns the handler-mapping read model

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
