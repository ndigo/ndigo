# Views & Content Negotiation

A controller returns a result; a **view** turns that result into bytes. Ndigo
keeps the two separate: handlers name a logical view or return a view instance,
and the platform's view resolver chain chooses the representation. That is how
one handler serves JSON to an API client and CSV to a browser without branching
on `Accept`.

This guide covers the view contract, the built-in view family, view targets,
content negotiation, the resolver chain, and the EJS/Web Component
technologies.

**Use for:** turning handler results into bytes, content negotiation, and view resolver chains.

**Not for:** where output lands ([View Targeting](view-targeting.md)) or view-engine internals ([Custom View Engines](custom-view-engines.md)).

**Audience:** Node and browser application developers · **Prerequisites:** Guides [Building a Node API](building-a-node-api.md) and [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views), [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic)

## What you'll learn

- Implement the `View` / `ProducerView` contract.
- Use `ModelAndView`, view names, and direct view instances.
- Choose among JSON, CSV, text, octet-stream, conditional JSON, and streaming views.
- Add ETag/304 caching to JSON handlers, including per-principal policies.
- Negotiate a representation from the path extension or `Accept` header.
- Compose view resolvers for EJS, Web Components, and islands.
- Apply view targets and themes.
- See where a render lands, and follow it into [View Targeting](view-targeting.md) for the strategy.

## 1. The view contract

A view receives the model and the current route and returns a complete render
result:

```ts
import type { RenderResult, View } from '@ndigo/view';

class HealthView implements View {
    async renderTo(model: unknown, route: Route): Promise<RenderResult> {
        return {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'ok', path: route.path }),
        };
    }
}
```

`RenderResult` is `{ status, headers, body }`. The body may be a complete
document string, raw bytes (`Uint8Array`), or an async iterable stream;
streaming is optional. `ProducerView` is the whole-document contract (every
serializing view implements it) — use an async iterable body when you need
progressive output such as SSE, file downloads, or streamed rendering. The
dispatcher renders the returned view after the handler resolves; the platform
adapter writes the result.

### Request headers in a view

Read request headers from the route with `getRequestHeaders(route)` or
`getRequestHeader(route, 'If-None-Match')` from `@ndigo/router` — no Node
platform import is needed, so the view stays portable. The Node adapter and
`MockHTTP` populate `route.attributes[REQUEST_HEADERS_ATTRIBUTE]`; browser routes
carry no request headers unless an interceptor sets that attribute.

```ts
import { getRequestHeader, type Route } from '@ndigo/router';
import type { ProducerView, RenderResult } from '@ndigo/view';

class AtomFeedView implements ProducerView {
    async renderTo(model: unknown, route: Route): Promise<RenderResult> {
        const accept = getRequestHeader(route, 'Accept');
        const ifNoneMatch = getRequestHeader(route, 'If-None-Match');
        // ...build the feed document, using accept and ifNoneMatch as needed.
        return { body: String(model ?? ''), headers: { 'Content-Type': 'application/atom+xml; charset=utf-8' } };
    }
}
```

A hand-built `PathRoute` in a unit test has no headers until you attach them, so
unit tests that exercise `If-None-Match`, `Accept`, or a custom header populate
`REQUEST_HEADERS_ATTRIBUTE` with a lower-cased Node-style record before calling
`renderTo`:

```ts
import { PathRoute, REQUEST_HEADERS_ATTRIBUTE } from '@ndigo/router';
import { ConditionalJSONView } from '@ndigo/view';

const route = new PathRoute('/items');
route.method = 'GET';
route.attributes[REQUEST_HEADERS_ATTRIBUTE] = { 'if-none-match': '"stale"' };
const view = new ConditionalJSONView({ cacheControl: 'no-cache' });
const result = await view.renderTo({ items: [] }, route);
console.log(result.status); // 200 — the tag did not match
```

`MockHTTP` and the live Node adapter populate the same attribute; browser
routes have none unless an interceptor sets it.

## 2. Handler returns

Handlers have four return shapes:

| Return                  | Meaning                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| `ModelAndView`          | A view name or `View` instance plus model data                                  |
| `ProducerView` instance | Rendered directly (streams/async iterables, SSE)                                |
| Plain value or `string` | Serialized as `application/json` by the Node dispatcher — no view or validators |
| `ResponseEntity`        | Explicit status/headers/body; `>= 400` becomes problem+json                     |

`ModelAndView` is the explicit form for name- and instance-based views:

```ts
import { ModelAndView } from '@ndigo/dispatcher';
import { JSONView } from '@ndigo/view';

return new ModelAndView(new JSONView(), { items });
return new ModelAndView('report', { rows });
```

A `ResponseEntity` adds an explicit status and headers; the platform rewrites a
`>= 400` entity into problem+json ([Errors & Problem Details](errors-and-problem-details.md)).

A plain object return (including `null`/scalar JSON values) is serialized
directly by the Node dispatcher with `Content-Type: application/json`; it never
resolves a view, so it has no ETag/304 support. To add conditional GET to a JSON
endpoint, return a `ModelAndView` carrying a `ConditionalJSONView` (next
section) instead of the bare object.

