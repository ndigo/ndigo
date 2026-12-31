# View Targeting

A view **target** is where output lands — a DOM element, an HTTP response, a
capture buffer; a view **targeter** is the strategy that chooses it for each
render pass. [Views & Content Negotiation](views-and-content-negotiation.md) covers the target
contract and the dispatcher's precedence. This guide is the strategy in depth:
the two placement models, the ordered targeter chain, the built-in targeters
and their safety rules, how targets are cached and destroyed, and how Node and
the browser differ.

**Use for:** choosing where output lands — DOM element, HTTP response, capture buffer.

**Not for:** the view contract or content negotiation ([Views & Content Negotiation](views-and-content-negotiation.md)).

**Audience:** Browser and Node application developers · **Prerequisites:** [Views & Content Negotiation](views-and-content-negotiation.md) (view targets and the render pipeline) · **Reference app (monorepo only):** [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views) (centralized placement), [apps/01-ndigo-hello](https://github.com/ndigo/ndigo/tree/main/apps/01-ndigo-hello) (decentralized placement)

## What you'll learn

- Choose between centralized and decentralized placement, deliberately.
- Compose an ordered `viewTargeters` chain and predict which entry wins.
- Use the name, route, and attribute targeters safely.
- Configure mounts, event bridging, route attributes, and jsdom tests.
- Fill several regions from one layout route without bypassing guards.
- Know how targets are cached, evicted, and destroyed.
- Rely on the platform defaults — and replace them when needed.

## 1. Two placement models

Both models are first-class. Pick per result, not per app.

**Decentralized** — the handler (or the view) owns the destination:

```ts
// controller
const view = new WebComponentView('hello-app');
return new ModelAndView(view, { message: 'Hello, World!' });
// placement: the registered VIEW_TARGET, or an explicit result target:
// return new ModelAndView(view, model, { viewTarget });
```

**Centralized** — the handler names the result; configuration decides the
destination:

```ts
// controller
return new ModelAndView('footer', model);
```

```ts
// configuration
@entry() viewTargeters() {
    return [new NameViewTargeter({ footer: '#site-footer' })];
}
```

|                              | Decentralized                          | Centralized                                 |
| :--------------------------- | :------------------------------------- | :------------------------------------------ |
| **Controller knows**         | view type / surface                    | a logical name                              |
| **Placement lives in**       | the handler (or the view)              | configuration                               |
| **Change a layout**          | edit handlers                          | edit one configuration entry                |
| **First-read clarity**       | high — everything is local             | lower — follow the name                     |
| **Consistency across teams** | depends on discipline                  | enforced by the chain                       |
| **One-off layouts**          | natural                                | awkward — a chain entry for one route       |
| **Tests**                    | trivial — inject `MemoryViewTarget`    | need the configured chain or the fallback   |
| **Node/browser parity**      | view classes differ per platform       | same name, resolver picks the platform view |
| **Failure mode**             | compile-time (missing constructor arg) | runtime (declines to fallback)              |

Decision guide:

- **Centralized** when the destination is part of the app's _structure_ —
  regions, layouts, shells, dashboards. The handler should not know the DOM.
- **Decentralized** when the destination is intrinsic to the _result_ — a
  stream, an iframe created for that render, a captured test buffer — or when a
  view genuinely owns a sub-layout it composes itself.
- **Mixed** is expected: centralized region selection at the top, decentralized
  composition inside a region.

The pipeline makes the decentralized choice cheap rather than merely possible:
a realized view skips the resolver chain, and an explicit target skips the
targeter chain. Supporting both models must not tax the other — see §9 for the
Node fast paths that guarantee it.

Reference demos: [apps/01-ndigo-hello](https://github.com/ndigo/ndigo/tree/main/apps/01-ndigo-hello)
is deliberately decentralized (one handler, one registered target, no chains);
[apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views)
is centralized (three named regions plus a route-selected sidebar).

## 2. The targeter contract

`ViewTargeter` (from `@ndigo/view`) mirrors `ViewResolver`: it receives one
render pass and returns a target, or `null` to decline.

- `resolveViewTarget(context)` — choose the destination for this render.
  Returning `null` or `undefined` hands the decision to the next entry.

The dispatcher assembles the context per render pass:

| Field      | Meaning                                            |
| :--------- | :------------------------------------------------- |
| `route`    | the route being rendered                           |
| `viewName` | the logical view name, when the result carried one |
| `view`     | the resolved view instance                         |
| `model`    | the model passed to the view                       |
| `language` | the negotiated language                            |

Supporting pieces in `@ndigo/view`:

- **`ViewTargeterComposite`** — an ordered chain. The first non-`null` target
  wins and later targeters are not consulted; `await` normalizes sync and async
  targeters alike.
- **`FixedViewTargeter`** — always returns the same target. For tests and
  single-surface apps, not as a platform default: the registered `VIEW_TARGET`
  already plays the fallback role.
- **`likeViewTarget`** — the structural guard (`prepare` / `commit` / `clear`)
  the dispatcher uses to validate runtime-supplied targets.

```ts
import { FixedViewTargeter, ViewTargeterComposite } from '@ndigo/view';

const chain = new ViewTargeterComposite([new FixedViewTargeter(captureTarget)]);
```

`null` means **decline**, exactly like `ViewResolver.resolveViewName` — not
"render nowhere". A targeter that cannot decide is expected to say so.

## 3. Precedence and validation

A render pass resolves its destination in strict order — the first hit wins and
later steps are not consulted:

1. **`ModelAndView.viewTarget`** — an explicit target on the result. This is
   the decentralized path: the handler owns the destination.
2. **`route.attributes[VIEW_TARGET_ATTRIBUTE]`** — a target placed on the route
   by middleware or an interceptor, for per-dispatch decisions.
3. **The `viewTargeters` chain** — ordered, first non-`null` target wins.
4. **`getFallbackViewTarget(route)`** — the platform fallback: the registered
   `VIEW_TARGET` in the browser, a per-request response target on Node.

Steps 1–2 validate their value with `likeViewTarget`; a non-target value (the
dangerous near-miss is a selector string) is ignored and logged at debug rather
than failing the render. Step 3 does not allocate its context and does not run
at all when the chain is empty, so an app with no targeters pays nothing per
render. The fallback keeps its pre-targeter meaning exactly.

## 4. The built-in targeters

`@ndigo/view-webcomponent` ships three targeters over one selector engine
(`SelectorViewTargeter`):

| Targeter                | Chooses by                                   | Typical use                                                |
| :---------------------- | :------------------------------------------- | :--------------------------------------------------------- |
| `NameViewTargeter`      | the logical view name                        | named regions: `shell` → `#app`, `footer` → `#site-footer` |
| `RouteViewTargeter`     | the route path against URL-glob patterns     | page-level layout: `report/**` → `#sidebar`                |
| `AttributeViewTargeter` | a route attribute (default key `viewTarget`) | one route redirecting output without a code change         |

```ts
@entry()
viewTargeters() {
    return [
        // 1. named regions — the name is a lookup key, never selector text
        new NameViewTargeter({ shell: '#app', footer: '#site-footer' }),
        // 2. page layout — slash-less paths, matched in declaration order
        new RouteViewTargeter({ 'report/**': '#sidebar', '**': '#app' }),
    ];
}
```

Patterns match the router's slash-less `route.path` (`new
PathRoute('/report/q3').path` is `'report/q3'`; root is `''`), so write
`report/**` rather than `/report/**` and use `**` for a catch-all. The chain is
**ordered and first-match-wins**: put the most specific entry first; the generic
catch-all, if any, last. Neither targeter knows about the other, so a layout
change is a one-line edit in configuration, not a controller change.

Guidelines:

- **The map form is the safe form.** `NameViewTargeter({ footer: '#site-footer' })`
  treats the view name as a key; an unmapped name declines. The function form
  (`NameViewTargeter(idSelector)` for the `view "hello"` → `#hello` convention)
  must escape request-derived values — `idSelector` uses `CSS.escape`.
- **Selectors must come from static configuration.** A selector derived from
  request data must be escaped (`CSS.escape`) before interpolation; a malformed
  selector is caught, logged at debug, and declined rather than failing the
  render.
- **A missing or detached element declines.** The chain falls through to the
  next targeter (or the fallback), so an unrendered region never breaks routing.
  `isConnected` is checked when the target is created.
- **Targeters select destination, not representation.** Do not encode
  negotiation logic in a targeter; that is a resolver's job ([Views & Content Negotiation](views-and-content-negotiation.md) §4).
- **Mounts:** all three accept `{ mount: 'element' | 'shadow' | 'iframe' }`,
  `eventMap`, and `document` options, delegating to `DOMElementViewTarget`,
  `ShadowRootViewTarget`, and `IframeViewTarget`. These options are per
  targeter instance — see §6 for composition, event, attribute, and test rules.

## 5. Ownership, caching, and teardown

A target is stateful — `DOMElementViewTarget` holds event listeners and a
`destroyed` flag — so ownership is explicit:

- **The targeter owns what it creates.** The dispatcher renders into a target
  and never calls `clear()` or `destroy()` on it.
- **Targets are created once per destination and reused.**
  `SelectorViewTargeter` caches `selector + mount` → target in a bounded cache,
  so event bridging and rendered state survive across renders. Cache the
  selector text, not the request: a selector derived from unbounded request
  data would churn the cache.
- **Eviction must destroy.** The cache's eviction callback destroys the evicted
  target, releasing its listeners. `clear(selector?)` evicts one selector's
  cached target (or every cached target with no argument) while the targeter
  keeps resolving fresh ones; `destroy()` also stops resolving.
- **The app destroys the chain.** `createWebApplication(...).destroy()` calls
  `destroyViewTargeters(...)`, which destroys every installed targeter that
  owns cached targets; `bootWebApp(...).close()` does the same for the test
  harness. A manually assembled app calls `destroyViewTargeters` directly.
- **Per-request targets are not cached.** `ResponseViewTargeter` returns a
  fresh `HTTPResponseViewTarget` per render; there is nothing to release.
- **Context propagation happens once.** `initViewTargeters` gives every
  installed targeter that implements `setApplicationContext` the application
  context — including targets created later, because `SelectorViewTargeter`
  stores it and applies it at creation.

`DOMElementViewTarget` also treats `commit` as idempotent: listeners are bound
once per event map/context (a commit does not rebind them), and consecutive
identical markup commits are no-ops backed by a bounded parsed-markup cache.
Explicit `setEventMap`/`setApplicationContext` calls always re-bind.

## 6. Targeter options, events, attributes, and testing

### Options are constructor-wide per targeter instance

All three selector targeters build on `SelectorViewTargeter`, whose options
are fixed for one targeter instance:

| Option     | Type                                | Meaning                                                                                   |
| :--------- | :---------------------------------- | :---------------------------------------------------------------------------------------- |
| `mount`    | `'element' \| 'shadow' \| 'iframe'` | Destination node kind. Defaults to `'element'`.                                           |
| `eventMap` | `Record<string, string>`            | DOM event name → application context event name, bridged by the target. Defaults to `{}`. |
| `document` | `Document`                          | Document searched for selectors. Defaults to the global `document`.                       |

`RouteViewTargeter` also takes `pathMatcher` (`PathMatcher`, default
`URLGlobPathMatcher`). `{ mount, eventMap, document }` belong to the targeter,
not to individual map entries: every selector in one `NameViewTargeter`,
`RouteViewTargeter`, or `AttributeViewTargeter` uses the same mount, event map,
and document. To mix element, shadow, and iframe regions, create one targeter
per mount/event-map pair and order them in the chain:

```ts
const targeters = [
    new NameViewTargeter({ shell: '#app', footer: '#site-footer' }),
    new NameViewTargeter({ signals: '#signals-host' }, { mount: 'shadow', eventMap: { 'panel:ping': 'signals:ping' } }),
    new RouteViewTargeter(
        { 'preview/**': '#preview-frame' },
        { mount: 'iframe', eventMap: { 'preview:ping': 'preview:ping' } }
    ),
];
```

Each instance keeps its own `selector + mount` cache, so separate targeters are
also separate teardown units.

### Event bridging

`eventMap` maps DOM event names to application context event names. A target
binds one listener per mapped event on its **host node** — the element for
`element`, the open `ShadowRoot` for `shadow`, and the iframe document body for
`iframe` — and calls `applicationContext.emit(contextEventName, event.detail)`
when that listener fires. The listener is on the host, not on descendants, so:

- The DOM event must bubble to the host: dispatch it with `bubbles: true`.
- Events that must cross a shadow boundary also need `composed: true`.
- The payload is `event.detail`, forwarded unchanged; use `CustomEvent` (or an
  event that carries `detail`). Other event properties are not copied.
- Only mapped event names are forwarded. Listeners bind once per target and are
  released by `clear(selector?)`, `destroy()`, or app teardown.

```ts
button.dispatchEvent(new CustomEvent('panel:ping', { detail: { id: 7 }, bubbles: true, composed: true }));
// the application context receives 'signals:ping' with { id: 7 }
```

### Two route attributes

The route's `attributes` bag carries two different targeting keys — do not
confuse the target with the selector:

| Key                                                       | Source                  | Value                                           | Effect                                                                                                                                                       |
| :-------------------------------------------------------- | :---------------------- | :---------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VIEW_TARGET_ATTRIBUTE` (`'__dispatch:viewTarget'`)       | `@ndigo/dispatcher`     | A `ViewTarget` (`prepare` / `commit` / `clear`) | Precedence step 2: beats the whole targeter chain. Validated with `likeViewTarget`; a non-target (such as a selector string) is ignored and logged at debug. |
| `'viewTarget'` (default; configurable `attribute` option) | `AttributeViewTargeter` | A non-empty selector string                     | One chain entry's selector. Absent, empty, non-string, malformed, missing-host, or detached values decline to the next targeter.                             |

Setting the selector key has no effect unless `AttributeViewTargeter` is in the
chain; setting `VIEW_TARGET_ATTRIBUTE` bypasses the chain entirely. Configure
the selector key with `new AttributeViewTargeter({ attribute: 'region' })`.

### Handler-set route attributes

A handler receives the route (`@parameters({ route: routeValue() })`) and can
set `route.attributes.viewTarget` (or `VIEW_TARGET_ATTRIBUTE`) before returning.
View-target resolution runs after the handler returns, so the attribute is
already present when the chain — or the `VIEW_TARGET_ATTRIBUTE` precedence step
— reads it. Interceptors can set it earlier; either way the same rules apply.

```ts
@routeMapping('/settings')
class SettingsController {
    @getMapping('/')
    @parameters({ route: routeValue() })
    settings(route: Route) {
        route.attributes.viewTarget = '#settings-panel';
        return new ModelAndView('settings');
    }
}
```

### DOM-only imports

`@ndigo/view-webcomponent` is a DOM module: importing its barrel evaluates
classes that extend `HTMLElement` (for example `AbstractWebComponent`), so it
cannot be imported in Node/SSR code where `HTMLElement` does not exist. Keep the
targeters in browser-only entry/configuration modules. `createWebApplication`
itself lazy-imports `@ndigo/view-webcomponent` after it starts in the DOM; do
not pull the targeters into a universal configuration module shared with a Node
build.

### Attribute selector safety

`AttributeViewTargeter` runs the route-attribute value through
`document.querySelector` (or the configured `document`); an invalid selector is
caught, logged at debug, and declined. Route attributes are per-dispatch data,
so never copy untrusted request/query text into `viewTarget`. Use a static
allowlist: map a trusted region key to a fixed selector constant, or, for a
dynamic id, build the selector with `idSelector(value)` / `CSS.escape` and
validate the value first. Selector syntax must never come straight from a
request.

```ts
const REGION_SELECTORS = { alerts: '#alerts', overview: '#overview' } as const;

const selector = REGION_SELECTORS[regionKey]; // fixed allowlist, not interpolation
if (selector) {
    route.attributes.viewTarget = selector;
}
```

### Preset vs configuration `viewTargeters` precedence

The context chain has one precedence: a `viewTargeters` collection wins over a
single `viewTargeter` entry, which wins over the platform default. In a browser
app, `createWebApplication(sources, { viewTargeters })` sets that context value
**after** the configuration entries run and **before** `dispatcher.initStrategies`
reads it. Therefore:

- If `init.viewTargeters` is present and non-empty, it **replaces** any
  `@entry() viewTargeters()` chain from configuration (they are not merged).
- If the option is omitted or empty, the configuration entry chain (or the
  platform default) stays installed.
- Mixing both is syntactically fine but the preset option wins; choose one
  deliberately and inspect `app.viewTargeters` for the installed result.

### jsdom shadow and iframe recipe

Run the test file with `// @vitest-environment jsdom`. For a shadow-mount
targeter, the host element gets an open shadow root; its content is visible via
`host.shadowRoot`, not the light DOM. For an iframe-mount targeter, jsdom 31
creates an `about:blank` iframe whose `contentDocument` is available as soon as
it is appended, so `prepare()` resolves without waiting for `load`; content
commits into `iframe.contentDocument.body`.

```ts
// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import type { ApplicationContext } from '@ndigo/context';
import { createWebApplication } from '@ndigo/platform-web';
import { NameViewTargeter } from '@ndigo/view-webcomponent';

describe('multi-region targets', () => {
    test('shadow and iframe mounts render and bridge events', async () => {
        document.body.innerHTML = '<div id="signals-host"></div><iframe id="preview-frame"></iframe>';
        const events: { name: string; detail: unknown }[] = [];
        const targeters = [
            new NameViewTargeter(
                { signals: '#signals-host' },
                { mount: 'shadow', eventMap: { 'panel:ping': 'signals:ping' } }
            ),
            new NameViewTargeter(
                { preview: '#preview-frame' },
                { mount: 'iframe', eventMap: { 'preview:ping': 'preview:ping' } }
            ),
        ];
        const app = await createWebApplication([], { autoNavigate: false, viewTargeters: targeters });
        // ...commit content, then dispatch bubbling + composed CustomEvents
        // from the shadow root and iframe body; listeners bridge detail into
        // the application context. Call app.destroy() in teardown.
    });
});
```

- Shadow events: dispatch from a descendant with `bubbles: true` and
  `composed: true`; the listener is on the shadow root, so assert
  `host.shadowRoot?.querySelector(...)`.
- Iframe events: dispatch from an element inside
  `iframe.contentDocument.body` with `bubbles: true` (add `composed: true` for
  consistency); the listener is on the iframe body. If a test simulates a
  cross-origin frame by making `contentDocument` `null`, `prepare()` waits for
  `load` and rejects on `error` — dispatch `new Event('load')` or
  `new Event('error')`.
- Custom elements defined with `@tagMapping` / `customElements.define` in the
  test render inside shadow and iframe targets too; jsdom 31 upgrades elements
  committed into the iframe body.
- Always tear down: `app.close()`/`app.destroy()` destroys installed targeters
  and their listeners; use `clear(selector?)` for a single region between
  renders.

## 7. Multi-region layouts

One route navigation renders one `ModelAndView`. A layout route can still fill
several regions: its handler returns the shell (placed by the chain or the root
fallback), and `afterNavigate` fans out the region fragment routes through
`dispatchViewRegions(app, paths)`. Each fragment is an ordinary controller
route dispatched to its view target through the same chain. Before a fragment
is dispatched the router runs the registered interceptors for that fragment, so
`preHandle` guards and `postHandle`/`afterCompletion` hooks apply exactly as
they do to a normal navigation. Fragments are not committed as the current
route — the URL, hash, history, and `app.router.route` stay on the layout
route. The first rejected fragment stops the fan-out.

```ts
import { createWebApplication, dispatchViewRegions } from '@ndigo/platform-web';

const app = await createWebApplication([AppConfiguration], {
    afterNavigate: (current, route) => {
        if (route.path === 'briefing') {
            return dispatchViewRegions(current, ['/briefing/overview', '/briefing/alerts', '/briefing/activity']);
        }
        return undefined;
    },
});
```

The fragment routes use the targeter chain like any other dispatch: a
`NameViewTargeter`, slash-less `RouteViewTargeter` pattern, or route
`viewTarget` attribute maps each fragment's view name to its region. Prefer
`dispatchViewRegions` over a raw `app.dispatcher.dispatch(...)` in
`afterNavigate` when the layout or fragments are guarded — the raw call bypasses
router interceptors.

## 8. Platform defaults and configuration

| Layer                                       | Default chain            | Fallback when no targeter matches                      |
| :------------------------------------------ | :----------------------- | :----------------------------------------------------- |
| `ABSTRACT dispatcher` (`@ndigo/dispatcher`) | `[]` — opt-in            | the registered `VIEW_TARGET`                           |
| Browser (`createWebApplication`)            | `[]` — opt-in            | the `#app` (or `root`) target registered by the preset |
| Node (`NodeAutoConfiguration`)              | `[ResponseViewTargeter]` | the per-request `HTTPResponseViewTarget`               |

The chain comes from the context, and the collection form is the documented
one: `viewTargeters` (an array) wins over `viewTargeter` (a single instance),
which wins over the platform default. Keep one of them per context. When the
preset option and a configuration entry both exist, the preset option replaces
the configuration chain — see §6 for the full precedence rules.

```ts
// any configuration
@entry()
viewTargeters() {
    return [new NameViewTargeter({ footer: '#site-footer' })];
}
```

The browser preset registers `options.viewTargeters` **before** strategy
initialization — a context value set afterwards would be invisible. A non-empty
option replaces a configuration `@entry() viewTargeters()` chain (not merges):

```ts
import { createWebApplication } from '@ndigo/platform-web';
import { NameViewTargeter, idSelector } from '@ndigo/view-webcomponent';

const app = await createWebApplication([AppConfiguration], {
    viewTargeters: [new NameViewTargeter(idSelector)],
});
```

Browser apps are opt-in by design: the preset's registered root target is
already the destination, so a default chain entry would have to move existing
renders to justify itself. Node ships `[ResponseViewTargeter]` because its old
pipeline always wrote to the response — the chain is behavior-preserving there,
not a behavior change.

## 9. Targeting on Node

Node's destination is per-request, so the platform installs a single chain
entry through `NodeAutoConfiguration`:

```ts
// @ndigo/platform-node — registered automatically
@entry('viewTargeter')
viewTargeter() {
    return new ResponseViewTargeter();
}
```

The targeter wraps the `ServerResponse` the HTTP adapter stored on the route,
so `ModelAndView('report')` still becomes an HTTP response with no app
configuration. Order still applies: an explicit `ModelAndView.viewTarget` wins
over it, which is how streaming transports and tests redirect selected renders,
and a route attribute wins too.

Node-only result shapes never construct a target at all. `ResponseEntity`
values, producing views (`renderTo`), plain JSON returns, and a `ModelAndView`
with neither a view nor a name are complete documents written before the shared
pipeline runs. That keeps the platform branches free of targeting overhead.

## 10. Testing with targeters

- Boot with `bootWebApp([...configs])` and drive the real chain through
  `MockWebClient` or a direct `dispatcher.dispatch(route)`. Call `app.close()`
  in teardown: it destroys installed targeters and their cached targets.
- **A redirecting chain leaves the app's default target empty** —
  `MockWebClient` reports "No view was rendered". That is correct; assert the
  region the chain targeted, or give the result its own target:
  `new ModelAndView('page', model, { viewTarget: capture })`.
- Precedence itself is testable without any platform: construct an
  `AbstractDispatcher`, set `viewTargeters` (plus a resolver) on the context,
  and assert which target the view received. The dispatcher's suite
  (`packages/ndigo-dispatcher/test/view-targeting.spec.ts`) is the executable
  precedence matrix: explicit > attribute > chain > fallback.
- On Node, `MockHTTP` exercises the response target end to end, including
  headers, status, and interceptor denials.

## See also

- [Views & Content Negotiation](views-and-content-negotiation.md) — targets, negotiation, resolvers
- [Building a Browser App](building-a-browser-app.md) — app wiring and DOM targets
- [Custom View Engines](custom-view-engines.md) — adding React/Vue or a bespoke renderer
- [`@ndigo/view`](../../packages/ndigo-view/README.md) — the targeter contract and composite
- [`@ndigo/view-webcomponent`](../../packages/ndigo-view-webcomponent/README.md) — the built-in targeters and DOM targets
- [`@ndigo/platform-node`](../../packages/ndigo-platform-node/README.md) — `ResponseViewTargeter`
