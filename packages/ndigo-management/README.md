# @ndigo/management

> Actuator-style management endpoints for Ndigo Node applications: health, metrics, info, loggers, env, and configprops.

`@ndigo/management` complements `@ndigo/telemetry`: telemetry _produces_ metric
data — OpenTelemetry instruments and `@counted` methods — while management
_serves_ it as HTTP. `GET /health` reports the aggregate component status as a
status code an orchestrator probe can route on alone, and `GET /metrics` serves
the merged metric plane — meter snapshots plus feature counters — as
Prometheus text by default with a JSON projection on an explicit
`Accept: application/json`. `GET /info` adds deployment metadata behind the same
exposure model.

## Installation

```bash
pnpm add @ndigo/management
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
// node app bootstrap
import { ApplicationBuilder } from '@ndigo/boot';
import { ManagementAutoConfiguration } from '@ndigo/management';

// NodeAutoConfiguration is auto-registered by @ndigo/boot on Node.
const app = new ApplicationBuilder([ManagementAutoConfiguration]).run();
```

## Usage

- `GET /health` → `{ status, components, timestamp }` at `200` when the aggregate is `UP`/`UNKNOWN`, and at **`503 Service Unavailable` when any component is `DOWN`** (the status code tracks the aggregate, so orchestrator probes can route on it alone; the body shape is identical either way). Configured groups are served at `/health/<group>`; include entries are wildcard patterns (`*` matches any sequence) expanded against the registered indicators at request time — `'*'` selects all, `'db*'` a prefix — and a group matching nothing answers `404`
- `GET /info` → runtime and framework metadata, plus the optional `build-info.json` groups (`app`, `git`, `builtAt`) projected through a schema that strips unknown keys. **Opt-in** like `/loggers`: include `info` in the exposure model to serve it. Register an `InfoContributor` on the `INFO_REGISTRY` token (from `beforeStart`/post-refresh, guarded by `context.hasValue(INFO_REGISTRY)`) to add groups; contributors merge at the root, later ones winning on collision, and a throwing contributor is omitted. CI writes `build-info.json` (pointed at by `buildInfoPath`); runtime env-injected metadata follows the `NDIGO_BUILD_*` contributor recipe in the guide
- `GET /loggers` → `{ levels, loggers }` with `levels` sorted alphabetically (`debug`, `error`, `fatal`, `info`, `off`, `trace`, `warn`); known loggers are names ever requested via `LoggerFactory.getLogger` or programmatically overridden. `GET /loggers/<name>` and `POST /loggers/<name>` (`{"configuredLevel": "warn"}` / `{}` to clear) both answer `404` for unknown names; invalid level names are rejected `422` by the dispatcher's validated body.
- `GET /env` → property sources with flattened keys and origins. Values are `<redacted>` unless `showValues: true`; even then only raw stored text is emitted (`{cipher:...}` markers stay markers; decrypted plaintext never reaches the wire). **Key names are always visible**, including sensitive `systemEnvironment` names — guard or omit `/env`.
- `GET /metrics` → the **merged metric plane**: the Prometheus text exposition document by default (`text/plain; version=0.0.4` — the scraper contract), or the JSON projection `{ metrics: { <name>: { type, unit, description?, points } } }` on an explicit `Accept: application/json`. Every registered snapshot source merges with the auto-configuration's feature aggregator (counters/gauges/durations render as `{feature}.{name}` snapshots), so a telemetry pull reader never hides feature counters. A repeated name merges its attribute series, with the higher-precedence source owning `type`/`unit`/`description`; with neither source present: `{ "error": "No metric source wired" }`. Exposition names carry the Prometheus unit suffix derived from the meter unit (`_seconds` for `s`, `_bytes` for `By`); disable with `prometheusUnitSuffixes: false` or `management.endpoints.metrics.unitSuffixes: false` (see the [Observability](../../docs/guides/telemetry.md) guide)

> **⚠️ Open by default.** These endpoints carry no authentication: **any caller that can reach the port can read them.** On an untrusted network, pass an _unconditional_ guard to `ManagementAutoConfiguration({ accessGuard })` — the shipped `BearerTokenGuard` checks `Authorization: Bearer <token>` timing-safely and fails closed with `401`, because the handlers carry no `@authenticated`/`@authorized` metadata and a metadata-driven guard such as `AuthRouteGuard` would always permit them. Use `accessGuardExclude: ['health']` to leave specific endpoints (ids or root paths) outside the guard. Also firewall the management routes at the network boundary. Health indicator errors are redacted by default (`redactHealthErrors: true`); set it to `false` only behind a guard when raw messages are wanted.

