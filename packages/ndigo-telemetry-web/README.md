# @ndigo/telemetry-web

> Browser telemetry configuration and web instrumentations for Ndigo, built on the isomorphic [`@ndigo/telemetry`](../ndigo-telemetry/README.md) core.

`@ndigo/telemetry-web` wires OpenTelemetry into browser applications: one-call `configureBrowserTelemetry()` (tracer provider, span exporters, optional live metrics), plus instrumentations for route-change spans (`RouterInstrumentation`), client-side dispatch spans (`DispatcherInstrumentation`), and `WebSocketClient` outbound messages/bytes with deliberate-close counters (`WebSocketClientInstrumentation`). The isomorphic core carries only the OTel API packages; browser-specific wiring lives here.

## Installation

```bash
pnpm add @ndigo/telemetry-web
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { configureBrowserTelemetry, RouterInstrumentation } from '@ndigo/telemetry-web';

// Providers first — a configured traceUrl exports over OTLP/HTTP; without it
// spans go to the console exporter (dev posture).
configureBrowserTelemetry({
    serviceName: 'todo-app',
});

// Instrumentations self-enable on construction — no registration call needed.
new RouterInstrumentation();
```

Deployment note: `traceUrl` is a literal — a deployed bundle receives it
through a meta tag, the `bootstrap` property source, or a build define, and
the OTLP import makes the bundle cost (~2.3 MB) fixed by the import itself.
See [Telemetry](../../docs/guides/telemetry.md) §5 for the patterns and the
size posture.

## Usage

### Instrumentations

```ts
import { DispatcherInstrumentation, WebSocketClientInstrumentation } from '@ndigo/telemetry-web';

// Self-enable on construction, like RouterInstrumentation above.
new DispatcherInstrumentation(); // client-side dispatch spans
new WebSocketClientInstrumentation(); // socket outbound messages/bytes + deliberate-close counters
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **Bootstrap** — `configureBrowserTelemetry()`
- **Lifecycle** — `shutdownOnPageHide(handle)` (bfcache-safe shutdown on a real unload; the framework's own unload listeners are flush-only)
- **Test seam** — `configureBrowserTelemetryForTests()` (in-memory spans/metrics/logs, the browser twin of `@ndigo/telemetry-node`'s seam)
- **Instrumentations** — `RouterInstrumentation`, `DispatcherInstrumentation`, `WebSocketClientInstrumentation`, `AuthClientInstrumentation`

## Development

```bash
pnpm --filter @ndigo/telemetry-web build:lib
pnpm --filter @ndigo/telemetry-web test
```

## See Also

- [@ndigo/telemetry](../ndigo-telemetry/README.md) — API core: `@traced`, `@counted`, logger, severity
- [@ndigo/telemetry-node](../ndigo-telemetry-node/README.md) — the Node counterpart

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
