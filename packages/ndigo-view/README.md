# @ndigo/view

> View contracts, view targets, and content-negotiation resolution for Ndigo — the contract layer between controllers and their representations.

View abstractions, view targets, and view resolution for Ndigo — the contract layer between controllers and their representations. `@ndigo/view` defines the view family and the resolution machinery that turns a logical view name into a rendered representation: view contracts (`View`, `AbstractView`, `ProducerView`), serializing views (`JSONView`, `CSVView`, `TextView`, `OctetStreamView`), view targets for fragment rendering, content-negotiation resolvers, and island support for Web Component islands.

## Installation

```bash
pnpm add @ndigo/view
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import {
    ContentNegotiationManager,
    ContentNegotiationViewResolver,
    PathExtensionContentNegotiationStrategy,
    JSONView,
    CSVView,
} from '@ndigo/view';
import { MediaTypes } from '@ndigo/core';

const manager = new ContentNegotiationManager([
    new PathExtensionContentNegotiationStrategy(
        new Map([
            ['json', MediaTypes.APPLICATION_JSON],
            ['csv', MediaTypes.TEXT_CSV],
        ])
    ),
]);
const resolver = new ContentNegotiationViewResolver(manager);
resolver.viewResolvers = [
    { resolveViewName: async (name) => (name === 'report' ? new JSONView() : null) },
    { resolveViewName: async (name) => (name === 'report' ? new CSVView({ records: 'rows' }) : null) },
];
```

The path-extension strategy falls back to the `Accept` header when the path has
no mapped extension, and reports the parsed `Accept` ranges (client priority
order, `q=0` last) so an accepted-but-unservable type (`Accept: application/xml`
against JSON/CSV) makes the resolver throw `NotAcceptableError` (HTTP 406). With
no path extension **and** no `Accept` header the resolver serves the first
candidate, so register the default representation first. A `q=0`-only `Accept`
header is an explicit rejection and answers 406.

## Usage

### Rendering a view directly

```ts
import { JSONView } from '@ndigo/view';

const view = new JSONView();
const result = await view.renderTo({ name: 'Ada', count: 3 }, route);
// result: { status, headers, body }
```

### CSV export

`CSVView` writes a header row plus `\r\n`-terminated rows (RFC 4180 quoting).
`CSVViewInit` is `{ columns?, records?, delimiter?, format? }`:

- `records` names the model attribute holding the record array (otherwise the model is the array).
- `columns` sets the header order; when omitted it is derived from the first record's keys
  (so an empty list without `columns` renders an empty body, while explicit `columns` still render the header).
- `delimiter` defaults to `,`.
- `format(value, column, record)` projects each cell before stringification and escaping.

Without `format`, cells are `String(value ?? '')` — `null`/`undefined` become empty cells and nested
objects become `[object Object]`. Use `format` to flatten or reformat them:

```ts
import { CSVView } from '@ndigo/view';

const view = new CSVView({
    records: 'rows',
    columns: ['title', 'tags'],
    format: (value, column) => (column === 'tags' ? (value as string[]).join('|') : value),
});
const { body } = await view.renderTo({ rows: [{ title: 'Incident 1', tags: ['a', 'b'] }] }, route);
// 'title,tags\r\nIncident 1,a|b'
```

### Conditional GET for dynamic views

`conditionalGet(route, result)` derives a strong SHA-256 ETag from a complete
string or `Uint8Array` body (or takes an explicit `etag` for streams), adds the
`ETag` header, and returns a bodyless `304` when the route's `If-None-Match`
weakly matches (lists, `W/` prefixes, `*`) on a `GET`/`HEAD` `200` response.
Non-matching responses return `status: 200` when the input omitted `status`.
`deriveETag` and `ifNoneMatchMatches` are exported for custom validators.
`ifNoneMatchMatches(header, etag)` accepts a raw `If-None-Match` string, a
`string[]` of header lines, or `null`/`undefined`; it uses RFC 9110 weak
comparison (`W/` ignored on both sides), supports `*`, and splits tags with a
quote-aware scanner (an ETag containing a comma such as `"a,b"` stays one tag,
unlike a naive `split(',')`). Odd-input migration wrappers that previously
joined an array or split commas can pass arrays directly.

`result.headers` are preserved on both the full response and the `304`, so put
validator/cache headers (`Cache-Control`, `Vary`, `ETag`, `Expires`) there.
Headers that describe the representation body belong in
`ConditionalGetOptions.representationHeaders`: they are applied only to the
non-304 response, so an exact `Content-Type` does not leak onto the `304`
(`MediaType.toString()` uses the compact `application/atom+xml;charset=utf-8`
spelling):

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
                headers: { 'Cache-Control': 'no-cache' },
                body: renderAtomFeed(model),
            },
            {
                representationHeaders: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
            }
        );
    }
}
```

### Conditional JSON responses

A plain JSON handler return is serialized directly by the Node dispatcher and
has no view or validators. Return a `ModelAndView` with `ConditionalJSONView`
to add ETag/304 handling without adding a `route` parameter:

```ts
import { ConditionalJSONView } from '@ndigo/view';
import { PathRoute, REQUEST_HEADERS_ATTRIBUTE } from '@ndigo/router';