### Transforming handler results with a route interceptor

`RouteHandlerInterceptor.postHandle` observes the result but returns `void`.
The optional `transformResult(route, handler, result)` hook is the
response-transform phase: it runs after `postHandle` in registration order and
before rendering, receives the raw handler result (a `ModelAndView`, plain JSON
value, producer view, or `ResponseEntity`), and may return a replacement. Return
`undefined` to keep the current result; later hooks see an earlier replacement.
It is asynchronous-capable and errors route through the normal error resolver
chain.

Use one mapping interceptor to wrap every JSON route instead of changing each
handler — for example to add conditional caching to handlers that still return
plain DTO data:

```ts
import { HANDLER_MAPPING, ModelAndView, type RouteHandlerInterceptor } from '@ndigo/dispatcher';
import { isResponseEntity } from '@ndigo/platform-node';
import { ConditionalJSONView, likeProducerView, likeView } from '@ndigo/view';

const conditionalJson: RouteHandlerInterceptor = {
    preHandle: () => true,
    postHandle: () => {},
    completeHandle: () => {},
    transformResult(route, _handler, result) {
        if (route.method !== 'GET' && route.method !== 'HEAD') return undefined;
        if (
            result === null ||
            result === undefined ||
            result instanceof ModelAndView ||
            isResponseEntity(result) ||
            likeView(result) ||
            likeProducerView(result)
        ) {
            return undefined;
        }
        return new ModelAndView(
            new ConditionalJSONView({ cacheControl: 'public, max-age=0, must-revalidate' }),
            result as object
        );
    },
};

const mapping = context.getValue(HANDLER_MAPPING);
mapping.interceptors.push(conditionalJson);
```

Route interceptors run on the HTTP dispatch path only. MCP tool calls invoke the
handler directly, so a transform that wraps a plain result for HTTP caching adds
no schema or transport change to `@toolMapping`; a handler that returns a
`ModelAndView` still delivers its model to MCP.

## 3. The serializing views

`@ndigo/view` ships the representations most APIs need:

| View                  | Media type                 | Notes                                                                    |
| --------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `JSONView`            | `application/json`         | `JSON.stringify` with the route as context                               |
| `ConditionalJSONView` | `application/json`         | JSON with ETag/304, cache headers, and optional per-principal ETag scope |
| `A2UIView`            | `application/a2ui+json`    | Array of A2UI messages for agent-driven surfaces                         |
| `CSVView`             | `text/csv`                 | Records from a model field (`{ records: 'rows' }`)                       |
| `TextView`            | `text/plain`               | Plain string bodies                                                      |
| `OctetStreamView`     | `application/octet-stream` | Binary bodies                                                            |
| `ProducerView`        | caller-defined             | Complete document — string, bytes, or stream                             |

All serializing views implement `ProducerView` and expose their `mediaType`,
which is what negotiation matches against. A view without a media type is a
fallback, not a negotiation candidate. A `ProducerView` body may be a complete
string or `Uint8Array` (buffered) or an async iterable stream (SSE, progressive
rendering); streaming is optional, not a requirement. See
[WebSockets](websockets.md) and [Typed Service Clients & SSE](typed-service-clients-and-sse.md).

### Media types and Content-Type formatting

Use the `MediaTypes.*` constants for common types (`MediaTypes.APPLICATION_JSON`,
`MediaTypes.TEXT_HTML`, `MediaTypes.APPLICATION_ATOM_XML`, …) and
`MediaType.registered(type, subtype, parameters?)` for app-specific types.
`registered` interns a process-lifetime `MediaType` and never returns `null`;
use `MediaType.for(expression)` for untrusted header input because it returns
`null` when the expression is invalid. Add a charset with `withCharset(...)`.

`RenderResult.mediaType` is emitted as `Content-Type` using `toString()`: the
canonical compact form with sorted parameters and no optional whitespace —
`MediaTypes.APPLICATION_ATOM_XML.withCharset('utf-8')` becomes
`application/atom+xml;charset=utf-8`. That is valid HTTP (the space after `;` is
optional), and parameter values keep the case you pass (`utf-8` vs `UTF-8`). If a
client or test expects a specific spelling such as
`application/atom+xml; charset=utf-8`, set `Content-Type` explicitly on
`RenderResult.headers`; an explicit header takes precedence over `mediaType`.
`mediaType.toContentType()` adds a default charset for `text/*` and
`application/json` when none is present.

```ts
import { MediaType, MediaTypes } from '@ndigo/core';

const atom = MediaTypes.APPLICATION_ATOM_XML.withCharset('utf-8');
const custom = MediaType.registered('application', 'vnd.acme+json', { version: '2' });
const parsed = MediaType.for('application/atom+xml'); // nullable — for external values
```

`CSVView` takes its records from a named model field rather than the whole
body: `new ModelAndView('report', { rows: data })` with
`new CSVView({ records: 'rows' })`.

`CSVViewInit`:

