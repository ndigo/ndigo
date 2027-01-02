# @ndigo/platform-node

> Node.js HTTP argument resolvers, environment integration, and auto-configuration for @ndigo/dispatcher.

Ndigo Platform Node provides Node.js HTTP argument resolvers and environment integration for @ndigo/dispatcher.

## Installation

```bash
pnpm add @ndigo/platform-node
```

## Getting Started

### With @ndigo/boot

Register `NodeAutoConfiguration` alongside `NodeEnvironment` with your `ApplicationContext` to enable full server-side argument resolution:

```typescript
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { NodeAutoConfiguration, NodeEnvironment } from '@ndigo/platform-node';

const context = new MetadataConfigApplicationContext('my-app');
context.setEnvironment(new NodeEnvironment()); // before register: gates parse against it
context.register(NodeAutoConfiguration);
```

## Usage

### Request Limits and Error Semantics

`NodeHTTPServerAdapter` bounds every request: body size, header size, total
request time, header timeout, keep-alive, and shutdown drain. Defaults are
conservative (1 MiB bodies, 30s request window, 10s header timeout). Every
request also carries an `AbortSignal` (`route.attributes[REQUEST_SIGNAL_ATTRIBUTE]`,
`NodeRequest.signal`) that aborts on client disconnect or when the shutdown
deadline forces in-flight requests closed.

```typescript
import { NodeHTTPServerAdapter } from '@ndigo/platform-node';

const adapter = new NodeHTTPServerAdapter(dispatcher, {
    limits: {
        maxBodyBytes: 2_097_152, // 2 MiB
        requestTimeoutMs: 15_000,
        shutdownTimeoutMs: 5_000,
    },
});
```

Error responses are deterministic and leak no internals:

| Status | Condition                                     | Body                                |
| ------ | --------------------------------------------- | ----------------------------------- |
| `400`  | Malformed URL, malformed JSON, aborted body   | `{"error":"…"}` code                |
| `408`  | Request/body timeout                          | `{"error":"request_timeout"}`       |
| `413`  | Body exceeds `maxBodyBytes`                   | `{"error":"body_too_large"}`        |
| `431`  | Cookie header exceeds `maxHeaderBytes`        | `{"error":"headers_too_large"}`     |
| `500`  | Dispatch failure (details logged server-side) | `{"error":"Internal Server Error"}` |

JSON bodies are parsed strictly against their `Content-Type` — malformed JSON
is a `400`, never silently reshaped. `listen()` rejects on bind errors, and
`close()` drains in-flight requests up to `shutdownTimeoutMs`.

### TLS and HTTP/2 origin (opt-in)

