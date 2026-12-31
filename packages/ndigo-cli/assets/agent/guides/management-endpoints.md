# Management Endpoints

When an app is running in production, operators need to answer: is it healthy? what are the metrics? what version is deployed? can I change a log level without restarting? Ndigo serves health, metrics, info, logger, and environment endpoints behind one access-guard model, so the security posture from [Authentication & Sessions](authentication-and-sessions.md) applies to all of them.

**Use for:** exposing health, metrics, and operational endpoints for monitoring.

**Not for:** business APIs; management endpoints are for operators, not users. Guard them on untrusted networks.

Everything lives behind `ManagementAutoConfiguration`; the endpoints are open by default.

**Audience:** Node application developers and operators · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Enable and expose the management surface.
- Read health groups (including wildcard includes) and component checks.
- Scrape the metrics snapshot.
- Serve version and build metadata from `/info`.
- Inspect and change logger levels live.
- Read env/configprops without leaking values.

## 1. Enabling the endpoints

`@ndigo/management`'s `ManagementAutoConfiguration` ships with the framework
default posture: **only `/health` and `/metrics` are served**. The other
endpoints are opt-in, so nothing new is reachable without operator action:

| Endpoint id   | Serves                                                     | Default |
| :------------ | :--------------------------------------------------------- | :------ |
| `health`      | aggregate + components + groups                            | on      |
| `metrics`     | the merged metric plane: Prometheus text + JSON projection | on      |
| `info`        | runtime, framework, and optional build/git metadata        | off     |
| `loggers`     | level index, per-logger reads + changes                    | off     |
| `env`         | property sources with origins                              | off     |
| `configprops` | declared `@configurationProperties` keys                   | off     |

Configure exposure in `config/application.json`:

```json
{
    "management": {
        "endpoints": {
            "exposure": { "include": ["loggers", "env", "configprops"] }
        }
    }
}
```

`"include": ["*"]` serves every endpoint; `exclude` withholds (wins over
`include`); unknown ids are ignored. Programmatic options win over the file:
`new ManagementAutoConfiguration({ exposure: { include: ['*'] } })` (apps
pass options by subclassing, like `SecureDocsConfiguration`).

A disabled endpoint answers `404`; it is never half-armed. When an
`accessGuard` is configured it covers every management path, exposed or not.

> **Security note.** `/loggers` can redirect a process's log volume and
> `/env`/`/configprops` reveal configuration structure. On an untrusted
> network, pass an _unconditional_ guard (token-presence / token-adapter —
> a metadata-driven guard cannot protect these handlers, which carry no
> `@authenticated`/`@authorized` metadata) and/or firewall the paths at the
> network boundary. `/metrics` reveals application
> telemetry — the same posture applies once a Prometheus exporter is
> configured.

### Guarding the surface

The shipped `BearerTokenGuard` is the unconditional guard for management
handlers: it accepts `Authorization: Bearer <token>`, compares SHA-256 digests
with `timingSafeEqual` (accepting an array of tokens during rotation), and
fails closed with `401` on missing/malformed/wrong credentials or an empty
token configuration (the constructor throws when no non-empty token is given).
Scope it with `accessGuard`, and leave endpoints outside the guard with
`accessGuardExclude` — entries are endpoint ids (`'health'`) or root paths
(`'/health'`), and an unknown id throws at refresh:

```ts
import { BearerTokenGuard, ManagementAutoConfiguration } from '@ndigo/management';

new ManagementAutoConfiguration({
    exposure: { include: ['info', 'loggers', 'env', 'configprops'] },
    accessGuard: new BearerTokenGuard({ token: process.env.NDIGO_MANAGEMENT_TOKEN ?? '' }),
    accessGuardExclude: ['health'], // /health stays open for orchestrator probes
});
```

The guard covers every management path by default (including `/health` and
non-exposed paths). `accessGuardExclude` skips the listed prefixes, so the
example above guards the four opted-in endpoints while `/health` answers
unauthenticated.

**App-owned mappings.** When an application registers its own handler mapping
instead of relying on the auto-configuration's `handlerMappings()` entry,
attach the same scoped guard through the exported helpers — the guard is
created by you, and only the management paths are intercepted:

```ts
import {
    BearerTokenGuard,
    attachManagementGuard,
    endpointPath,
    resolveExposure,
    resolveManagementGuardPaths,
    scopeGuardToPaths,
} from '@ndigo/management';
import type { RouteHandlerInterceptor } from '@ndigo/dispatcher';

const guard = new BearerTokenGuard({ token: process.env.NDIGO_MANAGEMENT_TOKEN ?? '' });

// 1. Attach to an existing mapping (e.g. the platform's shared handlerMapping):
attachManagementGuard(mapping, guard, { exclude: ['health'] });

// 2. Or derive the guarded paths yourself and wrap the guard:
const guardedPaths = [...resolveExposure(['info', 'loggers', 'env', 'configprops'])]
    .map(endpointPath)
    .filter((path): path is string => path !== undefined);
mapping.interceptors.push(scopeGuardToPaths(guard, guardedPaths));

// Every management endpoint except the excluded ones:
resolveManagementGuardPaths({ exclude: ['health', '/metrics'] }); // ['/info', '/loggers', '/env', '/configprops']
```

The exposure/guard vocabulary is exported from `@ndigo/management` for this:
`MANAGEMENT_ENDPOINT_IDS`, `ManagementEndpointId`, `endpointPath`,
`resolveExposure`, `isEndpointExposed`, `DEFAULT_EXPOSURE`,
`readManagementSettings`, `managementSchema`, `resolveManagementGuardPaths`,
`scopeGuardToPaths`, and `attachManagementGuard`. `resolveExposureState`
returns every endpoint's effective `{ id, path, exposed }` row (programmatic
override winning over the config section), and `ManagementAutoConfiguration`
publishes that snapshot on the context under `MANAGEMENT_EXPOSURE`
(`managementExposure`).

> **Glob root caveat.** `MappedRouteHandlerInterceptor` matches include
> patterns with `URLGlobPathMatcher`: `/info/**` matches `/info/jobs` but
> **not** `/info` itself, so a glob-based include list must name both
> `/info` and `/info/**`. The management helpers above
> (`resolveManagementGuardPaths`/`scopeGuardToPaths`) match a root path and
> every descendant — use them for the management surface instead of raw
> glob patterns.

### Inspecting exposure: `ndigo inspect` and `ndigo routes --json`

Management controllers register their routes once and enforce exposure **per
request** (a disabled endpoint answers `404`), so the route list contains every
management route regardless of exposure. To make the real state explicit:

- When `ManagementAutoConfiguration` is registered, the manifest carries an
  additive optional `management` slice:
  `{ "endpoints": [{ "id": "health", "path": "/health", "exposed": true }, …] }`,
  sorted by id. Every known endpoint appears, with `exposed: false` for
  endpoints that answer `404`.
- `ndigo inspect` prints the manifest (including `management`);
  `ndigo routes --json` (and `--toon`) emits `{ "routes": …, "management": … }`
  when the manifest publishes the slice, so the always-listed management routes
  are read alongside their effective exposure. Apps without management omit the
  key.
- The snapshot is computed lazily against the environment and the
  auto-configuration's programmatic exposure override (defaults are
  `health` + `metrics`), matching what the controllers enforce.

## 2. `/metrics` — the merged metric plane

`/metrics` is the **pull view over every registered metric source**: the
OpenTelemetry meter snapshot and the management feature aggregator, one
plane, two wire forms. Registering
[`ManagementAutoConfiguration`](../../packages/ndigo-management/README.md)
serves it and installs the feature-aggregator fallback; configuring
`metricExporter: 'prometheus'` ([Telemetry](telemetry.md) §3) registers the
meter reader on top — neither needs the other to boot.

- **Prometheus text by default.** `GET /metrics` returns the exposition
  document (`Content-Type: text/plain; version=0.0.4`) — the contract a
  Prometheus scraper consumes. Histograms render as the `<name>_count`
  counter + `<name>_sum` gauge pair (the format has no histogram type), and
  every name carries the unit suffix derived from the meter unit
  (`http.server.request.duration` + `s` →
  `http.server.request.duration_seconds_count`). Set
  `management.endpoints.metrics.unitSuffixes: false` (or
  `prometheusUnitSuffixes: false` on the auto-configuration) when existing
  dashboards key on the unsuffixed names.
- **JSON projection on explicit accept.** `Accept: application/json` (or
  any `application/*+json` type) returns the same snapshots as
  `{ metrics: { <name>: { type, unit, description?, points } } }`.