| Option      | Default             | Meaning                                                                                                                                          |
| :---------- | :------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| `columns`   | first record's keys | Column order for the header and every row. `records: []` with no `columns` renders an empty body; explicit `columns` still render the header row |
| `records`   | the model itself    | Name of the model attribute holding the record array                                                                                             |
| `delimiter` | `,`                 | Field delimiter                                                                                                                                  |
| `format`    | —                   | `(value, column, record) => unknown` cell projection, called per cell before escaping                                                            |

Without `format`, every cell is `String(value ?? '')`: `null`/`undefined` become
empty cells and a nested object renders as `[object Object]`. Project it:

```ts
const view = new CSVView({
    records: 'rows',
    columns: ['title', 'tags', 'archivedAt'],
    format: (value, column) => {
        if (column === 'tags') return (value as string[]).join('|');
        if (column === 'archivedAt') return value === null ? 'active' : 'archived';
        return value;
    },
});
```

The A2UI representation is plain JSON over the A2UI 1.0 message array
(`createSurface`, `updateComponents`, …). Register
`a2uiViewResolver('report')` beside the JSON resolver and a `.a2ui` request (or
`Accept: application/a2ui+json`) selects it; without that registration the
logical view keeps its JSON representation. A tool result carrying
`ModelAndView('a2ui', messages)` reaches an MCP client as the message array.
See [Agent-Facing Surfaces](agent-facing-surfaces.md) for the
route, resolver registration, and installed-only catalog in context.

Server agents should generate the smallest surface that answers the user:
`A2UIView` is token-optimized, not a full-screen replacement — build a card, a
form, a list, a chart, or a dialog when the agent needs structured input and
the renderer supports it. Use the regular HTML view or a text response when
there is nothing more than a short message or a small unstructured answer
for the sandbox to render.

### TOON (`@ndigo/view-toon`)

TOON (Token-Oriented Object Notation) is a line-oriented encoding of the JSON
data model, tuned for LLM prompts.

| View       | Media type  | Notes                                                                       |
| :--------- | :---------- | :-------------------------------------------------------------------------- |
| `TOONView` | `text/toon` | Tabular/agent payloads as TOON (from `@ndigo/view-toon`, not `@ndigo/view`) |

`TOONView` serializes a model as `text/toon;charset=UTF-8`, and `encodeToon`
renders the same document synchronously for in-process prompt composition — no
view or HTTP involved.

Preference order matters for who gets TOON. Register the JSON resolver
**first**, then `toonViewResolver`: without a negotiable Accept hint the
resolver serves the first candidate, so registration order is what keeps JSON
the default for unopinionated clients. A `.toon` path extension works only if
the application adds `'toon'` to its own extension map — the framework's
wiring registers nothing for it, and it is a provisional media type (not
IANA-registered), so the representation is opt-in per route. The token is
usable today — `MediaTypes.TEXT_TOON` interns, compares, and accepts
`withCharset(...)` — and `@ndigo/view-toon` is the supported way to serve it.

Choose TOON for its design win: uniform arrays of flat objects — one field
header instead of a key repetition per row. It is neutral-to-worse on small
nested objects, so the recommendation is measured: prefer it for agent-facing
or prompt-bound payloads of roughly 2 KB or more of tabular shape, and keep
JSON as the default everywhere else.

## 4. Content negotiation

Negotiation answers "which representation of this logical name?" The Node
platform configures a `ContentNegotiationManager` and a
`ContentNegotiationViewResolver`; the manager consults its strategies in order:

- **Path extension** — `/report.csv` selects `text/csv`; a path with no mapped
  extension falls back to the `Accept` header.
- **Accept header** — q-values and wildcards are parsed; the client's
  preference order wins over resolver registration order. `q=0` ranges are
  "never" and match nothing.
- **Fixed strategy** — a configured default for clients that send nothing.

```ts
import {
    AbstractMappingContentNegotiationStrategy,
    ContentNegotiationManager,
    ContentNegotiationViewResolver,
    PathExtensionContentNegotiationStrategy,
    JSONView,
    CSVView,
} from '@ndigo/view';
import { MediaTypes } from '@ndigo/core';

const extensions = new Map([
    ['json', MediaTypes.APPLICATION_JSON],
    ['csv', MediaTypes.TEXT_CSV],
]);

/** Explicit Accept-header strategy over the same media types (optional). */
class AcceptHeaderStrategy extends AbstractMappingContentNegotiationStrategy {
    constructor() {
        super(extensions);
    }
}

const manager = new ContentNegotiationManager([
    new PathExtensionContentNegotiationStrategy(extensions),
    new AcceptHeaderStrategy(),
]);
const resolver = new ContentNegotiationViewResolver(manager);
resolver.viewResolvers = [
    { resolveViewName: async (name) => (name === 'report' ? new JSONView() : null) },
    { resolveViewName: async (name) => (name === 'report' ? new CSVView({ records: 'rows' }) : null) },
];
```

