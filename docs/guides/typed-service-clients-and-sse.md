# Typed Service Clients & SSE

Calling another service shouldn't mean hand-writing URLs and parsing responses. A typed service client declares the HTTP call once as method metadata, validates the response with a Zod schema, and the same method can switch to Server-Sent Events with `{ stream: true }`.

**Use for:** typed remote-service clients with validated responses, including SSE streams.

**Not for:** one-off HTTP calls; use the HTTP client ([The HTTP Client](http-client.md)) directly. Use WebSockets ([WebSockets](websockets.md)) for bidirectional realtime.

`@ndigo/service` is the domain façade over `@ndigo/http`; the transport and interceptors still come from there.

**Audience:** Node and browser application developers · **Prerequisites:** Guides [The HTTP Client](http-client.md) and [WebSockets](websockets.md) · **Reference app (monorepo only):** [apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island)

## What you'll learn

- Declare a service and its calls with `@service` and the `@*Call` decorators.
- Fill path slots and request bodies from method arguments.
- Validate JSON responses with a Zod schema.
- Consume SSE as an async iterable, with or without per-event validation.
- Add registry, telemetry, request-id correlation, and interceptors.

## 1. Declare a service

A service is a decorated class whose methods are never implemented — the
`serviceClient` proxy supplies them. Import the metadata polyfill once before
any decorated class is evaluated:

```ts
import '@tsmetadata/polyfill';
import { service, getCall, serviceClient } from '@ndigo/service';
import { HTTP } from '@ndigo/http';

@service('accounts', { baseUrl: 'https://api.example.com', timeoutMs: 5_000 })
class AccountsAPI {
    @getCall('/accounts/:id', { responseSchema: Account })
    getById(id: number): Promise<Account> {
        return undefined as never;
    }
}

const accounts = serviceClient(AccountsAPI, new HTTP());
const account = await accounts.getById(42);

// On a context-registered component, the HTTP client resolves from the
// context's `http` entry, so the second argument is optional:
// const accounts = serviceClient(AccountsAPI);
```

`@service` records the name (the registry token and correlation tag), base URL,
optional timeout, and default headers. The client proxy resolves the call
metadata, fills the URL, delegates to the HTTP client, and returns the validated
body. A method with no `responseSchema` returns the raw `Response`.

### Runtime base URL

`baseUrl` is fixed at decoration time. To resolve the host at runtime
(configuration, environment, a test server), declare an empty base URL and let
the HTTP client resolve the path against `baseURL`:

```ts
@service('accounts', { baseUrl: '' })
class AccountsAPI {
    @getCall('/accounts/:id', { responseSchema: Account })
    getById(id: number): Promise<Account> {
        return undefined as never;
    }
}

const http = new HTTP([], { baseURL: process.env.ACCOUNTS_URL ?? 'https://api.example.com' });
const accounts = serviceClient(AccountsAPI, http); // serviceClient takes no registry
```

## 2. Calls and arguments