- **Feature counters are always merged.** The auto-configuration's feature
  aggregator renders counters/gauges/durations from `counted` /
  `FeatureMetricAggregator` as `{feature}.{name}` snapshots (durations as
  the histogram count/sum pair) underneath every registered source. A pull
  reader no longer hides them. With neither a source nor the
  auto-configuration present, the endpoint answers
  `{ "error": "No metric source wired" }`.
- **Nothing recorded yet.** With the auto-configuration present but no metric
  values, the text exposition has an **empty body** (`200`,
  `text/plain; version=0.0.4` — a valid but unreadable scrape) and the JSON
  projection is `{ "metrics": {} }`. The first counter or registered source
  fills it.
- **A repeated name merges across sources.** The newest registration
  outranks earlier ones, and the fallback sits underneath all of them. One
  declaration survives: every distinct attribute series keeps its point, an
  exact duplicate series keeps the higher-precedence value, and
  `type` / `unit` / `description` come from the higher-precedence source.
  `sum` and `gauge` merge as scalars; histogram + histogram merges
  point-by-point; a scalar/histogram conflict keeps the higher-precedence
  kind and drops the incompatible points.

The view is per-request: every scrape re-collects from each registered
source (newest first) plus the fallback and merges them, so the endpoint
always shows live aggregated state and needs no periodic flush. The pre-
`{ features }` aggregator document is gone.

Example (a scoped scrape):

```bash
curl -s localhost:8080/metrics
# TYPE http.server.request.duration_seconds_count counter
# HELP http.server.request.duration_seconds_count A histogram of the server-request durations.
http.server.request.duration_seconds_count{http.request.method="GET",http.response.status_code=200} 42
# TYPE http.server.request.duration_seconds_sum gauge
http.server.request.duration_seconds_sum{http.request.method="GET",http.response.status_code=200} 1.53
# TYPE checkout.orders counter
checkout.orders{} 7
```

## 3. `/health` — groups and components

`/health` keeps its aggregate document: `{ status, components, timestamp }`
(`503` when the aggregate is `DOWN`, `200` otherwise). adds:

- **Groups** — `management.health.groups.<name>.include` lists the component
  names to aggregate. Entries are wildcard patterns (`*` matches any sequence)
  evaluated against the registered indicators at request time, so `'*'`
  aggregates every registered indicator and `'db*'` a prefix; exact names keep
  working. Matches keep registration order and drop duplicates. A group is
  served at `/health/<group>` with the same shape and status rules as the root
  document; a group that matches nothing answers `404`. Example:

```json
   "management": { "health": { "groups": { "core": { "include": ["telemetry", "db*"] } } } }
```

- **Components** — `/health/<name>` serves one registered component as a
  one-component aggregate (`{ status, components, timestamp }`); unknown
  names answer `404`. A configured group shadows a same-named component.

### Custom health indicators

Register an indicator on the `healthRegistry` entry. It exists only after
`ManagementAutoConfiguration` refreshes, so register from a `beforeStart`
hook (or any post-refresh code) and guard the optional entry with
`context.hasValue`:

```ts
import { HEALTH_REGISTRY } from '@ndigo/management';

const app = await createNodeApplication([NodeAutoConfiguration, ManagementAutoConfiguration], {
    beforeStart: (context) => {
        if (!context.hasValue(HEALTH_REGISTRY)) return; // management not wired
        context.getValue(HEALTH_REGISTRY).register({
            name: 'database',
            check: async () => {
                const reachable = await probeDatabase(); // your own probe
                return reachable ? { status: 'UP' } : { status: 'DOWN', detail: 'database unreachable' };
            },
        });
    },
});
```

`check()` may return `{ status: 'UP' | 'DOWN', detail? }` or throw (a throw
counts as `DOWN`). Keep details coarse and stable: `/health` is often less
protected than the rest of the app, and the aggregate status rules apply
(`DOWN` → `503`).

## 4. `/info` — deployment metadata

`GET /info` → the merged metadata document. The endpoint is opt-in
(`include: ['info']` or `'*'`); a disabled endpoint answers `404` like every
other management route. Built-in contributors always report:

```json
{
    "framework": { "name": "@ndigo/management", "version": "0.0.1" },
    "runtime": { "node": "v26.0.0", "platform": "linux", "arch": "x64" }
}
```