When candidates exist but none can serve the accepted ranges, the resolver
throws `NotAcceptableError` (HTTP 406). That is deliberately distinct from
"no such view" (404). The path-extension strategy itself reports the parsed
`Accept` ranges (client priority order, `q=0` last) when the path has no mapped
extension, so `Accept: application/xml` on a JSON/CSV view is a 406 even with
only that strategy registered.

**Empty-request fallback.** When the request carries no negotiation input at all
(no mapped path extension and no `Accept` header), no strategy produces media
types and the resolver serves the first candidate — register the default
representation (typically JSON) first. The same fallback applies when `request`
is omitted from `resolveViewName`. A `q=0`-only header is not empty: it is an
explicit rejection and answers 406.

**Path extensions need their own route.** The radix handler mapping resolves the
exact request path, so `/report.csv` is negotiated only when `/report.csv`
itself is mapped (or a pattern matches it):

```ts
@requestMapping('/reports')
class ReportController {
    @getMapping('/release')
    release(): ModelAndView {
        return new ModelAndView('report', { rows });
    }

    @getMapping('/release.json')
    releaseJson(): ModelAndView {
        return new ModelAndView('report', { rows });
    }

    @getMapping('/release.csv')
    releaseCsv(): ModelAndView {
        return new ModelAndView('report', { rows });
    }
}
```

**Route decorators do not stack.** A method carries one route mapping: stacked
decorators (`@getMapping('/a') @getMapping('/b')` on one method) keep only the
last one. Declare one method per route.
`PatternsRouteCondition.fileExtensions` does not make the dispatcher resolve
`/report.csv` to a `/report` mapping.

### Conditional GET for dynamic views

Static files get ETag/304 handling from `StaticResourceHandler`
([Static Files](static-files.md)); dynamic views get the same behavior from
`conditionalGet` in `@ndigo/view`. It derives a strong ETag from a complete
string or `Uint8Array` body (SHA-256), exposes it as `ETag`, compares the
route's `If-None-Match` header with RFC 9110 weak comparison (comma lists,
`W/` prefixes, `*`), and returns a `304` result with an empty body when a
`GET`/`HEAD` request matches a `200` response. A non-304 result normalizes
`status` to `200` when the view omitted it.

**Header split: validators/cache vs representation.** Every header in
`RenderResult.headers` is preserved on both the `200` and the `304` (minus
`Content-Length`), so `RenderResult.headers` is for validator and cache
metadata: `Cache-Control`, `Vary`, `ETag`, `Expires`, `Last-Modified` (an
existing `ETag` is replaced by the computed tag). Headers that describe the
body belong in `ConditionalGetOptions.representationHeaders`: they are merged
into the full response only and never copied onto a `304`. In particular,
`MediaType.toString()` serializes parameters without spaces
(`application/atom+xml;charset=utf-8`); pass
`representationHeaders: { 'Content-Type': 'application/atom+xml; charset=utf-8' }`
when an endpoint's contract needs the spaced exact value. A `Content-Type`
placed directly in `RenderResult.headers` is copied onto the `304` as well —
use `representationHeaders` when it must not be. The `304` carries no
`mediaType`, so the Node writer does not synthesize a `Content-Type` for it.

The helper reads request headers through `getRequestHeader`, so a view needs no
Node imports. A streamed body (`AsyncIterable`) cannot be hashed without
buffering — pass an explicit `etag` in that case, or use `ifNoneMatchMatches`
directly with an application-chosen version tag. `deriveETag` and
`ifNoneMatchMatches` are exported alongside `conditionalGet` for custom
validators.

`ifNoneMatchMatches(header, etag)` accepts the raw header string, a `string[]`
of header lines (joined with `, ` before parsing), or `null`/`undefined`; empty
input returns `false`. It uses RFC 9110 weak comparison (the `W/` prefix is
ignored on both sides), accepts the `*` wildcard, and splits the list with a
quote-aware scanner so an entity tag containing a comma (`"a,b"`) stays one
tag — unlike a naive `header.split(',')`. Custom validators migrating from an
array-accepting helper can pass the array directly; no wrapper is needed.

```ts
import { MediaTypes } from '@ndigo/core';
import { conditionalGet, type ProducerView, type RenderResult } from '@ndigo/view';
import type { Route } from '@ndigo/router';

class AtomFeedView implements ProducerView {
    async renderTo(model: unknown, route: Route): Promise<RenderResult> {
        return conditionalGet(
            route,
            {
                mediaType: MediaTypes.APPLICATION_ATOM_XML.withCharset('utf-8'),
                headers: { 'Cache-Control': 'no-cache', Vary: 'Accept', Expires: '0' },
                body: renderAtomFeed(model),
            },
            {
                representationHeaders: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
            }
        );
    }
}
```

`conditionalGet` only converts matching `GET`/`HEAD` `200` responses to `304`;
other methods and non-`200` results keep their body (and normalized `status`)
and still advertise the ETag. The Node response writer suppresses bodies for
`304`, `204`, `1xx`, and `HEAD` requests (closing a streamed body rather than
consuming it), so a `304` result never sends representation bytes — on the
live server or through `MockHTTP`.