The origin listens on plaintext HTTP/1.1 by default — the edge-terminated
posture (see [Deployment & Production Readiness §6](../../docs/guides/deployment-and-production-readiness.md#6-tls-and-the-edge)).
Pass TLS material and the listener becomes an `http2.createSecureServer`
in `allowHTTP1` mode: ALPN negotiates HTTP/2 with an HTTP/1.1 fallback on
one port, and WebSockets keep riding h1.1 (neither `ws` nor browsers
implement RFC 8441).

```ts
const server = new HTTPServer(dispatcher, {
    tls: {
        key: '/etc/tls/key.pem', // inline PEM or path
        cert: '/etc/tls/cert.pem',
        clientAuth: 'require', // mutual TLS: 'none' | 'request' | 'require'
        maxConcurrentStreams: 128, // bound h2 streams per connection
    },
});
```

Environment-driven alternative (default adapter only, all-or-nothing:
a half-configured pair throws rather than serving plaintext):

```text
NDIGO_TLS_KEY=/etc/tls/key.pem
NDIGO_TLS_CERT=/etc/tls/cert.pem
NDIGO_TLS_CA=                      # optional; blank values count as unset
```

`node:http2` is stable in the supported Node 26 LTS line; it cannot load
only on Node builds compiled without crypto support (rare — distro
hardened builds), in which case the module import fails at startup and
plaintext serving is unavailable. Certificates are read once at bind
time; rotate by restarting the process.

### CSRF Protection

`CSRFRouteHandlerInterceptor` enforces double-submit-cookie validation on mutating
requests (`POST`/`PUT`/`DELETE`/`PATCH`/`QUERY`): the `X-CSRF-Token` header
(or `csrf_token` body field) must match the `__Host-ndigo-csrf` cookie,
compared in constant time. Safe requests mint the cookie when it is absent.

The `__Host-` prefix is the server-side binding: browsers only accept such a
cookie when it is `Secure`, `Path=/`, and has no `Domain` attribute (the
interceptor's defaults), so a sibling subdomain cannot overwrite it — the
cookie-tossing attack that defeats an unprefixed double-submit cookie.
**Trust assumption:** this protection holds only while the prefix and the
`Secure`/`Path=/` attributes are kept. Overriding `cookieName` with a
non-prefixed name gives up the host pinning: any sibling subdomain can then
set the cookie and forge a matching submission — do that only when every
subdomain is trusted. Dropping `Secure`/`Path=/` (or adding a `Domain`)
while keeping the prefix makes browsers reject the cookie, so mutating
requests fail closed. Pair the interceptor with
`NodeSessionRouteHandlerInterceptor` and `AuthRouteGuard` for cookie-authenticated
routes; see the [authentication guide](../../docs/guides/authentication-and-sessions.md#8-csrf-on-auth-mutations).

### Rate limiting

`RateLimitRouteHandlerInterceptor` is **default-on** in the
`NodeAutoConfiguration` handler mapping and enforces `@rateLimit` metadata on
routes (429 + `Retry-After` problem document; routes without metadata are
untouched). Budgets live in the `RATE_LIMITER` entry
(`FixedWindowRateLimiter` by default); override the entry to share budgets
across processes without touching the mapping. Each budget is keyed by
`(windowMs, route pattern, peer)` — window, matched route pattern (else path),
and resolved client address.

The default mapping's interceptor chain is **security headers → feature gate →
rate limit → CORS**, followed by interceptors an app appends
(`mapping.interceptors.push(...)`: session restore, `AuthRouteGuard`, CSRF).
Rate limiting therefore runs before authentication: anonymous calls to a
limited `@authenticated` route consume its `(windowMs, route pattern, peer)`
budget before auth returns `401`, and once exhausted receive `429` before auth
runs. The feature gate runs earlier, so a disabled feature never charges a
budget. See [Rate Limiting](../../docs/guides/rate-limiting.md) for the exact
key composition, shared-store drivers, and ordering trade-offs.

### Security headers and CSP

`SecurityHeadersRouteHandlerInterceptor` is prepended to the default mapping
and applies Helmet's headers — including CSP with `connect-src 'self'` — to
every response. Replace that entry (`splice(0, 1, ...)`) to customize it. The
additive `connectSrc` option merges extra `connect-src` sources into the policy
Helmet emitted: a static array, a `Promise`, or a per-route resolver
(`(route) => sources | Promise<sources>`). Tokens are deduplicated, the rest of
the policy is preserved, and sources are ignored when CSP is disabled.

```ts
import { SecurityHeadersRouteHandlerInterceptor } from '@ndigo/platform-node';

// Replace the default interceptor at index 0 (do not push a second one).
mapping.interceptors.splice(
    0,
    1,
    new SecurityHeadersRouteHandlerInterceptor({
        connectSrc: async (route) => (route.path.startsWith('/auth/oidc') ? ['https://accounts.example.com'] : []),
    })
);
```

For browser OIDC flows, resolve the provider origins (issuer, configured JWKS,
and every cross-origin endpoint advertised by discovery) with
`resolveOidcConnectSources` from `@ndigo/auth-client` and pass the result as
`connectSrc` once at boot:

```ts
import { resolveOidcConnectSources } from '@ndigo/auth-client';
import { SecurityHeadersRouteHandlerInterceptor } from '@ndigo/platform-node';

const connectSrc = await resolveOidcConnectSources({
    issuer: 'https://accounts.example.com',
    clientId: 'my-app',
    redirectUri: 'https://app.example.com/auth/oidc/callback',
    discovery: true,
});

mapping.interceptors.splice(0, 1, new SecurityHeadersRouteHandlerInterceptor({ connectSrc }));
```

CSP `connect-src` defaults to `'self'`; keep bare `ws:`/`wss:` out and name
socket hosts explicitly. Disable individual headers deliberately (`false` per
header), not with a blanket `enabled: false`. See
[Security Hardening §2](../../docs/guides/security-hardening.md#2-security-headers-and-csp).

### Controller Example

```typescript
import { requestMapping, getMapping, postMapping, parameters } from '@ndigo/dispatcher';
import { pathVariable, queryValue, headerValue, bodyValue, cookieValue, requestSessionValue } from '@ndigo/dispatcher';

@requestMapping('/users')
class UserController {
    @getMapping('/:id')
    @parameters({
        id: pathVariable('id'),
        include: queryValue('include'),
        authHeader: headerValue('authorization'),
    })
    getUser(id: string, include: string, authHeader: string) {
        return { id, include, authHeader };
    }

    @postMapping('/')
    @parameters({
        name: bodyValue('name'),
        sessionId: cookieValue('sessionId'),
        userId: requestSessionValue('userId'),
    })
    createUser(name: string, sessionId: string, userId: string) {
        return { name, sessionId, userId };
    }
}
```

### View targets

Rendering writes to a `ViewTarget`, and a `ViewTargeter` chooses which one per
render pass. Node's destination is per-request, so `NodeAutoConfiguration`
installs exactly one targeter:

```ts
import { ResponseViewTargeter } from '@ndigo/platform-node';

// registered automatically as the `viewTargeter` entry
const targeter = new ResponseViewTargeter(); // → new HTTPResponseViewTarget(getNodeResponse(route))
```

That is the pre-targeter behavior expressed as a one-entry chain, so
`ModelAndView('page')` still becomes an HTTP response with no app configuration.
Precedence is unchanged and strict: an explicit `ModelAndView.viewTarget` (or a
route `viewTarget` attribute) wins over the chain, which lets tests and
streaming transports redirect selected renders without forking the dispatcher.

`ResponseEntity`, producing views (`renderTo`), plain JSON returns, and a
`ModelAndView` with neither a view nor a name are complete documents written
before the shared pipeline — they never construct a target. Their response
writer suppresses bodies for `204`/`304`/`1xx` results and `HEAD` requests
(closing a streamed body instead of consuming it); pair it with `conditionalGet`
from `@ndigo/view` for dynamic ETag/304 caching. See
[View Targeting](../../docs/guides/view-targeting.md) for targeting on Node.

### Static files

`StaticController` maps `GET`/`HEAD` on `/static/{*file}` from `STATIC_DIR` or
`./public`. `StaticFileView` mounts files on any route; `mountPath` strips the
route prefix so an arbitrary directory can be served at a custom prefix without
a path shim:

```ts
import { resolve } from 'node:path';
import { StaticController, StaticFileView } from '@ndigo/platform-node';

new StaticController(resolve('dist'), {
    cacheControl: 'public, max-age=3600', // null omits the header
    indexNames: ['index.html'],
    listDirectories: false,
    spaFallback: true, // { includeFileExtensions: true } to rewrite dotted paths
    maxFileSizeBytes: 0, // 0 = unlimited
    serveDotfiles: false, // .well-known is always exempt
    mimeTypes: { '.map': 'application/json' },
});

new StaticFileView(resolve('downloads'), { mountPath: '/downloads' });
```

`StaticFileView.render` writes the Node response directly, so its target
argument is optional. Direct controllers can call
`new StaticResourceHandler(base).handle(route, file)` with the dispatcher's
real route to keep problem `instance` paths accurate. `StaticResourceResolver`
exposes the same resolution without HTTP (`resolve(path, options)` returns an
`ok`/`forbidden`/`not-found`/`internal-error` result).

Static HTTP semantics:

- **Methods:** `StaticController` answers `GET`/`HEAD` (HEAD is implicit on the
  GET mapping); other methods on the path are rejected by the dispatcher with
  `405` and `Allow: GET`.
  `OPTIONS` is dispatched for CORS preflight (a preflight interceptor answers
  `204`); if nothing finalizes it, an unmatched `OPTIONS` returns `404`.
  Direct `StaticResourceHandler.handle()` calls return `405` for every
  non-`GET`/`HEAD` method, including `OPTIONS`.
- **MIME allowlist:** `.html`, `.htm`, `.css`, `.js`, `.mjs`, `.json`, `.png`,
  `.jpg`, `.jpeg`, `.gif`, `.svg`, `.ico`, `.webp`, `.woff`, `.woff2`, `.ttf`,
  `.txt`, `.xml`, `.pdf`, `.wasm`. Unknown extensions → `403`. Add or override
  types with `mimeTypes` (keys case-insensitive, leading dot optional); `.map`,
  `.md`, and `.webmanifest` are excluded by default — drop sourcemaps from the
  deployed directory or opt in explicitly.
- **Cache and validators:** default `Cache-Control: public, max-age=3600`;
  strong ETag `"<hex size>-<hex mtime>"` per encoding and `Last-Modified`;
  `If-None-Match` wins over `If-Modified-Since` → `304`. Ranges: single
  `bytes=` → `206`, unsatisfiable → `416`, malformed/multi-range → `200`.
  `If-Range` uses strong ETag comparison (weak tags are ignored → `200`) and
  HTTP-date freshness `mtime <= date` (older dates → `200`).
- **Precompressed:** `<file>.br`/`<file>.gz` twins for `.html`, `.htm`, `.css`,
  `.js`, `.mjs`, `.json`, `.svg`, `.xml`, `.txt` when `Accept-Encoding`
  negotiates (q-values, `br` wins ties); `Vary: Accept-Encoding` is sent.
- **SPA fallback:** a missing path on an HTML-accepting `GET`/`HEAD` (no
  `Accept` or `*/*` qualifies; `application/json` does not) serves the base
  index and extends `Vary` with `Accept`. Missing paths whose final segment has
  a file extension stay `404` unless
  `spaFallback: { includeFileExtensions: true }`.
- **Directory and path safety:** index files resolve per `indexNames`; listing
  is opt-in and HTML-escaped. Dotfile segments → `403` unless `serveDotfiles`
  (`.well-known` exempt). Paths are never percent-decoded:
  `%2e%2e%2f...` is a literal missing name → `404`, `..%2f...` is a dotfile
  segment → `403`, literal `..` reaching the resolver fails containment →
  `403`; the HTTP URL layer collapses literal dot segments before routing.

See the [static-files guide](../../docs/guides/static-files.md) for the full
semantics, option table, traversal matrix, and examples.

### Server-Sent Events

`ServerSentEventView` streams an async-iterable source as `text/event-stream`
frames. Its optional init carries custom headers, a cancellation signal, and
eager first-pull mode:

```ts
import { ServerSentEventView } from '@ndigo/platform-node';
import { getMapping, parameters, requestSignalValue } from '@ndigo/dispatcher';

declare function streamUpdates(signal: AbortSignal): AsyncIterable<string>;

class EventsController {
    @getMapping('/events')
    @parameters({ signal: requestSignalValue() })
    events(signal: AbortSignal) {
        return new ServerSentEventView(streamUpdates(signal), {
            headers: { 'X-Accel-Buffering': 'no' }, // merged over Content-Type/Cache-Control
            signal,
            eager: true, // pull the first event before committing 200 headers
        });
    }
}
```

- **Headers** — custom headers merge over the SSE defaults (`Content-Type:
  text/event-stream; charset=utf-8`, `Cache-Control: no-cache`) with
  case-insensitive override; no `getNodeResponse(route)` call is needed.
- **Cancellation** — client disconnect aborts the request signal (and the view
  also listens for the response `close` event); the view aborts its internal
  signal, cancels the source iterator, and ends the stream promptly. Bind
  `requestSignalValue()` and pass it to your source so in-flight provider work
  stops too.
- **Eager first event** — with `eager: true` the first event is pulled and
  encoded before headers are committed, so a source that fails immediately
  rejects `renderTo` and becomes a non-200 problem document (use a
  client-classified error such as `ApplicationError` with `502 Bad Gateway` for
  upstream failures). Without it, headers flush immediately and the first event
  is pulled lazily (the right default for long-lived push streams).

### Custom Configuration

Use `configureNodeArgumentResolvers()` to register the platform resolver
chain explicitly (auto-configuration does this for you):

```typescript
import { configureNodeArgumentResolvers } from '@ndigo/platform-node';

configureNodeArgumentResolvers(context);
```

### Argument Resolvers

The package provides 9 argument resolvers for binding request data to controller method parameters:

- `QueryValueMethodArgumentResolver`: Binds query parameters from the URL (the dispatcher's platform-independent default, shared with the browser)
- `PathValueMethodArgumentResolver`: Binds path parameters from the route (the dispatcher's platform-independent default, shared with the browser)
- `NodeHeaderValueMethodArgumentResolver`: Binds HTTP headers
- `NodeBodyValueMethodArgumentResolver`: Binds request body data
- `NodeDataBindingMethodArgumentResolver`: Binds a whole source (`body` / `cookie`) into an object
- `NodeRequestPartMethodArgumentResolver`: Binds multipart JSON/text parts
- `NodeMultipartFileMethodArgumentResolver`: Binds multipart file parts
- `NodeCookieValueMethodArgumentResolver`: Binds cookies from the request
- `NodeRequestSessionValueMethodArgumentResolver`: Binds request-session data

### Request scope

Every HTTP dispatch runs inside a request scope (`AsyncLocalStorage`), so code
with no plumbing — woven `MethodInterceptor`s, services, renderers — can read
the dispatching request ambiently:

```ts
import { currentPrincipal, currentRoute, currentNodeRequest } from '@ndigo/platform-node';
```

`currentPrincipal()` reads the session bag the session/identity interceptors
fill before dispatch (`request.session['principal']`), so it resolves only
when such an interceptor runs in the pipeline; an anonymous caller, an
unfilled bag, or anything outside dispatch (startup, timers, standalone
weaving) reads `null` — nothing is fabricated. Advice-side usage and the
ordering/failure policy for durable audit writes are in
[Method Interception & Resilience](../../docs/guides/method-interception-and-resilience.md).

### NodeEnvironment

A Node.js environment implementation that includes `process.env` as the first property source, extending `StandardEnvironment`. Shell-friendly dotted overrides use the `NDIGO_PROP_` prefix with `__` between keypath segments: `NDIGO_PROP_STATIC_FILES__HELP_DIR` maps to `staticFiles.helpDir` (UPPER_SNAKE segments camelize; mixed-case segments stay verbatim). An explicit dotted key wins over an alias. See the [environment guide](../../docs/guides/environment-configuration.md#shell-friendly-env-aliases-ndigo_prop_) for examples; boot also warns when a partial nested object override shadows sibling keys in a lower source.

### NodeAutoConfiguration

Auto-configuration for Node.js-based applications that provisions:

- Argument-value converter registry
- All 9 argument resolvers
- Default handler mapping for metadata-driven dispatch
- The error-resolver chain (400 binding, 401/403 denials, 422 validation,
  500 last-resort)
  :- An `Accept-Language` language resolver (`AcceptHeaderLanguageResolver`,
  default `en-US`), addressable through the `LANGUAGE_RESOLVER` token so
  handlers can reuse the same negotiation the dispatcher runs — the negotiated
  language reaches views, templates, and islands via the route's `language`
  attribute
  :- A `taskScheduler` + `scheduleRegistry` pair: `@scheduled` methods on
  registered entries are auto-discovered and auto-started with zero wiring
  :- A `jobDriver` + `jobQueue` + `jobHandlerRegistry` + `jobRunner` set
  (`@ndigo/jobs`): `@jobHandler` methods are discovered at refresh, and the
  runner starts explicitly (worker processes call `start()`; an unstarted
  runner arms no timer) — see
  [Jobs & Outbox](../../docs/guides/jobs-and-outbox.md)
  :- A `lockDriver` entry (`@ndigo/locks`): the default in-process driver
  coordinates schedulers within one process; register a `RedisLockDriver`
  entry to make `@scheduled({ lock })` arbitrate across nodes — see
  [Distributed Locks](../../docs/guides/distributed-locks.md)
  :- A `flagEvaluator` + `flagContextResolver` pair (`@ndigo/flags`): the
  `@whenFeature` gate is default-on and evaluates through them — the default
  evaluator reads `feature.*` properties live, the default context resolver
  targets the session principal (else the client address); override either
  entry for vendor flagging and tenant/attribute targeting — see
  [Feature Flags](../../docs/guides/feature-flags.md)
  :- A `rateLimiter` entry (`RATE_LIMITER` token) and default-on
  `RateLimitRouteHandlerInterceptor`: `@rateLimit` routes enforce fixed-window
  budgets keyed by `(windowMs, route pattern, peer)`; override the entry to
  share budgets without mutating the mapping — see
  [Rate Limiting](../../docs/guides/rate-limiting.md)
  :- A `conversionService` entry (`CONVERSION_SERVICE` token): the shared
  `ConversionService` (built-in leaf converters plus schema-target DTO
  projection) — resolve with `context.getValue(CONVERSION_SERVICE)` imported
  from `@ndigo/platform-node`; override the entry to register custom
  converters — see [DTO & Conversion](../../docs/guides/dto-conversion.md)
  :- A managed `httpServer` entry (`HTTPServer`, a `SmartLifecycle` entry)
  :- A `socketSessionRegistry` entry (`SocketSessionRegistry`): rooms, path
  broadcast, heartbeat, and backpressure for `@socketMapping` endpoints —
  shared with the managed server's adapter, so any service can push to a
  socket room
  :- An optional `socketRequestAuthenticator` entry: upgrade-time identity for
  sockets, and with it the socket-side `@authenticated`/`@authorized`
  enforcement — see [Socket authentication](#socket-authentication)

Applications that previously relied on no language negotiation now render
with the header-negotiated locale (`en-US` default) — see the
[content and i18n guide](../../docs/guides/i18n-and-content.md).

### WebSockets (`@socketMapping`)

The managed server serves WebSocket endpoints alongside HTTP routes with
the same dispatcher, `@parameters` binding, and Zod validation. The
registry entry auto-joins every session to its endpoint path and offers
broadcast, named rooms, heartbeats, and a slow-consumer guard.

Transport bounds and behavior are env-tunable:

| Env var                              | Default   | Meaning                                                                                   |
| ------------------------------------ | --------- | ----------------------------------------------------------------------------------------- |
| `NDIGO_SOCKET_HEARTBEAT_INTERVAL_MS` | `30000`   | Ping cadence; `0` disables the heartbeat                                                  |
| `NDIGO_SOCKET_IDLE_TIMEOUT_MS`       | `60000`   | Reap sessions silent past this (close `1001`)                                             |
| `NDIGO_SOCKET_MAX_PAYLOAD_BYTES`     | `1048576` | WS frame payload cap (violations close `1009`)                                            |
| `NDIGO_SOCKET_MAX_QUEUED_MESSAGES`   | `1024`    | Inbound queue cap per session (overflow closes `1013`)                                    |
| `NDIGO_SOCKET_MAX_QUEUED_BYTES`      | `4194304` | Inbound byte budget per session (overflow closes `1013`); `0` disables                    |
| `NDIGO_SOCKET_MAX_BUFFERED_BYTES`    | `1048576` | Outbound buffered-bytes watermark (per `onOverflow`); `0` disables                        |
| `NDIGO_SOCKET_ON_OVERFLOW`           | `close`   | Over-watermark policy: `close` (`1013`) or `drop`                                         |
| `NDIGO_SOCKET_ALLOWED_ORIGINS`       | unset     | Comma-separated bare origins for upgrade checks; unset allows any origin (public sockets) |

Programmatic knobs (`NodeHTTPServerAdapter` / `HTTPServer` options):
`backpressure` (1 MiB watermark, `close` `1013` / `drop` / disabled),
`onOverflow` observer (`addOverflowObserver` for post-construction wiring),
`authenticate(sources)` upgrade hook (populates `session.attributes`,
`null` rejects with `1008`), `authenticateTimeoutMs` (milliseconds the hook
may take before the socket closes `1011`; default `10000`), `maxConnections`
(concurrent connections, counted from the accepted upgrade until close;
default `10000`, overflow closes `1013`, `Infinity` disables),
`allowedWebSocketOrigins`, and `socketLimits`.
See the [websockets guide](../../docs/guides/websockets.md) and
[Socket authentication](#socket-authentication).

#### Opt-in cross-node paths and rooms

The default registry remains process-local. Supply an application-owned fanout
transport explicitly; `HTTPServer` does not register it or connect it for you:

```ts
import { RedisConnection } from '@ndigo/redis';
import { RedisSocketFanout } from '@ndigo/redis/pubsub';
import { HTTPServer, NodeSocketSessionRegistry } from '@ndigo/platform-node';

const url = process.env.REDIS_URL!;
const publisher = new RedisConnection({ url });
const fanout = new RedisSocketFanout({
    connection: publisher,
    subscriberUrl: url,
    namespace: 'my-app.production',
});
const registry = new NodeSocketSessionRegistry({ fanout });
const server = new HTTPServer(dispatcher, { socketRegistry: registry });
await publisher.connect();
await fanout.connect();
await registry.connect(); // path + room subscriptions ready before serving
await server.start();
await registry.broadcast('/ws/chat', { event: 'notice' });
await registry.broadcastTo('lobby', new Uint8Array([0, 1, 255]));
```

`dispatcher` is your existing `NodeDispatcher`. The `socketRegistry` option is
for the default adapter only; a custom adapter must receive its registry itself.
Without the explicit option, the managed server resolves the
`socketSessionRegistry` context entry. Either way, services must publish through
the **same** registry used by the adapter. Joins, counts and socket ownership
remain local; only path/room payloads cross nodes. `broadcast` and `broadcastTo`
return `Promise<void>` even in local mode; await them. Configured transport
failure rejects before best-effort local delivery, never falls back silently.

Stop producers and close the server, then await `registry.close()` (unsubscribe
and stop heartbeat), `fanout.close()` (owned subscriber), and
`publisher.close()` before synchronous context shutdown. Ensure later cleanup
runs with `finally` even on failure, including failed startup. The registry does
not own/close the transport. `STOMPBroker({ fanout })` can share it for topics;
await `broker.connect()` before serving and `broker.close()` before transport
shutdown. Each transport permits one consumer per scope. See the
[STOMP & fan-out guide](../../docs/guides/stomp.md#3-cross-node-live-fan-out-opt-in)
for complete composition, failure semantics, Redis limits and deployment policy.

### Socket authentication

HTTP requests get authentication from the interceptor chain: `AuthRouteGuard`
reads the `@authenticated` / `@authorized` metadata that `@ndigo/auth-core`
writes onto the controller class. **Sockets do not run interceptors** — they
are dispatched straight to the handler — so the adapter enforces the same
metadata at dispatch time:

- a `@socketMapping` / `@stompMapping` method (or its controller class)
  marked `@authenticated` requires a principal: the upgrade is closed with
  `1008` when `session.attributes['principal']` is missing or is not an
  object with a `hasRole` method;
- `@authorized('role')` additionally requires every declared role on that
  principal (`1008` otherwise); roles imply authentication, as on the HTTP
  path;
- a socket method without auth metadata behaves exactly as before (a public
  endpoint).

Identity comes from one of two places:

1. the `authenticate(sources)` option (`NodeHTTPServerAdapter` /
   `HTTPServer`) — return the attribute bag to merge into
   `session.attributes`, or `null` to refuse the upgrade with `1008`;
2. an application-context entry named `socketRequestAuthenticator`
   implementing the exported `SocketRequestAuthenticator` interface
   (`authenticate(sources)`, same contract). `HTTPServer` resolves it at
   start, so entry-based applications wire identity declaratively; the
   explicit option wins when both are present.

The returned bag MUST carry `principal` for `@authenticated` /
`@authorized` endpoints — any object with `hasRole(role)` works, and
`@ndigo/auth-core`'s `Principal` satisfies it — and SHOULD carry `user` (a
string id), which the STOMP broker uses for its `/user/*` scope. With no
authenticator configured, sockets accept any client: the explicit
public-endpoint posture.

`apps/05-ndigo-api` is the reference wiring: a `socketRequestAuthenticator` entry
resolves a demo token from `?token=` on the upgrade URL or an
`Authorization: Bearer …` header (through the app's own
`lookupPrincipal`), and `/stomp/chat` is marked `@authenticated` while the
raw `/ws/chat` endpoint stays public as the documented contrast.

### Managed server + graceful shutdown

`HTTPServer` is provisioned by `NodeAutoConfiguration` (not constructed
manually). Start it explicitly and wire signals:

```ts
const context = new ApplicationBuilder([NodeAutoConfiguration, AppConfig]).run();
const server = context.getValue<HTTPServer>('httpServer');
await server.start();
gracefulShutdown(context, { resources: [server] });
```

`context.close()` also stops the server via the lifecycle processor.
`gracefulShutdown` drains the server then closes the context on
`SIGINT`/`SIGTERM`, exiting `0`.

### Build-only boot (`createNodeContext`)

The preset half of `createNodeApplication` — same assembly,
`NodeEnvironment`, config files, builder and `beforeStart` hooks, **no
server lifecycle and no signal teardown**. The caller owns closing the
context; this is what `ndigo inspect` entries are built on:

```ts
const context = await createNodeContext([AppConfiguration]);
const manifest = inspectApplication({ context });
process.stdout.write(JSON.stringify(manifest, null, 2));
context.close();
```

### RFC 9457 error documents

Every 4xx/5xx response is `application/problem+json`: `type`
(`urn:ndigo:*` placeholder), `title`, `status`, `detail`, `instance`, and an
`errors` extension for validation issues. `ProblemDetails`, `ProblemTypes`,
and `writeProblem` are exported for custom errors; extension members ship
through both problem paths with `Cache-Control: no-store` and `Vary: Accept`.
Interceptor denials (`finalizeInterceptorDenial`) follow the same shape and
fold `InterceptorDenial.body` fields into the problem document as members or
extension members, keeping `status` and a known status `title` (plus the
registered `type` on `401`/`403`) framework-owned. A `401` carries
`WWW-Authenticate: Bearer` unless `InterceptorDenial.wwwAuthenticate` supplies
a custom challenge or `null` omits the header for cookie-session routes.

The default error-resolver chain is exported as one factory — replace a
single link without re-declaring the list:

```ts
import { configuration, entry } from '@ndigo/context';
import { MetadataErrorResolver } from '@ndigo/dispatcher';
import { createDefaultErrorResolvers } from '@ndigo/platform-node';

class MyMetadataErrorResolver extends MetadataErrorResolver {}

@configuration
class AppConfiguration {
    @entry()
    errorResolvers() {
        return createDefaultErrorResolvers().map((resolver) =>
            resolver instanceof MetadataErrorResolver ? new MyMetadataErrorResolver() : resolver
        );
    }
}
```

### Cookies

`buildCookie(name, value, options?)` builds a `Set-Cookie` value with the
standard attributes (defaults: `Path=/`, `SameSite=Lax`):

```typescript
import { buildCookie } from '@ndigo/platform-node';

buildCookie('lang', 'fr', { maxAge: 3600 });
// 'lang=fr; Path=/; Max-Age=3600; SameSite=Lax'
```

The name and value are validated (`__Host-`/`__Secure-` prefix rules,
`SameSite=None` requires `Secure`, control characters / `;` / `,` are
rejected), so a request-derived value cannot inject another header line.

`ResponseEntity` headers accept `string[]` for multi-value headers, so one
response can carry several cookies:

```typescript
ResponseEntity.ok(body, {
    'Set-Cookie': [buildCookie('lang', 'fr'), buildCookie('theme', 'dark', { httpOnly: true })],
});
```

### Guides

- [Building a Node API](../../docs/guides/building-a-node-api.md)
- [Request Validation](../../docs/guides/request-validation.md)

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- `createNodeApplication(sources, options)` — boot, bind, and tear down
- `createNodeContext(sources, options)` — boot without binding (the inspect-entry preset)

## Development

```bash
pnpm --filter @ndigo/platform-node build:lib
pnpm --filter @ndigo/platform-node test
```

## See Also

- [@ndigo/dispatcher](../ndigo-dispatcher/README.md) — platform-independent request dispatch this extends
- [@ndigo/boot](../ndigo-boot/README.md) — `ApplicationBuilder` wiring NodeAutoConfiguration

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