The optional `build-info.json` (resolved against `process.cwd()`) adds the
deployment's own facts:

```json
{
    "app": { "name": "ndigo-api", "version": "1.2.3" },
    "git": { "commit": "abc123", "branch": "main", "tag": "v1.2.3", "dirty": false },
    "builtAt": "2026-12-08T00:00:00.000Z"
}
```

- Only those keys are projected from the file; any other key is **stripped**,
  so a build file cannot accidentally publish its environment. A missing,
  malformed, or empty file omits the groups.
- Point the built-in contributor at another path with
  `new ManagementAutoConfiguration({ buildInfoPath: 'dist/build-info.json' })`,
  or disable it with `buildInfoPath: false`.
- Apps can extend the document by registering an `InfoContributor` on the
  `INFO_REGISTRY` token. Contributors run concurrently, merge at the root in
  registration order (later wins on a key collision), and a throwing
  contributor is omitted — one broken metadata source cannot take the
  endpoint down. **Registration timing:** the `INFO_REGISTRY` entry exists
  only after `ManagementAutoConfiguration` refreshes, so register contributors
  from a `beforeStart` hook (or any post-refresh code), guarding the optional
  entry with `context.hasValue(INFO_REGISTRY)` — the same lifecycle as
  `HEALTH_REGISTRY`:

```ts
const beforeStart = (context: ApplicationContext) => {
    if (!context.hasValue(INFO_REGISTRY)) return;
    context.getValue(INFO_REGISTRY).register({
        name: 'service',
        contribute: () => ({ service: { region: process.env.SERVICE_REGION } }),
    });
};
```

**Build metadata in CI.** The standard convention is a `build-info.json`
written at build/deploy time and read through `buildInfoPath` (default
`build-info.json` against `process.cwd()`). CI can generate it from its env:

```sh
node -e "const fs=require('fs');fs.writeFileSync('dist/build-info.json',JSON.stringify({
  app:{name:process.env.npm_package_name,version:process.env.npm_package_version},
  git:{commit:process.env.GITHUB_SHA,branch:process.env.GITHUB_REF_NAME,dirty:false},
  builtAt:new Date().toISOString()
}))"
```

Then boot with `new ManagementAutoConfiguration({ buildInfoPath: 'dist/build-info.json' })`.
If build facts are injected only at runtime as environment variables, use a
documented `NDIGO_BUILD_COMMIT` / `NDIGO_BUILD_BRANCH` / `NDIGO_BUILD_TAG` /
`NDIGO_BUILD_DIRTY` / `NDIGO_BUILD_TIME` (plus `NDIGO_BUILD_APP_NAME` /
`NDIGO_BUILD_APP_VERSION`) convention through a custom `InfoContributor` that
reads only that allowlist and omits absent/blank values — never spread
`process.env` into `/info`:

```ts
const buildInfo: InfoContributor = {
    name: 'build-env',
    contribute: () => {
        const commit = process.env.NDIGO_BUILD_COMMIT?.trim() || undefined;
        const branch = process.env.NDIGO_BUILD_BRANCH?.trim() || undefined;
        const tag = process.env.NDIGO_BUILD_TAG?.trim() || undefined;
        const builtAt = process.env.NDIGO_BUILD_TIME?.trim() || undefined;
        if (!commit && !branch && !tag && !builtAt) return undefined;
        return {
            ...(commit || branch || tag ? { git: { commit, branch, tag } } : {}),
            ...(builtAt ? { builtAt } : {}),
        };
    },
};
```

The payload contains **no environment values, configuration values, paths, or
credentials** — contributors publish metadata explicitly, the same value-free
posture `/configprops` codifies.

## 5. `/loggers` — level inspection and live changes

Payloads follow the actuator endpoint:

- `GET /loggers` → `{ levels, loggers }` where `levels` is the sorted
  vocabulary (`debug`, `error`, `fatal`, `info`, `off`, `trace`, `warn` — the
  `LOGGER_LEVEL_NAMES` order) and each known logger is
  `{ configuredLevel?, effectiveLevel }`. A name is known once a logger
  handle was requested (`LoggerFactory.getLogger`/`getLogger`, including
  module loggers) or a programmatic `LoggerFactory.setLevel` set an override.
- `GET /loggers/<name>` → the same document for one logger; `404` for names
  the framework has never used.