**HEAD matches GET, and revalidates like GET.** A `HEAD` request is served by a
`GET` mapping when no explicit `HEAD` mapping exists (RFC 9110 §9.3.2); an
explicit `HEAD` mapping wins regardless of registration order. Node keeps the
headers and suppresses the body, so `HEAD` with a matching `If-None-Match`
returns a `304` carrying the validators/cache headers, and `HEAD` with no
match returns `200` with the same headers as `GET` and no body.

#### Conditional JSON handlers

For the common case — a handler that returns JSON data — return
`new ModelAndView(new ConditionalJSONView(options), data)` instead of the bare
object. The view serializes with `JSON.stringify(model ?? null)`, derives the
ETag (or a scoped ETag), applies `If-None-Match` handling, and keeps the
handler free of a `route` parameter (which would otherwise join its parameter
list). Public reads use a revalidating public policy:

```ts
import { ModelAndView, getMapping } from '@ndigo/dispatcher';
import { ConditionalJSONView } from '@ndigo/view';

const publicJson = new ConditionalJSONView({
    cacheControl: 'public, max-age=0, must-revalidate',
});

@getMapping('/items')
listItems(): ModelAndView {
    return new ModelAndView(publicJson, { items: this.items() });
}
```

`ConditionalJSONView` options are:

| Option         | Purpose                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `cacheControl` | Required `Cache-Control` value sent on both `200` and `304`.                                                                |
| `vary`         | Optional `Vary` value (for example `Cookie` on authenticated responses).                                                    |
| `scope`        | Optional principal/tenant scope mixed into the ETag, so byte-identical bodies for two principals never share an entity tag. |
| `contentType`  | Optional exact `Content-Type` for the `200` only (never attached to a `304`); defaults to the JSON media type.              |

**Authenticated / per-principal reads.** A private JSON response needs a private
cache policy, a cookie `Vary`, and a stable principal scope — not just an ETag
on the body:

- `Cache-Control: private, max-age=0, must-revalidate` prevents shared caches
  from storing the response while letting each browser revalidate.
- `Vary: Cookie` keeps cached representations separate per session cookie.
- `scope` must be a stable identifier (`principal.id`), not display data such
  as `principal.name`, so an ETag issued to one principal can never validate
  another principal's response even when their bodies are identical.

```ts
import { ModelAndView, getMapping } from '@ndigo/dispatcher';
import { currentPrincipal } from '@ndigo/platform-node';
import { ConditionalJSONView } from '@ndigo/view';

@getMapping('/notifications')
@authenticated // session guard
listNotifications(): ModelAndView {
    const principal = currentPrincipal();
    if (principal === null) throw new Error('authenticated route without a principal');
    return new ModelAndView(
        new ConditionalJSONView({
            cacheControl: 'private, max-age=0, must-revalidate',
            vary: 'Cookie',
            scope: principal.id,
        }),
        this.notifications(principal.id),
    );
}
```

**`no-store` versus validators.** `Cache-Control: no-store` forbids caching the
response at all, so a normal client never keeps the body or ETag for a later
conditional request; the validator machinery still works if a caller sends an
explicit `If-None-Match`, but there is no reuse to save. Use
`private, max-age=0, must-revalidate` (authenticated) or
`public, max-age=0, must-revalidate` (public) when conditional revalidation is
the goal; keep `no-store` for responses that must not be stored (and for
problem/error responses, which already set it). `no-cache` permits storage but
requires revalidation on every reuse; `max-age=0, must-revalidate` is the
explicit equivalent used in these recipes.

**Declare the policy in metadata.** Add
`@apiDocs({ cachePolicy: { etag: true, cacheControl: 'private, max-age=0, must-revalidate', vary: ['Cookie'] } })`
to the handler so `x-ndigo-cachePolicy` in the OpenAPI document and the
`cachePolicy` field on `ndigo inspect` / `ndigo routes --json` route and mapping
rows carry the same policy. The metadata is descriptive — the handler or
response view still writes the real headers — and lets tests and tools verify
the validator/caching contract without a hand-maintained README table.

**MCP handlers.** `@toolMapping` consumes the handler's return value; a
`ModelAndView` returned for HTTP caching still resolves to its model for MCP
tool calls, and a `ResponseEntity` resolves to its body. The handler's DTO
stays plain data, and HTTP gets the conditional JSON representation.

## 5. The resolver chain

A view resolver maps a logical name to a view. The platform composes them:

| Resolver                         | Role                                    |
| -------------------------------- | --------------------------------------- |
| `ImportViewResolver`             | Loads a view module by path (Node)      |
| `NameViewResolver`               | Looks up a view entry by name           |
| `ViewResolverComposite`          | Runs an ordered chain, first match wins |
| `ContentNegotiationViewResolver` | Negotiates among candidate views        |
| `IslandViewResolver`             | Maps a name to an `IslandView`          |

Name resolution is cached per `(name, language)`; only the media-type choice is
per request. Resolvers map/load views — they never register components. A Web
Component's `customElements.define` remains the module's own side effect.

### Registering resolvers: single vs collection

