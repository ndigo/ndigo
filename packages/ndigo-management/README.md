# @ndigo/management

> Actuator-style management endpoints for Ndigo Node applications: `/health` and `/metrics`.

`@ndigo/management` complements `@ndigo/telemetry`: telemetry _produces_ metric
data — OpenTelemetry instruments and `@counted` methods — while management
_serves_ it as HTTP. `GET /health` reports the aggregate component status as a
status code an orchestrator probe can route on alone, and `GET /metrics` serves
the merged metric plane — meter snapshots plus feature counters — as
Prometheus text by default with a JSON projection on an explicit
`Accept: application/json`.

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

- `GET /health` → `{ status, components, timestamp }` at `200` when the aggregate is `UP`/`UNKNOWN`, and at **`503 Service Unavailable` when any component is `DOWN`** (the status code tracks the aggregate, so orchestrator probes can route on it alone; the body shape is identical either way)
- `GET /metrics` → the **merged metric plane**: the Prometheus text exposition document by default (`text/plain; version=0.0.4` — the scraper contract), or the JSON projection `{ metrics: { <name>: { type, unit, description?, points } } }` on an explicit `Accept: application/json`. Every registered snapshot source merges with the auto-configuration's feature aggregator (counters/gauges/durations render as `{feature}.{name}` snapshots), so a telemetry pull reader never hides feature counters. A repeated name merges its attribute series, with the higher-precedence source owning `type`/`unit`/`description`; with neither source present: `{ "error": "No metric source wired" }`. Exposition names carry the Prometheus unit suffix derived from the meter unit (`_seconds` for `s`, `_bytes` for `By`); disable with `prometheusUnitSuffixes: false` or `management.endpoints.metrics.unitSuffixes: false` (see the [Observability](../../docs/guides/telemetry.md) guide)

> **⚠️ Open by default.** These endpoints carry no authentication: **any caller that can reach the port can read them.** On an untrusted network, pass an _unconditional_ guard to `ManagementAutoConfiguration({ accessGuard })` so every management request is denied before its handler runs — a guard that checks the request itself (a token-presence or token-adapter guard), because the handlers carry no `@authenticated`/`@authorized` metadata and a metadata-driven guard such as `AuthRouteGuard` would always permit them. Also firewall the management routes at the network boundary. Indicator error messages are surfaced in `/health` responses — guard or firewall when they may reveal sensitive subsystem details.

### How it works

- `ManagementAutoConfiguration` registers a shared `FeatureMetricAggregator` entry (the same one `CountedMethodInterceptor` and feature code populate, and `TelemetryHealthIndicator` reads), a `HealthRegistry` pre-wired with the telemetry indicator, and the two controllers.
- When `accessGuard` is configured, a `handlerMappings` entry attaches the guard to the dispatch interceptor chain, scoped to management paths only — `/health` and `/metrics` are denied before their handlers run while every other route is untouched.
- The mapping prepends `SecurityHeadersRouteHandlerInterceptor` — management responses carry the platform's default security-header set (CSP, `X-Content-Type-Options: nosniff`, …) even though these routes bypass the platform mapping.
- The `/metrics` and `/health` handlers are registered internally by `ManagementAutoConfiguration`; their controller classes are not part of the public API.
- Custom `HealthIndicator`s can be registered on the `HealthRegistry` entry for other subsystems (data sources, external deps).

## API

The full API is at `api/` (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts);

- `HealthRegistry` — `register/unregister/checkAll`; `HealthIndicator` interface.
- `TelemetryHealthIndicator` — reports telemetry health from the aggregator.
- `METRIC_AGGREGATOR` / `HEALTH_REGISTRY` — context tokens for the shared entries.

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
