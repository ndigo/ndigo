# Telemetry

When a request is slow or failing in production, you need to see where it went and what it touched. Telemetry records traces, metrics, and logs across Node and the browser, with log/trace correlation so you can follow a request end to end.

**Use for:** diagnosing behavior, measuring latency, and correlating logs with traces.

**Not for:** business analytics pipelines; use a dedicated analytics tool for that.

`@ndigo/telemetry-node` wraps the OTel `NodeSDK`; `@ndigo/telemetry-web` configures the browser pipeline.

**Audience:** Node and browser application developers and operators · **Prerequisites:** [Building a Node API](building-a-node-api.md) or [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/17-ndigo-telemetry-lab](https://github.com/ndigo/ndigo/tree/main/apps/17-ndigo-telemetry-lab)

## What you'll learn

- Configure logging and the OTel pipeline once.
- Emit spans, metrics, and structured logs.
- Choose sampling and exporter settings.
- Correlate logs with traces.
- Flush and shut down telemetry cleanly.

## 1. Quickstart (node)

Configure once **at boot** — the OpenTelemetry API registers global
providers once per process, so the first call wins and later calls are
ignored with a loud error log:

```ts
import { configureTelemetry, HTTPServerInstrumentation } from '@ndigo/telemetry-node';

const sdk = configureTelemetry({
    traceExporter: {
        url: 'http://collector:4318/v1/traces',
        headers: { Authorization: `Bearer ${process.env['OTEL_COLLECTOR_TOKEN']}` },
    },
    metricExporter: { url: 'http://collector:4318/v1/metrics' },
    logExporter: { url: 'http://collector:4318/v1/logs' },
    instrumentations: [new HTTPServerInstrumentation()],
});
```

Save the returned `sdk` handle: traces, metrics, and logs are batched, so
call `sdk.shutdown` during graceful teardown or the last batch is dropped
on exit (§6).

## 2. Sampling (traces)

`sampler` tunes how many root spans are kept — child spans inherit the root
decision (parent-based):

```ts
configureTelemetry({
    sampler: { ratio: 0.1 }, // keep ~10% of roots — the cost-control knob
    // 'always' (default, 100%) | 'off' | a raw OTel Sampler
});
```

Ratios outside `[0, 1]` and NaN fail loud at configuration time.

## 3. Exporters

Each signal (`traceExporter` / `metricExporter` / `logExporter`) accepts:

| Spec                                              | Effect                                                                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `undefined` or `'console'` or `{ console: true }` | console exporter — the safe dev default; a missing url can no longer silently phone the default collector                                                   |
| `'none'`                                          | the signal's export path is disabled                                                                                                                        |
| `'prometheus'`                                    | **metric signal only**: registers the pull reader instead of the periodic push exporter; the management `/metrics` endpoint merges it into the metric plane |
| `'memory'`                                        | in-memory capture for tests; read it from `configureTelemetryForTests()`                                                                                    |
| `{ url, headers? }`                               | OTLP/HTTP; headers (e.g. bearer auth) are forwarded and never logged                                                                                        |

OTLP urls are validated at configuration time — typos fail loud instead of
failing at export time.

### Capturing spans and metrics in tests

`configureTelemetryForTests` boots the same SDK with in-memory captures instead
of exporters:

```ts
import { configureTelemetryForTests, resetTelemetryForTests } from '@ndigo/telemetry-node';

const telemetry = await configureTelemetryForTests();
// ... drive the app ...
await telemetry.metricReader.read(); // metrics: pull on demand
await telemetry.flush(); // spans/logs: flush the batch
telemetry.spanExporter.getFinishedSpans();
await resetTelemetryForTests(); // clears the once-per-process latch
```

- OTel providers are process-global: configure once per test file (Vitest
  isolates by file) and reset in `afterEach`/`afterAll`.
- Read metrics **before** `flush()` — flushing shuts the SDK down.
- `@ndigo/telemetry-node` re-exports `MeterProvider`, `MetricReader`, and
  `AggregationTemporality`, so a suite needs no extra OTel package.

The browser lane has the same seam: `configureBrowserTelemetryForTests`
(`@ndigo/telemetry-web`, jsdom tests) shuts down any live configuration and
installs memory captures — spans land immediately (no flush needed), metrics
collect on `metricReader.read()`, log records accumulate:

```ts
import { configureBrowserTelemetryForTests } from '@ndigo/telemetry-web';

const telemetry = await configureBrowserTelemetryForTests();
// ... drive the page (route changes, dispatches) ...
await telemetry.flush(); // repeatable: flush does not tear anything down
telemetry.spanExporter.getFinishedSpans(); // finished spans, in order
(await telemetry.metricReader.read()).scopeMetrics;
```

Reconfigure freely — the second call retires the first configuration (its
captures shut down with it, so read before reconfiguring).

### The metrics pull view — Prometheus and `/metrics`

`metricExporter: 'prometheus'` replaces the push pipeline for metrics with a
**pull reader over the SDK `MeterProvider`** — the same instruments, exposed
for scraping. Combined with
[`ManagementAutoConfiguration`](management-endpoints.md):

```ts
configureTelemetry({
    metricExporter: 'prometheus', // metric-only: pull replaces push
    instrumentations: [new HTTPServerInstrumentation()],
});
// + ManagementAutoConfiguration in the app builder
```

- `GET /metrics` serves the **Prometheus text exposition** document by
  default (`text/plain; version=0.0.4`) — the scraper contract. An
  `Accept: application/json` (or `application/*+json`) header returns the
  same snapshots as JSON (`{ metrics: { <name>: { type, unit, points } } }`).
  Both wire views derive from one **merged plane**: every registered
  snapshot source (the Prometheus pull reader registers itself), newest
  registration first, plus the management auto-configuration's
  **feature-aggregator fallback** underneath — counters/gauges/durations
  from `@counted` / `FeatureMetricAggregator` render as `{feature}.{name}`
  snapshots (durations as the histogram count/sum pair). With only the
  reader registered the exported and scraped meter data cannot diverge; the
  fallback adds feature counters that have no exported equivalent. With
  neither a source nor the auto-configuration present, the endpoint answers
  `{ "error": "No metric source wired" }`.
- **A repeated name merges across sources.** One declaration survives: every
  distinct attribute series keeps its point, an exact duplicate series keeps
  the higher-precedence value, and `type` / `unit` / `description` come from
  the higher-precedence source. `sum` and `gauge` merge as scalars;
  histogram + histogram merges point-by-point; a scalar/histogram conflict
  keeps the higher-precedence kind and drops the incompatible points. Two
  _different_ names that sanitize to the same exposition name are a separate
  renderer rule — the text document keeps the first, while the JSON view
  keeps both.
- **Registry API.** `registerMetricSnapshotProvider(provider)` stacks a
  source on top; re-registering the same instance moves it up without
  duplicating it. `unregisterMetricSnapshotProvider(provider)` removes
  exactly that registration and restores the previous one;
  `unregisterMetricSnapshotProvider()` clears the stack (tests, teardown).
  `getMetricSnapshotProvider()` returns the stable merged provider, or
  `undefined` when no source and no fallback exist.
- Histograms render as the `<name>_count` counter + `<name>_sum` gauge pair
  (the exposition format has no histogram type); averages derive the
  usual way (`sum / count`).
- Exposition names are sanitized to the Prometheus grammar (dots become
  underscores) and carry the **Prometheus unit suffix** derived from the
  instrument unit: `s` → `_seconds`, `By` → `_bytes`, `{request}` → none
  (`renderPrometheusText` exposes the table as `prometheusUnitSuffix`). The
  semconv duration histogram therefore exposes
  `http_server_request_duration_seconds_count` / `..._seconds_sum`.
  Dashboards keyed on the declared names can opt out of the suffix with
  `management.endpoints.metrics.unitSuffixes: false` (or
  `prometheusUnitSuffixes: false` on `ManagementAutoConfiguration`, or
  `renderPrometheusText(snapshots, { unitSuffixes: false })`).
- `HTTPServerInstrumentation` records the semconv
  **`http.server.request.duration`** histogram (seconds, explicit semconv
  buckets, `http.request.method` + `http.response.status_code` attributes)
  for every completed request — in **every** export mode, Prometheus or
  OTLP alike.

`'prometheus'` is rejected for `traceExporter` / `logExporter` at
configuration time (fail loud, naming the signal). One exporter per signal
per process: combining OTLP push with Prometheus pull needs a future
`metricReaders` knob.

Configuring a `logExporter` (anything but `'none'`) also switches
`LoggerFactory` to the OpenTelemetry logger (browser parity), so
`getLogger(...)` output flows through the configured log pipeline. Without a
`logExporter` the factory keeps its console default.

## 4. Correlation

Logs already carry trace context: set `LoggerFactory.setContextAware(true)`
and the logger stamps `traceId` / `spanId` attributes when a span is
active. For non-logger consumers (queue payloads, outbound headers,
custom sinks), read the ids directly:

```ts
import { currentTraceContext } from '@ndigo/telemetry';

const correlation = currentTraceContext(); // { traceId, spanId } | undefined
await queue.push({ ...payload, traceId: correlation?.traceId, spanId: correlation?.spanId });
```

`undefined` means no span is active — safe in pure-logging mode.

### Logging: module-level vs context-injected

Ndigo offers two logging entry points, both backed by the same `LoggerFactory`,
so appender type and thresholds apply uniformly:

- **Module-level (lightweight):** `const logger = getLogger('my-module')` from
  `@ndigo/log`. Best for framework internals, leaf packages (`@ndigo/util`),
  and non-managed code. No dependency on the application context.
- **Context-injected (recommended for components):** implement
  `LoggerAware` (or use `AsLoggerAware`) and let the context inject the logger
  via `applicationContext.getLogger(name)`; or call
  `applicationContext.getLogger('my-component')` directly. Best for
  application components — the logger is reconfigurable and testable through
  the context.

Both paths produce `ConfigurableLogger` handles wrapping a
`ContextAwareLogger`. When a span is active, OTel context propagation stamps
the same `traceId`/`spanId` onto records from _either_ API, so a
module-level logger and a context-injected logger invoked during the same
request correlate to the same trace tree — no explicit parent linkage or
logger hierarchy is required.

Use the module-level API when you are outside a managed component (or in a
leaf package that must not depend on `@ndigo/context`); prefer the injected
API in application components so logging follows the context's configuration
and can be overridden in tests.

## Naming your own attributes

Framework-instrumented spans use OpenTelemetry semantic-convention names
(`http.request.method`, `gen_ai.tool.name`) and Ndigo's `ndigo.*` namespace.
Application-owned spans should namespace their attributes with the app or
domain name, and leave semconv names to framework spans:

```ts
@traced({
    name: 'incident.write',
    attributes: ({ args }) => ({ 'incident.id': String(args[0]), 'incident.kind': String(args[1]) }),
})
```

- Use dotted lowercase keys (`relay.incident.id`, `relay.copilot.model_calls`).
- Never redefine a semconv key with application meaning.
- Keep high-cardinality values (ids, emails) on spans, not on metric
  attributes — a metric's label set is a series budget.

## 5. Browser

`configureBrowserTelemetry` (from `@ndigo/telemetry-web`) is the browser
side: W3C trace context on the wire, `traceUrl`-missing → console exporter,
`useConsoleExporters: false` to disable, `enableDiagnostics` for OTel
diagnostics output.

### Lifecycle and bfcache

The returned handle is the host's to own: `forceFlush()` flushes without
tearing anything down, `shutdown()` is the real teardown. The framework
itself attaches **flush-only** unload listeners — `pagehide` and
`visibilitychange → hidden` best-effort flush batched signals so they do
not vanish with the tab; they never shut the providers down. The shutdown
call is the host's, either explicitly or through the shipped helper:

```ts
import { configureBrowserTelemetry, shutdownOnPageHide } from '@ndigo/telemetry-web';

const telemetry = configureBrowserTelemetry({ serviceName: 'conduit-web' });
const detach = shutdownOnPageHide(telemetry);
// …tests tear down explicitly: detach()
```

`shutdownOnPageHide` is bfcache-safe: `pagehide` also fires when the page
enters the **back/forward cache**, and a persisted page returns alive —
shutting the providers down there (which also disables the OTel globals)
would strand the restored page with dead telemetry. Only a non-persisted
unload shuts down; a persisted entry keeps the flush-only listeners, so
nothing is lost going into the cache. (A bare
`pagehide → shutdown()` listener is the pre-bfcache posture and wrong.)

### The browser instrumentations

The shipped instrumentations wrap prototype methods on construction and
**self-enable exactly once** — constructing `new RouterInstrumentation()`
is enough; `registerInstrumentations` or a manual `enable()` is a latched
no-op, and `disable()` unwinds the wraps. They are construct-once per
process: a second construction of the same instrumentation rides the first
instance's wraps (spans are never doubled).

| Instrumentation (export)         | Emits                                                                                                                                                                                                                                                                                                    | Attributes                                              | Notes                                                                                                                                                                                                                                                               |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RouterInstrumentation`          | `Router.setRoute`                                                                                                                                                                                                                                                                                        | `router.route`                                          | One span per `HashRouter` navigation; a rejected navigation ends the span with an error status                                                                                                                                                                      |
| `DispatcherInstrumentation`      | `Dispatcher.dispatch`                                                                                                                                                                                                                                                                                    | `route.path` (start), `http.method`, `http.route` (end) | `error.type: 'dispatch'` on a failed dispatch                                                                                                                                                                                                                       |
| `DispatcherInstrumentation`      | `Dispatcher.resolveViewName`                                                                                                                                                                                                                                                                             | `view.name`, `view.resolved`, `view.resolved_by`        | The winning view resolver's class name; otherwise invisible                                                                                                                                                                                                         |
| `AuthClientInstrumentation`      | `OIDCAdapter.createAuthorizationRequest`, `OIDCAdapter.exchangeCodeForTokens`, `OIDCAdapter.validate`, `OIDCAdapter.authenticate`, `OIDCAdapter.getEndSessionUrl`, `OIDCAdapter.refresh`, `OIDCAdapter.logout` (CLIENT); `AuthClient.authenticate`, `AuthClient.refresh`, `AuthClient.logout` (INTERNAL) | —                                                       | One span per OIDC/AuthClient step                                                                                                                                                                                                                                   |
| `WebSocketClientInstrumentation` | (no spans)                                                                                                                                                                                                                                                                                               | `socket.close_code` on the close counter                | Counts outbound messages/bytes (`ndigo.socket.client.messages.sent`, `ndigo.socket.client.messages.bytes`) and exactly one close counter per session (`ndigo.socket.client.closes`); wire `onStatusChange: countSocketClientStatus()` for status/reconnect counters |

```ts
import { AuthClientInstrumentation, RouterInstrumentation } from '@ndigo/telemetry-web';

const auth = new AuthClientInstrumentation();
const router = new RouterInstrumentation();
// both enabled by construction; disable() unwinds
auth.disable();
router.disable();
```

### Delivering `traceUrl` from deployment

`traceUrl` is a literal in code, and `BrowserEnvironment` reads Vite's
`import.meta.env` only when Vite is present — a deployed app needs another
way to hand the OTLP endpoint to the bundle. Three patterns, none of which
touch the telemetry call when the endpoint moves:

- **Meta tag** (lightest): the server template renders the endpoint; the
  app reads it at boot.

    ```html
    <meta name="ndigo-trace-url" content="https://collector.example.com/v1/traces" />
    ```

    ```ts
    const traceUrl = document.querySelector<HTMLMetaElement>('meta[name="ndigo-trace-url"]')?.content ?? undefined;
    const telemetry = configureBrowserTelemetry({ serviceName: 'conduit-web', traceUrl });
    ```

- **Bootstrap JSON** (framework-supported): the server template injects a
  settings object the app registers as a property source —
  `environment.getPropertySources().addLast('bootstrap', injected)`, then
  `environment.getProperty('traceUrl')`. The same source carries the rest of
  the deployment settings; anything registered there is client-visible by
  definition (no secrets).
- **Build define**: bake the endpoint at build time (`esbuild
  --define:__TRACE_URL__='"https://…"'`) and read the constant. Moves with
  the build, not the deployment.

### The bundle cost

Importing `configureBrowserTelemetry` adds the OpenTelemetry browser SDK plus
the OTLP/HTTP trace exporter — roughly **2.3 MB** on a raw app bundle. The
cost is fixed by the static import, not by the runtime posture: the
console-only dev configuration (no `traceUrl`) bundles the same bytes, and
`useConsoleExporters: false` saves nothing. Until an exporter-import split
ships, size-sensitive bundles keep telemetry behind a dynamic
`import('./telemetry')()` so the entry chunk stays small — the module runs
at boot, off the critical bundle.

## 6. Graceful shutdown (node)

`configureTelemetry` returns the started OTel `NodeSDK`. Its trace/log
processors and metric readers are batched, so anything not yet exported is
dropped when the process exits — shut the SDK down on the way out to flush
the final batch and stop the export timers:

```ts
import { gracefulShutdown, HTTP_SERVER } from '@ndigo/platform-node';

const sdk = configureTelemetry({
    traceExporter: { url: 'http://collector:4318/v1/traces' },
});
const server = context.getValue(HTTP_SERVER);
await server.start();

gracefulShutdown(context, {
    resources: [
        server,
        // Flush batched telemetry after the server stops — its shutdown
        // spans are still exported — and before the context closes.
        { close: () => sdk.shutdown() },
    ],
});
```

When no collector is configured (`sdk` is `undefined`), omit the shutdown
resource. Apps that never call `shutdown` lose whatever the batch
processors had not yet exported.

## Dashboards and alerting

Scrape `/metrics` (Prometheus text) or export OTLP to your collector. Useful
starting panels:

- Request rate and error rate by route (`http.server.request.duration`).
- Latency p50/p95/p99.
- Job backlog and retry count (guide 22).
- Scheduled task last-run and failure count (guide 23).
- Active WebSocket sessions (guide 15).

Alert on readiness failures (`/health/readiness`), crash-loop restarts, and
sustained p99 latency rather than on single spikes.

## Limits

- **Node**: `@ndigo/telemetry-node` manufacturers the exporter/processor
  plumbing; OTel env vars (`OTEL_*`) keep native precedence for raw OTel
  consumers — mixing the Ndigo options with `OTEL_*` is unsupported (one
  source of truth per deployment).

## Context integration

`FeatureMetricAggregator` is registered as the `'metricAggregator'` context entry
by `ManagementAutoConfiguration`. Components that want feature-scoped counters
from `@counted` can either pass an aggregator explicitly
(`@counted({ featureAggregator })`) or implement `FeatureMetricAggregatorAware`
/ be `ApplicationContextAware` — `CountedMethodInterceptor` resolves the aggregator
from the context (or an injected `featureMetricAggregator` property) at call
time. The declaration itself is inert: a `@counted` method records nothing until
the instance is advised, so register the rule once
(`interception([{ when: hasAnnotation(countedCounter), use: new CountedMethodInterceptor() }])`)
— see [Resilience & Retries](method-interception-and-resilience.md). `configureTelemetry`
itself stays process-global: OpenTelemetry registers providers once per process,
so exporter/sampling configuration is not per-context.

Logging is configured per context: `GenericApplicationContext.refresh()` reads
optional `logging.type`, `logging.threshold`, and `logging.contextAware`
properties from the environment and applies them to `LoggerFactory`, so a
context can direct its (and its beans') output to the console, the OTel
pipeline, or nowhere. Components receive a logger through `LoggerAware` /
`AsLoggerAware` (injected by `ApplicationContextAwareProcessor`) or via
`applicationContext.getLogger(name)`.

## Argument-derived attributes

`@counted` attributes may be a function of the call instead of a static map,
and `@traced` accepts the same shape for span attributes:

```ts
class IncidentService {
    @counted({ name: 'incident.writes', attributes: ({ args }) => ({ 'incident.kind': String(args[0]) }) })
    @traced({ name: 'incident.write', attributes: ({ args }) => ({ 'incident.kind': String(args[0]) }) })
    write(kind: string): Promise<void> {}
}
```

The `@counted` counter records **invocations**, not successes: it increments
before the method runs, so a failed call still counts (and `args` is what the
caller passed). Use the span's error status for failure attribution.

## Package surfaces

| Package                 | Surface                                                                                                                                                                                                                                                                                                                                                                                  |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@ndigo/log`            | loggers, severity mappings (dependency-light leaf)                                                                                                                                                                                                                                                                                                                                       |
| `@ndigo/telemetry`      | `currentTraceContext`, metrics, `@traced`/`@counted`, and the framework instrumentations: `ContextInstrumentation`, `DispatcherInstrumentation`, `HTTPClientInstrumentation`, `CacheInstrumentation`, `LocksInstrumentation`, `RateLimitInstrumentation`, `ResilienceInstrumentation`, `StompInstrumentation`, `HostInstrumentation`; re-exports the logging surface from `@ndigo/log`   |
| `@ndigo/telemetry-node` | `configureTelemetry` and the Node platform instrumentations: `HTTPServerInstrumentation`, `WebSocketServerInstrumentation`, `BootInstrumentation`, `ClusterInstrumentation`, `DrizzleInstrumentation`, `RedisInstrumentation`, `AuthServerInstrumentation`, `ServerSentEventViewInstrumentation`, `HTTPResponseViewTargetInstrumentation` (plus a re-export of `ContextInstrumentation`) |
| `@ndigo/telemetry-web`  | `configureBrowserTelemetry`, `shutdownOnPageHide`, `configureBrowserTelemetryForTests`, and the browser instrumentations: `RouterInstrumentation`, `AuthClientInstrumentation`, `WebSocketClientInstrumentation`, plus a re-export of `ContextInstrumentation` and `DispatcherInstrumentation` from `@ndigo/telemetry`                                                                   |

Import each instrumentation from the package in its row: `DispatcherInstrumentation`
ships from `@ndigo/telemetry`, which re-exports it for handler signatures —
`@ndigo/telemetry-web` re-exports it again, so a browser app imports its whole
instrumentation set from `@ndigo/telemetry-web`.

## See also

- [Performance & Scaling](performance-and-scaling.md) — cardinality and sampling cost
- [Management Endpoints](management-endpoints.md) — health and metrics exposure
- [apps/17-ndigo-telemetry-lab](https://github.com/ndigo/ndigo/tree/main/apps/17-ndigo-telemetry-lab) — end-to-end telemetry
- [`@ndigo/telemetry-node`](../../packages/ndigo-telemetry-node/README.md) — Node wiring