An application configuration registers its chain in one of two entry forms:

- `@entry() viewResolvers(): ViewResolver[]` — the **collection** form, preferred
  when there are multiple resolvers. The dispatcher queries the returned array
  in order: the **first resolver returning a view wins**; `null` passes the
  name on.
- `@entry() viewResolver()` — the **single** form, for one resolver or a
  `ViewResolverComposite` that already wraps the chain.

Two `viewResolver` entries are last-write-wins, so keep the chain in one entry.
If both keys are present the collection wins; do not split resolvers between
the two forms. The namespace is flat across view technologies, so a resolver
that claims a name shadows everything after it.

Path-based resolvers such as `EJSViewResolver` claim **every** name while
their `viewNames` allow-list is `null` — they build a path and only fail at
render time with "EJS template not found". Restrict each resolver to the names
it owns (strings match exactly, `RegExp` entries by `test`):

```ts
@entry()
viewResolvers() {
    const ejs = new EJSViewResolver({ prefix: 'views/', suffix: '.html' });
    ejs.viewNames = ['home', 'board', /^report-/]; // everything else falls through
    return [ejs, new NameViewResolver(), new ReportViewResolver()];
}
```

Adding a page owned by a later resolver means extending the earlier resolver's
allow-list, not just adding the template.

### Duplicate view names

A view name has one owner across the top-level chain. Resolvers that declare
`viewNames` — the path-based resolvers (`EJSViewResolver`,
`WebComponentViewResolver`, `IslandViewResolver`, …) and the single-name
`a2uiViewResolver` / `toonViewResolver` helpers — are compared when the
dispatcher initializes (application boot, `ndigo inspect`) and again when a
name is resolved. If two top-level resolvers claim the same name, the chain
throws `DuplicateViewNameError` naming the view and both resolvers in chain
order; fix it by renaming the view/template or narrowing the earlier resolver's
`viewNames` allow-list. Declared names inside a
`ContentNegotiationViewResolver` or `ViewResolverComposite` count as that one
resolver's claims: multiple delegates claiming a negotiated name are its
representations, not a collision.

Resolvers may claim names dynamically (an un-restricted `EJSViewResolver`
checks the template on disk, a custom resolver checks a set in code). When a
dynamic collision is not statically detectable, the first resolver still wins;
if its view then fails to render in a multi-resolver chain, the dispatcher
wraps the failure in `ViewRenderError` naming the view and the claiming resolver
(for example `EJSViewResolver (resolver #1)`), with the original error as
`cause`. The classic symptom is an EJS template named like a negotiated view
receiving the other representation's model and throwing a template error such as
`ReferenceError: incident is not defined` (HTTP 500): rename the template/view
or narrow the earlier resolver's allow-list so each logical name has one owner.
`ndigo inspect` and application boot fail with the duplicate-name diagnostic
before any request when the claims are declared.

### Extending a negotiated representation

`ContentNegotiationViewResolver` aggregates candidate views from its own
`viewResolvers` delegates once per `(name, language)` pair and caches the
aggregation (bounded FIFO). When candidates exist but none matches the accepted
media types it throws `NotAcceptableError` (406) instead of returning `null`,
and when one matches it returns it immediately. Either way, a resolver placed
after the content-negotiating resolver in the top-level chain never extends
that logical name.

To add a representation for a negotiated name, add a resolver for that name to
the **same** `ContentNegotiationViewResolver`:

```ts
import type { ViewResolver } from '@ndigo/view';

const atomReport: ViewResolver = {
    resolveViewName: async (name) => (name === 'report' ? new AtomReportView() : null),
};

// During composition, alongside the JSON/CSV candidates:
resolver.viewResolvers = [jsonReport, csvReport, atomReport];

// Or later (for example from a capability module): appends the delegate and
// clears the cached candidate aggregation.
resolver.addViewResolver(atomReport);
```

`addViewResolver(...resolvers)` appends delegates and clears the candidate
cache, so names that were already resolved pick up the new representation on
their next resolution. A direct push onto `resolver.viewResolvers` after a name
has been resolved stays cached until the entry is evicted; configure those
before the first resolution. A top-level resolver placed **before** the
content-negotiating resolver can fully own a name, but it cannot add a
representation to a name the negotiated resolver serves.

## 6. EJS, TOON, and Web Components

The view **technology** is separate from the resolver:

- `@ndigo/view-ejs` — server-side EJS templates: `locale`, async `t`, and
  `format*` helpers bound to the request language
  ([Internationalization & Content](i18n-and-content.md)).
- `@ndigo/view-webcomponent` — server-rendered Web Components; the browser
  hydrates them with `@ndigo/signals` ([Signals & Islands](signals-and-islands.md)).
- `@ndigo/view-toon` — the `text/toon` representation and prompt encoder;
  opt-in per route, never a default.
- `IslandView` — server-rendered markup plus a serialized model, hydrated on
  the client; the first paint can carry trusted Declarative Shadow DOM markup.

The same logical name can resolve to an EJS view on Node and a Web Component in
the browser. That is the "same name, resolver picks representation" rule.