### How it works

- `ManagementAutoConfiguration` registers a shared `FeatureMetricAggregator` entry (the same one `CountedMethodInterceptor` and feature code populate, and `TelemetryHealthIndicator` reads), a `HealthRegistry` pre-wired with the telemetry indicator, an `InfoRegistry` pre-wired with the runtime/framework/build contributors, an exposure snapshot (`MANAGEMENT_EXPOSURE`, context key `managementExposure`) reporting every endpoint's effective `{ id, path, exposed }`, and the controllers. Only `/health` and `/metrics` serve by default; `/info`, `/loggers`, `/env`, and `/configprops` are opt-in through the exposure model. Routes stay registered and exposure is enforced per request (`404` when disabled); `@ndigo/inspect` reads the snapshot into the manifest's optional `management.endpoints` block, and `ndigo routes --json` includes that block alongside the always-listed routes.
- When `accessGuard` is configured, a `handlerMappings` entry attaches the guard to the dispatch interceptor chain, scoped to management paths only — every management path is denied before its handler runs while every other route is untouched. `accessGuardExclude` (endpoint ids or root paths) leaves selected endpoints unguarded, e.g. `['health']`. For app-owned mappings, `attachManagementGuard(mapping, guard, options)` (or `scopeGuardToPaths(guard, resolveManagementGuardPaths(options))`) attaches the same scoped guard; `BearerTokenGuard` is the shipped token guard. If you scope manually with `MappedRouteHandlerInterceptor`, remember `/info/**` does not match `/info` — include both the root and the globstar (the management helpers already match both).
- The mapping prepends `SecurityHeadersRouteHandlerInterceptor` — management responses carry the platform's default security-header set (CSP, `X-Content-Type-Options: nosniff`, …) even though these routes bypass the platform mapping.
- The `/metrics` and `/health` handlers are registered internally by `ManagementAutoConfiguration`; their controller classes are not part of the public API.
- Custom `HealthIndicator`s can be registered on the `HealthRegistry` entry for other subsystems (data sources, external deps).

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- `HealthRegistry` — `register/unregister/checkAll`; `HealthIndicator` interface.
- `InfoRegistry` — `register/unregister/collect`; `InfoContributor` interface.
- `InfoController` — the `/info` handler; `InfoDocument` — the merged document type.
- `TelemetryHealthIndicator` — reports telemetry health from the aggregator.
- `METRIC_AGGREGATOR` / `HEALTH_REGISTRY` / `INFO_REGISTRY` — context tokens for the shared entries.
- `BearerTokenGuard` — timing-safe, fail-closed bearer-token interceptor for the management surface.
- `MANAGEMENT_ENDPOINT_IDS` / `ManagementEndpointId` / `endpointPath` / `resolveExposure` / `isEndpointExposed` / `resolveExposureState` / `DEFAULT_EXPOSURE` / `readManagementSettings` / `managementSchema` — the exposure vocabulary and schema.
- `MANAGEMENT_EXPOSURE` / `ManagementExposure` / `ManagementEndpointExposure` — the context token and types of the effective exposure snapshot (`{ id, path, exposed }` per endpoint, sorted by id).
- `resolveManagementGuardPaths` / `scopeGuardToPaths` / `attachManagementGuard` / `guardedEndpointIds` — guard path scoping and app-owned-mapping attachment.

`HealthRegistry` implements `Enumerable<string, HealthIndicator>`: `entries`,
`keys`, `values`, and `forEach` enumerate registrations in order without exposing
the backing map. Replacements keep their position; `names` remains a frozen
snapshot. Enumeration does not change concurrent health-check execution.

## Development

```bash
pnpm --filter @ndigo/management build:lib
pnpm --filter @ndigo/management test
```

## See Also

- [@ndigo/telemetry](../ndigo-telemetry/README.md) — produces the telemetry counters management serves
- [@ndigo/platform-node](../ndigo-platform-node/README.md) — `SecurityHeadersRouteHandlerInterceptor`, attached to management responses by default

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
