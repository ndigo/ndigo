# @ndigo/view-ejs

> Isomorphic server-side EJS template rendering for Ndigo — runs identically in Node and browser/jsdom with no platform I/O.

`@ndigo/view-ejs` renders EJS templates into Ndigo views. It is isomorphic — the engine runs identically in Node and in a browser/jsdom test environment; file resolution is delegated to an injected `ResourceLoader`, keeping the package free of platform I/O.

## Installation

```bash
pnpm add @ndigo/view-ejs
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { EJSViewResolver } from '@ndigo/view-ejs';

const resolver = new EJSViewResolver({
    prefix: 'views/',
    suffix: '.html',
});

const view = await resolver.resolveViewName('home', 'en'); // views/home.html
```

## Usage

### Rendering a document directly

```ts
import { EJSView } from '@ndigo/view-ejs';

const view = new EJSView('views/home.html', {
    loader: myResourceLoader, // or set the view's application context
});
const result = await view.renderTo({ name: 'Ndigo' }, route); // RenderResult
```

### Template helpers

Every render merges a helper bag over the model (helpers win on a name
collision). The locale is the request's negotiated language
(`route.attributes` `LANGUAGE_ATTRIBUTE`), normalized with a fallback to
`en-US`; the same locale drives `t` and every `format*` helper.

| Helper               | Signature                                                                                           | Returns                                             |
| :------------------- | :-------------------------------------------------------------------------------------------------- | :-------------------------------------------------- |
| `locale`             | `string`                                                                                            | The negotiated BCP 47 locale, e.g. `en-US`.         |
| `t`                  | `(key: string, params?: MessageParams) => Promise<string>`                                          | The localized message, or the key when none exists. |
| `formatDate`         | `(value: Date \| string \| number, options?: DateTimeFormatOptions) => string`                      | `Intl.DateTimeFormat` output.                       |
| `formatNumber`       | `(value: number, options?: NumberFormatOptions) => string`                                          | `Intl.NumberFormat` output.                         |
| `formatRelativeTime` | `(value: number, unit: Intl.RelativeTimeFormatUnit, options?: RelativeTimeFormatOptions) => string` | `Intl.RelativeTimeFormat` output (negative = past). |
| `formatList`         | `(values: readonly string[], options?: ListFormatOptions) => string`                                | `Intl.ListFormat` output.                           |

Templates compile in async mode: `t` returns a promise, so await it
(`<%= await t('title') %>`) — a bare `t(…)` renders as `[object Promise]`.

```html
<time datetime="<%= incident.startedAt %>"> <%= formatDate(incident.startedAt, { dateStyle: 'medium' }) %> </time>
<p>
    <%= formatRelativeTime(-2, 'day') %> · <%= formatList(['open', 'urgent']) %> · <%= formatNumber(price, { style:
    'currency', currency: 'EUR' }) %>
</p>
<h1><%= await t('dashboard.title', { values: { user: principal.name } }) %></h1>
```

The `format*` helpers pass the standard `Intl` options objects
(`DateTimeFormatOptions`, `NumberFormatOptions`, `RelativeTimeFormatOptions`,
`ListFormatOptions` from `@ndigo/core`) straight through, so style, time zone,
currency, and unit overrides work as they do in `Intl`.

### Caching semantics

Path-backed views load their template source once and keep rendering it for the view's lifetime (views are cached per name by the resolver), and the engine compiles each source at most once. Template edits on disk therefore take effect on restart — the tradeoff that buys a filesystem read and a template compile off the render path.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **`EJSView`** — a producer view that renders an EJS template into a fragment `ViewTarget` (islands, client-side DOM) or a whole document (servlet-style SSR), per the `ProducerView` contract
- **`EJSTemplateEngine`** — compiles templates once per source string and reuses the compiled function; renders at ~1µs after the first pass
- **`EJSViewResolver`** — path-based resolver mapping logical names through a prefix/suffix (e.g. `views/` + name + `.html`), with an explicit `viewNames` allow-list (constructor option or property). A name whose template the loader cannot find resolves to `null`, so a composed resolver chain falls through instead of shadowing later resolvers; view names are one flat namespace across technologies, so give each representation distinct names. Declared `viewNames` are checked against the rest of the dispatcher chain at boot/inspect and on resolution (`DuplicateViewNameError`), and a render failure in a multi-resolver chain names the claiming resolver in `ViewRenderError`

## Development

```bash
pnpm --filter @ndigo/view-ejs build:lib
pnpm --filter @ndigo/view-ejs test
```

## See Also

- [@ndigo/view](../ndigo-view/README.md) — view contracts, view targets, and content negotiation
- [apps/07-ndigo-island](../../apps/07-ndigo-island/README.md) — EJS shell + island hydration demo

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