## 7. View targets and view targeting

A **view target** is the platform half of rendering: the destination a view
writes its output to. An HTTP response on Node, a DOM element in the browser,
a captured buffer in a test — all go through the same `ViewTarget` interface,
so a view never hard-codes its host. Fragment rendering (a partial inside a
layout, an island inside a page) goes through the target abstraction too.

A **view targeter** is the policy half: an ordered strategy that chooses _which_
target a render pass writes to. Resolvers choose the **representation** (JSON
vs. CSV, EJS vs. Web Component); targeters choose the **destination** (`#app`
vs. `#sidebar`). This section covers the basics; the full strategy — chains,
ordering, safety, and ownership — is
[View Targeting](view-targeting.md).

### 7.0 Where a render lands

A render pass resolves its destination in strict order — the first hit wins:

1. **`ModelAndView.viewTarget`** — an explicit target on the result
   (decentralized: the handler owns the destination).
2. **`route.attributes[VIEW_TARGET_ATTRIBUTE]`** — a target placed on the route
   by middleware or an interceptor.
3. **The `viewTargeters` chain** — first targeter to return a non-`null`
   target; the rest are not consulted.
4. **The fallback** — the platform's registered `VIEW_TARGET`: the `#app` (or
   `root`) target in the browser, the per-request HTTP response on Node.

| Layer                            | Default chain            | Fallback when no targeter matches                      |
| :------------------------------- | :----------------------- | :----------------------------------------------------- |
| `@ndigo/dispatcher`              | `[]` — opt-in            | the registered `VIEW_TARGET`                           |
| Browser (`createWebApplication`) | `[]` — opt-in            | the `#app` (or `root`) target registered by the preset |
| Node (`NodeAutoConfiguration`)   | `[ResponseViewTargeter]` | the per-request `HTTPResponseViewTarget`               |

Steps 1–2 validate their value with `likeViewTarget`, so a stray string can
never reach a selector lookup. "Centralized" (names plus configuration) and
"decentralized" (handler-owned targets and views) are both first-class models;
[View Targeting §1](view-targeting.md) carries the decision table.

### 7.1 The target contract

`ViewTarget` (from `@ndigo/view`) has three methods:

- `prepare(route)` — clear/ready the destination before rendering.
- `commit(output, model, route)` — write the rendered output (type depends on
  the engine: an `HTMLElement`, a string, bytes, …).
- `clear()` — release resources when rendering is done or fails.

`EventBridgeViewTarget` extends it with `setEventMap(...)` so a surface can
forward DOM/surface events back into the application layer. A target that only
renders and never forwards events implements the base interface; one that also
bridges events implements `EventBridgeViewTarget`.

Targets are registered as the `VIEW_TARGET` context token (from
`@ndigo/dispatcher`), which the dispatcher reads as its fallback. The platform
presets (`createNodeApplication` / `createWebApplication`) provision the right
target for the runtime; you only construct one yourself for a custom surface or
a test.

### 7.2 Built-in targets

| Target                      | Package                    | Host                                   | When to use                                                                                                                                    |
| --------------------------- | -------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `HTTPResponseViewTarget`    | `@ndigo/platform-node`     | An HTTP response (`ServerResponse`)    | Server-side rendering: the default on Node; writes status, headers, and body through the response.                                             |
| `DOMElementViewTarget`      | `@ndigo/view-webcomponent` | A DOM element (by id or element ref)   | Browser rendering: the default in the browser; renders into `#app` (or a passed root) and bridges events via `eventMap`.                       |
| `ShadowRootViewTarget`      | `@ndigo/view-webcomponent` | An element's (open) shadow root        | Shadow-DOM rendering: attaches/reuses an open shadow root on a host element and renders into it; throws on a closed shadow root.               |
| `IframeViewTarget`          | `@ndigo/view-webcomponent` | A same-origin `<iframe>`'s document    | Isolated rendering: renders into an iframe's document (empty iframe, `srcdoc`, or same-origin `src`); throws on cross-origin/sandboxed frames. |
| `MemoryViewTarget`          | `@ndigo/test`              | An in-memory capture                   | Tests: captures the last rendered output + model with no real DOM or socket; used by `bootWebApp`/`MockWebClient`.                             |
| `DOMViewTarget` (interface) | `@ndigo/view-webcomponent` | A DOM surface that also bridges events | Implement when a target renders into the DOM **and** forwards surface events.                                                                  |

Constructors:

```ts
// Node — usually provided by the platform; construct manually only for tests/custom hosts
import { HTTPResponseViewTarget } from '@ndigo/platform-node';
const target = new HTTPResponseViewTarget(response);

// Browser — root is an element or an id (with or without '#'); defaults to '#app'
import { DOMElementViewTarget } from '@ndigo/view-webcomponent';
const target = new DOMElementViewTarget(root, { eventMap: { submit: 'form:submit' } });

// Test — captures rendered output for assertions
import { MemoryViewTarget } from '@ndigo/test';
const target = new MemoryViewTarget();
// app.viewTarget.lastRender?.model / .output
```