| Decorator     | Method                                                              |
| ------------- | ------------------------------------------------------------------- |
| `@getCall`    | `GET`                                                               |
| `@postCall`   | `POST`                                                              |
| `@putCall`    | `PUT`                                                               |
| `@patchCall`  | `PATCH`                                                             |
| `@deleteCall` | `DELETE`                                                            |
| `@queryCall`  | `QUERY` ([RFC 10008](https://www.rfc-editor.org/rfc/rfc10008.html)) |

Path slots (`:id`) are filled from the method arguments in order. For
body-carrying methods, the first object argument becomes the JSON request body:

```ts
@postCall('/accounts')
createAccount(input: CreateAccount): Promise<Account> {
    return undefined as never;
}
```

`fillPathTemplate` and `resolveCallBody` are exported if you need the same
rules outside the proxy. Without a response schema the caller owns parsing and
error handling; with one, the proxy classifies failures as
`ServiceClientError` (still an `IllegalStateError`): `failure: 'transport'`
for an unreachable host, `'status'` (with the HTTP `status`) when the server
answers non-2xx, and `'schema'` when the payload fails the declared schema.

## 3. Streaming with SSE

Add `{ stream: true }` to send `Accept: text/event-stream` and return an
`AsyncIterable` of parsed events:

```ts
@service('ticker', { baseUrl: 'https://api.example.com' })
class TickerAPI {
    @getCall('/ticks', { stream: true })
    ticks(): AsyncIterable<ServerSentEvent> {
        return undefined as never;
    }
}

for await (const event of serviceClient(TickerAPI, new HTTP()).ticks()) {
    console.log(event.event, event.data);
}
```

With `responseSchema`, each event's `data` payload is validated and the typed
value is yielded instead of the raw event. The schema target is the
**JSON-parsed `event.data`** (a plain string when the payload is not JSON), not
the raw `data:` line:

```ts
const Tick = z.object({ n: z.number() });

@getCall('/ticks', { stream: true, responseSchema: Tick })
ticks(): AsyncIterable<z.infer<typeof Tick>> {
    return undefined as never;
}
```

The stream ends when the server closes it; a network failure rejects the
iteration. Disposing the iterator early (`break` out of `for await`, or
`iterator.return()`) cancels the upstream response body, so the connection does
not stay open. There is no automatic reconnect or replay — implement resume
logic in the consumer or use the socket client ([WebSockets](websockets.md))
when you need it.

## 4. Parsing an event stream directly

When you own the read loop (a custom transport, a test, a proxy), use the
parser:

```ts
import { parseServerSentEvents } from '@ndigo/service';

async function* chunks(): AsyncGenerator<string> {
    yield 'event: tick\ndata: {"n":1}\n\n';
}

for await (const event of parseServerSentEvents(chunks())) {
    console.log(event.event, event.data);
}
```

For a `fetch` response, decode the byte stream with `TextDecoderStream` — the
parser also accepts `Uint8Array` chunks directly and buffers split multi-byte
UTF-8 code points:

```ts
import { parseServerSentEvents } from '@ndigo/service';

const response = await fetch('https://api.example.com/ticks');
for await (const event of parseServerSentEvents(response.body!.pipeThrough(new TextDecoderStream()))) {
    console.log(event.event, event.data);
}
```

`ServerSentEventParser.feed(chunk)` and `.finish` expose the same incremental
behavior. The parser handles multi-line `data:`, comments, `id:`, `retry:`, and
the blank-line frame boundary; it does not reconnect.

## 5. Registry, telemetry, correlation

Three small adapters cover common operational needs:

- `MapServiceRegistry` — token → endpoint lookup; register each service once
  and resolve the base URL at wiring time.
- `EventEmitterTelemetryHooks` — emits `service:request:start`,
  `service:request:end`, and `service:request:error` on a context emitter.
- `CryptoRequestIdCorrelation` — generates a request id and exposes the header
  to attach, so logs and downstream traces share one id.

They are plain classes; wire them in a configuration entry and pass them to the
code that builds the client. The service client itself stays transport-only.

## 6. Interceptors

The client uses the `HTTP` instance you pass in, so the HTTP interceptor
lifecycle applies unchanged ([The HTTP Client](http-client.md)): auth headers, retries, tracing, and
caching compose around the service call. `ServiceExecutionChain` and the
`ServiceInterceptor` contracts exist for the stateful `Service` class; a
`serviceClient` is the simpler default.

## 7. Pitfalls

- **Declare return types as never-implemented.** The decorated method body is
  replaced by the proxy; throwing “not implemented” at call time means the
  client was not built with `serviceClient`.
- **Import the metadata polyfill first.** A decorated class evaluated before
  the polyfill silently loses its metadata.
- **A missing `responseSchema` returns a `Response`, not data.** Parse and
  validate it yourself or add the schema.
- **SSE is one-shot.** Reconnect/resume is the consumer's job; the parser only
  decodes frames.
- **Do not put auth in the service decorator.** Use the HTTP client's header
  interceptor so token refresh and retries see the current credential.
- **Paths are templates, not URLs.** `:name` slots are positional; encode
  values before passing them.

## See also

- [The HTTP Client](http-client.md) — transport, interceptors, and retries
- [WebSockets](websockets.md) — the persistent realtime alternative
- [Signals & Islands](signals-and-islands.md) — `streamToSignal` over an SSE call
- [`@ndigo/service`](../../packages/ndigo-service/README.md) — the full client/stream surface
- [apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island) — SSE → signals in a real app
- [WHATWG HTML: Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html) — the wire format
