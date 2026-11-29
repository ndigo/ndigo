# AD-122: Request-scoped cancellation uses the standard AbortSignal protocol

**Date:** 2026-11-28
**Status:** Accepted
**See also:** AD-121 (explicit resource management interop — the cleanup counterpart), AD-112 (lifecycle consolidation)
**Refs:** #848

---

## Context

An HTTP request is work in progress: a client can disconnect mid-flight, and a
server shutdown can force in-flight requests closed. The framework had no
cancellation path — handlers could not observe either event, and downstream
calls (service client, ORM, AI) could not derive cancellation from the
request. `AbortSignal` is the standard protocol for exactly this, the
counterpart of `Symbol.dispose` for work in progress.

## Decision

### D-1 — The standard signal, not a framework contract

The request-scoped cancellation handle is a plain `AbortSignal`. No new
interface, no framework-specific cancellation token: `AbortSignal` composes
(`AbortSignal.any`), is understood by `fetch`, Node streams, the AI SDK, and
the HTTP client, and carries the abort reason.

### D-2 — Two abort sources, one signal

A per-request `AbortController` is aborted by:

- **Client disconnect** — the response closes before it completed
  (`!res.writableEnded`); reason: `DOMException('client disconnected', 'AbortError')`.
- **Shutdown deadline** — the adapter's drain timer expires and the listener
  destroys remaining sockets; reason:
  `DOMException('server shutting down', 'AbortError')`.

A graceful shutdown deliberately does **not** abort at the start of the drain:
in-flight requests are given `shutdownTimeoutMs` to finish; the abort marks
the point where the server can no longer complete them.

### D-3 — Surface

| Surface                                      | Kind                                    | Consumer                 |
| :------------------------------------------- | :-------------------------------------- | :----------------------- |
| `route.attributes[REQUEST_SIGNAL_ATTRIBUTE]` | contract                                | any platform/interceptor |
| `getRequestSignal(route)`                    | helper (`@ndigo/router`)                | interceptors, readers    |
| `requestSignalValue()`                       | parameter factory (`@ndigo/dispatcher`) | handler parameters       |
| `NodeRequest.signal`                         | convenience (`@ndigo/platform-node`)    | Node-specific code       |

The attribute lives on the route so the signal is transport-agnostic: another
platform adapter can attach its own signal (a fetch `Request.signal`, for
example) without the dispatcher changing.

### D-4 — Downstream composition

Handlers and interceptors derive cancellation rather than polling:
`fetch(url, { signal })`, ORM/client calls that accept a signal, and
`AbortSignal.any([requestSignal, timeoutSignal])` where a per-call deadline
also applies. The existing HTTP timeout interceptor keeps its own composition;
the request signal is the outer scope.

### D-5 — Lifecycle correctness

Listeners on the long-lived shutdown signal are removed when the request
finishes (`finally`), and the response `close` listener is removed with them,
so a completed request leaves nothing attached. The adapter keeps a shutdown
generation per `listen()`: a restarted server starts with a fresh, un-aborted
signal.

## Consequences

- Handlers and interceptors can stop work on disconnect; downstream calls can
  be cancelled instead of running to completion against a dead socket.
- An abort reason is observable (`signal.reason`), so code can distinguish a
  client disconnect from a server shutdown if it must.
- No contract change for existing handlers: the signal is additive and absent
  on hand-built test routes (`getRequestSignal` returns `undefined`).
- Socket upgrades do not carry a signal yet; `NodeRequest.signal` is optional
  for that path.

## Revisit trigger

If browser-side navigation cancellation becomes a need (a superseded route
change aborting the previous handler), the same attribute carries a
navigation-scoped signal; no contract change required.