### 7.3 Custom targets

For a surface the built-ins do not cover (a stream, a non-DOM host, or another
custom destination), implement `ViewTarget` (or `EventBridgeViewTarget`).
Shadow-DOM and iframe surfaces are already covered by `ShadowRootViewTarget` and
`IframeViewTarget` (section 7.2):

```ts
import type { ViewTarget } from '@ndigo/view';
import type { Route } from '@ndigo/router';

class StreamViewTarget implements ViewTarget {
    constructor(private readonly sink: WritableStream) {}
    prepare(_route: Route) {}
    async commit(output: unknown, _model: unknown, _route: Route) {
        if (output instanceof Uint8Array) await this.sink.getWriter().write(output);
    }
    clear() {}
}
```

Register it as the `VIEW_TARGET` token in the context so the dispatcher and views
resolve it the same way they resolve the built-ins:

```ts
context.setValue(VIEW_TARGET, new StreamViewTarget(sink));
```

Guidelines for a custom target:

- `prepare` must be idempotent and safe to call before every render.
- `commit` must handle the output type the engine produces (DOM node, string,
  bytes) and degrade gracefully when it does not match.
- `clear` must not throw; it runs on error paths too.
- Implement `EventBridgeViewTarget` only if the surface emits events that should
  reach the application layer; otherwise the base interface is enough.

### 7.4 Testing with targets

- Use `MemoryViewTarget` (via `bootWebApp`/`MockWebClient`) to assert on rendered
  model/output without a real DOM.
- Give one result its own target with `new ModelAndView('page', model, { viewTarget })`
  when a suite needs a second capture buffer — the explicit target wins over the
  app's chain and fallback, so no test-only configuration is needed. The handler
  signature is unchanged; production code keeps using the app target.
- Use a real `DOMElementViewTarget` in a jsdom suite only when you need to assert
  on actual DOM structure or event bridging.
- On Node, `MockHTTP` exercises the full `HTTPResponseViewTarget` contract
  in-process, including headers, status, and interceptor denials.
- A test that boots an app with `viewTargeters` should assert either the region
  it targets or an explicit result target — a chain that redirects output leaves
  the app's default target empty, which `MockWebClient` reports as "no view was
  rendered".

### 7.5 Themes

A theme name is negotiated per request, the same way language is. The transport
stamps the raw value as `requestedTheme`; the configured `ThemeResolver`
normalizes and chooses a name; the dispatcher writes it to
`route.attributes[THEME_ATTRIBUTE]` before render. Views read that attribute —
never a cookie or header — and serialize it for the shell. Do not bake a theme
name into a template.

[UI Components & Integration § Theme selection](component-integration.md#theme-selection)
covers browser vs server precedence, `themeAttributes`, and
`connectBrowserTheme`.

## 8. Pitfalls

- **A `string` return is a JSON value, not a view name.** Wrap the name in
  `new ModelAndView('name')` to reach the resolver chain.
- **Give negotiation candidates a `mediaType`.** A view without one cannot be
  selected by `Accept`.
- **406 is a representation failure, not a missing route.** Do not catch it and
  return 404.
- **Resolvers are cached per name.** Configure delegate resolvers before the
  first request; adding them later is not seen.
- **Do not register components in a resolver.** `customElements.define` belongs
  to the component module.
- **A 4xx `ResponseEntity` is rewritten to problem+json.** For a custom error
  envelope, use a `ProducerView` ([Errors & Problem Details](errors-and-problem-details.md)).
- **A targeter changes the destination, not the representation.** If a route
  renders the wrong format, fix the resolver chain, not the targeter.
- **A redirecting chain leaves the default target empty.** That is correct — the
  output went elsewhere. Assert the region (or the explicit target), not the
  fallback.
- **Path extensions need their own route.** Register `/report.csv` (or a matching pattern)
  — the extension negotiation picks the representation only after routing.
- **Route decorators do not stack.** `@getMapping('/a') @getMapping('/b')` on one method
  keeps only `/b`; one method per route.

## See also

- [Building a Node API](building-a-node-api.md) — the handler/render loop
- [Building a Browser App](building-a-browser-app.md) — DOM view targets
- [Errors & Problem Details](errors-and-problem-details.md) — 406 and error views
- [Internationalization & Content](i18n-and-content.md) — locale in templates
- [Signals & Islands](signals-and-islands.md) — island hydration
- [UI Components & Integration](component-integration.md) — theme selection and visual application
- [Custom View Engines](custom-view-engines.md) — adding React/Vue or a bespoke renderer
- [View Targeting](view-targeting.md) — the targeting strategy in depth: placement models, chains, ownership
- [`@ndigo/view`](../../packages/ndigo-view/README.md) — the view, targeter, and negotiation surface
- [`@ndigo/view-webcomponent`](../../packages/ndigo-view-webcomponent/README.md) — the selector-backed targeters and DOM targets
- [`@ndigo/platform-node`](../../packages/ndigo-platform-node/README.md) — `ResponseViewTargeter` and the Node render pipeline