const view = new ConditionalJSONView({
    cacheControl: 'public, max-age=0, must-revalidate',
    contentType: 'application/json; charset=utf-8',
});
const route = new PathRoute('/items');
route.attributes[REQUEST_HEADERS_ATTRIBUTE] = { 'if-none-match': '"stale"' };
const result = await view.renderTo({ items: [] }, route);
console.log(result.status); // 200
```

`ConditionalJSONView` serializes `JSON.stringify(model ?? null)`, sets
`Cache-Control` (and optional `Vary`) on both the `200` and the `304`, and
accepts an optional `scope` (use a stable `principal.id`) mixed into the ETag so
validators never cross principals. `contentType` is applied only to the full
response. Put `ModelAndView` around it in a handler:

```ts
return new ModelAndView(new ConditionalJSONView({ cacheControl: 'no-cache' }), data);
```

Use `private, max-age=0, must-revalidate` plus `vary: 'Cookie'` and `scope` for
authenticated reads; avoid `no-store` when validator reuse is desired. See
[Views & Content Negotiation](../../docs/guides/views-and-content-negotiation.md#conditional-json-handlers)
for public/private recipes, HEAD behavior, and no-store trade-offs.

### Choosing where a view lands

A `ViewTarget` is the destination; a `ViewTargeter` chooses it per render pass.
Targeters are ordered and the first non-`null` answer wins:

```ts
import { FixedViewTargeter, ViewTargeterComposite, likeViewTarget } from '@ndigo/view';
import { PathRoute } from '@ndigo/router';

const home = { prepare: () => {}, commit: () => {}, clear: () => {} };
const chain = new ViewTargeterComposite([
    new FixedViewTargeter(home), // tests / single-surface apps
]);
const target = await chain.resolveViewTarget({
    route: new PathRoute('/'),
    viewName: 'home',
    view: null,
    model: null,
    language: 'en',
});
```

The dispatcher consults, in order: `ModelAndView.viewTarget`, a route
`viewTarget` attribute, the `viewTargeters` chain, then the registered
`VIEW_TARGET`. Use `likeViewTarget(value)` to validate a runtime-supplied
candidate — it checks the `prepare`/`commit`/`clear` shape, not a class.

### Capturing output as a string

`StringViewTarget` accumulates committed text, so a fragment view can render
to a string without a DOM:

```ts
import { IslandView, StringViewTarget } from '@ndigo/view';
import { PathRoute } from '@ndigo/router';

const target = new StringViewTarget();
await new IslandView('todo-app').render({ items: [] }, new PathRoute('/'), target);

console.log(target.value); // '<todo-app data-ndigo-island …></todo-app>'
```

Non-string output throws: use a DOM or HTTP target for element-producing
views.

### Performance

Candidate aggregation is cached per (view name, language) — the `Promise.all` over delegate resolvers runs once per name, not per request. Only the media type selection reads the current request. To extend a name that a `ContentNegotiationViewResolver` already serves, call `resolver.addViewResolver(nextResolver)`: it appends the delegate and clears the candidate cache so the new representation participates on the next resolution.

Resolvers can declare the names they own through `viewNames` (strings or `RegExp` patterns); the dispatcher checks the top-level chain for duplicates at startup and on resolution and throws `DuplicateViewNameError` naming the conflicting resolvers. A resolver that claims a view that then fails to render in a multi-resolver chain is reported as a `ViewRenderError` naming that resolver. See the [Views & Content Negotiation](../../docs/guides/views-and-content-negotiation.md) guide for the collision workflow.

### Islands on the client

Client code that reads or writes island markers should import the
`@ndigo/view/islands` subpath instead of the package root: it pulls only the
pure marker helpers (no view resolvers or context wiring), so a browser bundle
shares the exact serialization and parse the server uses.

```ts
import { isValidCustomElementName, parseModel, serializeModel } from '@ndigo/view/islands';

const marker = document.querySelector('[data-ndigo-island]');
const model = parseModel(marker?.getAttribute('data-ndigo-model') ?? undefined);

const attribute = serializeModel({ items: [] }); // HTML-escaped JSON for data-ndigo-model
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **View contracts** — `View`, `AbstractView`, `ProducerView` (a render produces `{ status, headers, body }`)
- **Serializing views** — `AbstractSerializingView` family: `JSONView`, `CSVView` (`columns`, `records`, `delimiter`, and a `format` cell-projection hook), `TextView`, `OctetStreamView`
- **Conditional GET** — `conditionalGet` (validator/cache headers on both responses, `representationHeaders` for 200-only body headers), `ConditionalJSONView` for JSON responses with optional per-principal ETag scope, `deriveETag`, `ifNoneMatchMatches` for dynamic documents
- **View targets** — `ViewTarget` abstraction for fragment rendering (DOM, HTTP response, `StringViewTarget` string capture)
- **View targeting** — `ViewTargeter` contract, ordered `ViewTargeterComposite`, `FixedViewTargeter`, `likeViewTarget`
- **Resolution** — `ContentNegotiationManager` + strategies, `ContentNegotiationViewResolver` (with `addViewResolver` to extend cached names), path-based resolvers with per-name caching, `IslandViewResolver`/`IslandView`
- **Island first paint** — `IslandView` accepts trusted `shadowHtml` (author/design-system markup, never user input) rendered as a Declarative Shadow DOM `<template shadowrootmode="open">`, so the first paint shows real content before any script runs
- **Browser-safe islands** — the `@ndigo/view/islands` entry exports `serializeModel`, `parseModel`, `isValidCustomElementName`, and `customElementNamePattern` without the view graph

## Development

```bash
pnpm --filter @ndigo/view build:lib
pnpm --filter @ndigo/view test
```

## See Also

- [@ndigo/view-ejs](../ndigo-view-ejs/README.md) — the EJS technology
- [@ndigo/view-webcomponent](../ndigo-view-webcomponent/README.md) — Web Component views
- [@ndigo/dispatcher](../ndigo-dispatcher/README.md) — dispatches and renders ModelAndView results

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