- `POST /loggers/<name>` with `{"configuredLevel": "warn"}` sets a per-name
  threshold; `{}` clears it back to the global settings floor. An unknown
  name answers `404` exactly like GET and never creates an override. Unknown
  level names are rejected by the body schema (`422` — the dispatcher's
  validation status, not the reference framework's `400`, which the engine
  reserves for unreadable JSON).

Levels are **runtime, process-local state**: they apply to every handle for
the name (including ones handed out before the change), survive global
threshold changes until cleared, and are lost on restart — no persistence.

### Testing `/loggers`

A test that POSTs to `/loggers/<name>` must first make the name known
(`LoggerFactory.getLogger(name)` / `getLogger(name)`), and should capture
logs while restoring the factory afterwards with `snapshot()`/`restore()` —
which also restores per-name levels changed through the endpoint:

```ts
import { clearCapturedLogEntries, getCapturedLogEntries, LoggerFactory } from '@ndigo/log';

const saved = LoggerFactory.snapshot();
try {
    LoggerFactory.setType('memory');
    LoggerFactory.getLogger('app.worker'); // name known to GET/POST /loggers
    // ...call POST /loggers/app.worker {"configuredLevel":"debug"} and assert the response...
    // ...exercise the logger, then assert captured entries:
    getCapturedLogEntries(); // [{ name, severity, message, attributes, ... }]
    clearCapturedLogEntries();
} finally {
    LoggerFactory.restore(saved); // type + threshold + per-name overrides
}
```

## 6. `/env` — property sources

`GET /env` → `{ activeProfiles, propertySources }`, sources in precedence
order with their flattened dotted keys:

```json
{
    "propertySources": [
        {
            "name": "application",
            "properties": { "server.port": { "value": "<redacted>", "origin": "application" } }
        }
    ]
}
```

- **Values are redacted by default** (`"<redacted>"`). Set
  `management.endpoints.env.showValues: true` to emit the **raw stored
  source text** (JSON for compound values). The endpoint never resolves
  placeholders and never decrypts secrets, so a `{cipher:...}` marker is
  emitted literally as the marker. The guarantee is **"values redacted by
  default; decrypted plaintext never served"** — not that ciphertext markers
  are hidden.
- **Property names are always visible** — even when every value is
  `"<redacted>"`. `systemEnvironment` lists every variable name, including
  sensitive names such as `NDIGO_SECRET_KEY` or your config-server token
  variable, and file sources list their flattened keys. Treat `/env` itself
  as sensitive: guard it (`accessGuard`), keep it off public interfaces, or
  omit the endpoint; there is no built-in key-name allow/deny filter.
- `?toMatch=<term>` filters to sources whose name contains the term plus
  properties whose key starts with it — it narrows the response only and is
  not redaction.

## 7. `/configprops` — declared configuration, never values

`GET /configprops` → `{ entries: [{ name, properties: [{ key, type? }] }] }`
for the `@configurationProperties` classes the app hands over:

```ts
new ManagementAutoConfiguration({
    configurationClasses: [ServerConfig, SecretsConfig],
});
```

The endpoint emits declared keys and conversion types only — **values are
never read**, the same value-free contract `@ndigo/inspect` codifies, so a
secret cannot leak by construction. Entry names come from the shared key
prefix (`ROOT` for prefix-less classes).

## 8. Reference

- Schema section: `management` in
  [`@ndigo/boot`'s `application.schema.json`](../../packages/ndigo-boot/schema/application.schema.json)
  (only `redactHealthErrors` and `buildInfoPath` are not read from config files); the
  `telemetry.metricExporter` spec documents the `'prometheus'` literal.
- Related: [Telemetry](telemetry.md) (telemetry — the metrics backing and the exporter
  knobs), [OpenAPI & API Docs](openapi-and-api-docs.md) (OpenAPI — the same management guard pattern in
  `OpenAPIDocsAutoConfiguration`), [Environment & Configuration](environment-configuration.md) (the config-file convention the
  `management.*` keys follow).

## See also

- [Telemetry](telemetry.md) — the metrics behind `/metrics`
- [Authentication & Sessions](authentication-and-sessions.md) — protecting the surface
- [Deployment & Production](deployment-and-production-readiness.md) — probes and exposure
- [`@ndigo/management`](../../packages/ndigo-management/README.md) — the endpoint contracts
