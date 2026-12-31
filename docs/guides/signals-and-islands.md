# Signals & Islands

When one part of the UI changes, other parts need to update without a full re-render. Signals give you local reactive state — `signal`, `computed`, and `effect` — that web components and islands can subscribe to. Server push (SSE) flows into signals through `streamToSignal`, so a hydrated component re-renders when the server sends new data.

**Use for:** local synchronous state within a component or service, derived values, and live-updating islands.

**Not for:** cross-component async notifications; use the context event emitter. For server→client push, use SSE ([Typed Service Clients & SSE](typed-service-clients-and-sse.md)).

`@ndigo/signals` re-exports `@preact/signals-core` with a decorator API and stream bridges.

**Audience:** Browser application developers · **Prerequisites:** [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island), [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views)

## What you'll learn

- Use `signal`, `computed`, `effect`, and batching.
- Apply the `@reactive` decorators to classes and elements.
- Bridge streams and emitter events into signals.
- Render an `IslandView` and hydrate it.
- Push live updates over SSE into signals.

## 1. When to reach for signals

Signals are for **local, synchronous, derived state** within one component or
service — a value that other code reads and reacts to immediately. They are
not an event bus: cross-component asynchronous notifications stay on the
`@ndigo/context` event emitter, and server→client pushes stay on SSE. The full
paradigm table lives in
[Architecture Overview § Paradigm Selection Rules](../../ARCHITECTURE.md#paradigm-selection-rules).

## 2. Core primitives

```ts
import { signal, computed, effect, batch, untracked } from '@ndigo/signals';

const count = signal(0);
const doubled = computed(() => count.value * 2); // memoized, lazy

const stop = effect(() => {
    console.log('count', count.value, 'doubled', doubled.value);
});

count.value += 1; // the effect runs
batch(() => {
    count.value = 10;
    count.value += 1;
}); // one effect pass for both writes
untracked(() => count.value); // read without subscribing

stop(); // dispose the effect
```

Reads and writes go through `.value`; `effect` returns its disposer; `computed`
re-evaluates only when its dependencies change.

## 3. Decorator API — `@ndigo/signals/decorators`

For classes and web components, the `decorators` subpath exports decorator
versions of the same names. Import from the right entry — the root exports the
primitives, the subpath exports the decorators:

```ts
import { AbstractWebComponent } from '@ndigo/view-webcomponent';
import { signal, computed, effect, reactive } from '@ndigo/signals/decorators';

@reactive // activates the members below (this class only)
class SignalsCounter extends AbstractWebComponent {
    @signal count = 0;

    @computed get doubled() {
        return this.count * 2;
    }

    @effect updateDisplay() {
        this.render(); // runs on every dependency change
    }

    render() {
        // …
    }
}
```

- `@reactive` is a class decorator that activates the `@signal` fields,
  `@computed` getters, and `@effect` methods declared on that class.
- **Decorator order matters**: `@reactive` returns a subclass, so write it
  closest to the class. It runs first, and every class decorator above it
  receives the activated class — `@tagMapping`, which defines the custom
  element, must sit above `@reactive` or it registers the unactivated class.
  Applying `@reactive` twice throws.
- Decorators are **not inherited**: a subclass declaring reactive members
  needs its own `@reactive`; otherwise the pending metadata never activates and
  `getSignal` throws instead of leaving silently inert fields.
- The declarations are **discoverable**: `@signal`, `@computed`, `@effect`, and
  `@reactive` record `signals:signal:<field>`, `signals:computed:<getter>`,
  `signals:effect:<method>`, and `signals:reactive` on the class's
  `Symbol.metadata` record, so tooling can list reactive members — and detect a
  class that declares them without `@reactive` — without importing
  `@ndigo/signals`. Signal values stay per instance.
- `getSignal(instance, field)` returns the backing `Signal` when one is needed
  outside the field accessors.
- When the class defines `destroy`/`dispose`, activation wraps them to
  dispose the effects and drop the signal maps.
- Stage-3 decorators are not browser syntax: a bundled browser entry needs a
  lowering step ([Building a Browser App § Lowering decorators](building-a-browser-app.md#5-lowering-decorators)).

The runnable demo is [apps/03-ndigo-todo-web](https://github.com/ndigo/ndigo/tree/main/apps/03-ndigo-todo-web)'s `signals-counter-view.ts`.

## 4. Bridging streams and events

```ts
import { eventsToSignal, signal, signalToEvents, streamToSignal } from '@ndigo/signals';

// Async iterable → signal; the returned function cancels and closes the source.
const numbers = signal(0);
const stop = streamToSignal(service.numbers(), numbers);

// Emitter-shaped source (on/off — e.g. the @ndigo/context Emitter) → signal.
const status = signal<'up' | 'down'>('down');
const off = eventsToSignal(context, 'service:status', status, (payload) => payload.status);

// Signal changes → emitter-shaped sink (emit).
const detach = signalToEvents(numbers, context, 'counter:changed', {
    transform: (n) => ({ count: n }),
});
```

All three return a teardown function. `streamToSignal` writes each yielded
value into the target and collapses to the latest — signals hold state, not
histories; a consumption error is logged and closes the stream.
`signalToEvents` does not emit the current value on subscribe unless
`emitInitial: true`.

## 5. Islands — server and client

An island is a server-rendered custom element carrying a serialized model; the
client upgrades the marker and keeps it in sync. The integration contract is
the **name ↔ tag ↔ zod schema triple**.

### Server: the marker

```ts
import { ModelAndView } from '@ndigo/dispatcher';
import { IslandView } from '@ndigo/view';

return new ModelAndView(new IslandView('todo-app'), { items, filter: 'all' });
```

`IslandView` renders inert markup —
`<todo-app data-ndigo-island data-ndigo-locale="…" data-ndigo-model="…">` — with
the model JSON HTML-escaped into the attribute and the negotiated locale riding
along; nothing on the server imports the client component. Resolve view names
to markers with `IslandViewResolver`; its optional `viewNames` filter
(strings/regexes) keeps the resolver from claiming every view name in the
chain.

### Client: hydration

```ts
import { AbstractWebComponent, hydrateIslands, tagMapping } from '@ndigo/view-webcomponent';

@tagMapping('todo-app') // customElements.define at module import
class TodoIsland extends AbstractWebComponent {
    set model(value: TodoModel) {
        this.#model = value;
        this.render();
    }

    render() {
        // …
    }
}

hydrateIslands(); // upgrades every [data-ndigo-island] marker; returns the count
```

`hydrateIslands(root = document)` finds the markers, constructs the element for
each tag — which must already be defined; a tag with no registered component is
left as inert markup — restores the locale and `.model`, and replaces the
server markup, after which `connectedCallback`/`render` run. The demo app is
[apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island) (EJS shell + hydrated island + SSE).

Declare `@ndigo/view-webcomponent` in the app (`pnpm add @ndigo/view-webcomponent`):
browser apps get it transitively through `@ndigo/platform-web`, but a Node app
does not install that platform, and a transitive dependency is not a contract.

If you write your own hydration instead of `hydrateIslands`, import the marker
helpers from `@ndigo/view/islands` (a browser-safe subpath) rather than the
package root.

Shell-level attributes are not part of the marker: `lang` and `data-theme` ride
the server-rendered `<html>`, and hydration trusts them. The island does not
re-resolve locale or theme, so the first paint matches the server.

### Islands inside a page

The sections above render the island as the whole route result. To embed one in
an existing EJS page, render it from the template: EJS compiles in async mode,
so the helper can be awaited.

```html
<!-- views/shell.ejs -->
<%- await renderIslandHtml() %>
```

The controller passes the helper in the model, and the helper captures the
marker by rendering `IslandView` into a minimal `ViewTarget`:

```ts
import { ModelAndView, routeValue, parameters, getMapping } from '@ndigo/dispatcher';
import { IslandView } from '@ndigo/view';
import type { Route } from '@ndigo/router';

async function renderIslandMarkup(island: IslandView, model: TodoModel, route: Route): Promise<string> {
    let html = '';
    await island.render(model, route, {
        prepare() {},
        commit(output) {
            html = output as string;
        },
        clear() {},
    });
    return html;
}

class PageController {
    #modelStore!: TodoModelStore;

    @getMapping('/')
    @parameters({ route: routeValue() })
    index(route: Route) {
        const model = this.#modelStore.get();
        const island = new IslandView('todo-app');
        return new ModelAndView('shell', { renderIslandHtml: () => renderIslandMarkup(island, model, route) });
    }
}
```

The helper is a function, not a pre-rendered string, so the island markup is produced when the template renders — inside the dispatcher's render phase.

### When the locale attribute exists

`IslandView` reads the locale from `route.attributes[LANGUAGE_ATTRIBUTE]`, and
the dispatcher writes that attribute at the start of its render phase, after
the handler returns. Anything the dispatcher renders (the EJS page, the helper
above invoked from it, a view returned by the handler) therefore sees the
negotiated language; an island rendered eagerly _inside_ the handler gets
`data-ndigo-locale=""`. Render lazily from the template, or resolve the request
language yourself before rendering the island.

### Reactive islands: SSE → signal → render

The server pushes model updates as Server-Sent Events; the client consumes the
typed stream and writes it into a signal that an `effect` renders from:

```ts
// Server: a per-connection, imperative view.
import { ServerSentEventView } from '@ndigo/platform-node';

@getMapping('/events')
events(): ServerSentEventView {
    return new ServerSentEventView(pushUpdates(), {
        headers: { 'X-Accel-Buffering': 'no' }, // merged over SSE defaults
    }); // async generator of events
}
```

```ts
// Client: the endpoint as a typed service stream (`@ndigo/service`).
import { getCall, service, serviceClient } from '@ndigo/service';
import { signal, streamToSignal, effect } from '@ndigo/signals';
import { HTTP } from '@ndigo/http';

@service('ndigo-island', { baseUrl: '' })
class IslandPushAPI {
    @getCall('/events', { stream: true, responseSchema: ModelUpdateSchema })
    modelUpdates(): AsyncIterable<{ model: TodoModel }> {
        return undefined as unknown;
    }
}

class IslandElement {
    connectedCallback(): void {
        super.connectedCallback();
        const modelSignal = signal({ model: this.#model });
        effect(() => {
            const next = modelSignal.value.model;
            if (next !== this.#model) {
                this.#model = next;
                this.render();
            }
        });
        streamToSignal(serviceClient(IslandPushAPI, new HTTP()).modelUpdates(), modelSignal);
    }
}
```

Each SSE event is validated by the response schema before it reaches the
signal, so the island renders only well-formed models.

## See also

- [Typed Service Clients & SSE](typed-service-clients-and-sse.md) — the stream the signal consumes
- Architecture: [Micro Frontends](../architecture/micro-frontends.md) — the
  host/island map, shared dependencies, event isolation.
- [Micro Frontends](micro-frontends.md) — the
  hosted-feature shape.
- Packages: `@ndigo/signals`, `@ndigo/view` (`IslandView`),
  `@ndigo/view-webcomponent` (`hydrateIslands`, `@tagMapping`),
  `@ndigo/service` (`stream: true`), `@ndigo/platform-node`
  (`ServerSentEventView`).
