# @ndigo/view-webcomponent

> Web Component rendering engine for Ndigo — turns `AbstractWebComponent` views into live custom elements with island hydration.

`@ndigo/view-webcomponent` provides the browser-side rendering engine for component views in Ndigo: it resolves component views by name through a tag mapping, instantiates the custom element, binds the model, and bridges element events back into application context (including `@ndigo/signals`). It supports hydration for islands baked into server-rendered pages (`data-ndigo-island`/`data-ndigo-model` in server HTML).

## Installation

```bash
pnpm add @ndigo/view-webcomponent
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { AbstractWebComponent } from '@ndigo/view-webcomponent';

class TodoItemView extends AbstractWebComponent {
    render() {
        // build the element's DOM from its model
    }
}

// tag mapping + app wiring turn this into a live <todo-item>
// element that reacts to @ndigo/signals state.
```

## Usage

### Targeting DOM regions

The built-in targeters choose _where_ a render lands. They share one cached
selector engine (`SelectorViewTargeter`) and are ordered — the first non-`null`
target wins:

```ts
import { NameViewTargeter, RouteViewTargeter, idSelector } from '@ndigo/view-webcomponent';

const targeters = [
    // map form: the view name is a lookup key, never selector text
    new NameViewTargeter({ shell: '#app', footer: '#site-footer' }),
    // or the convention form, which escapes the name: view "hello" → #hello
    new NameViewTargeter(idSelector),
    // route patterns use the router's URL-glob matcher against the slash-less
    // route.path (`report/q3`), in declaration order
    new RouteViewTargeter({ 'report/**': '#sidebar' }),
];
```

- **`NameViewTargeter`** — view name → selector (map or function).
- **`RouteViewTargeter`** — route pattern → selector (`PathMatcher` from
  `@ndigo/core`).
- **`AttributeViewTargeter`** — a route attribute (default key `viewTarget`) →
  selector.

A missing element, a detached host, a malformed selector, or a throwing
selector function **declines** (the chain continues); selectors come from
static configuration only — escape dynamic ids with `CSS.escape`/`idSelector`.
Targets are cached per `selector + mount` (`element`, `shadow`, `iframe`) and
destroyed on eviction or `destroyViewTargeters(targeters)`, which
`createWebApplication` calls for you. `clear(selector)` on a selector targeter
releases one region's cached target without stopping the targeter; `destroy()`
releases everything and stops resolving.

### Hydrating islands

```ts
import { hydrateIslands } from '@ndigo/view-webcomponent';

const hydrated = hydrateIslands(); // upgrades [data-ndigo-island] markup to live elements
```

Hydration is defensive and idempotent:

- **Per-marker isolation** — a component whose `model` setter or first render throws is logged through `@ndigo/log` with its tag name and skipped; the remaining markers still hydrate. Only successes are counted.
- **Malformed models** — a `data-ndigo-model` that is present but not valid JSON is logged and left alone: the server fallback stays in place instead of a `null` model reaching the component.
- **Idempotence** — hydrated markers get a `data-ndigo-hydrated` attribute and are excluded from later scans, so calling `hydrateIslands()` twice runs each model setter exactly once.

### Form-associated components (FACE)

`AsFormAssociated(Base)` makes a custom element participate in native form
submission (`ElementInternals.setFormValue`), so the server sees standard
`name=value` data — no hidden inputs and no parallel validation surface.

```ts
import { AbstractWebComponent, AsFormAssociated } from '@ndigo/view-webcomponent';

class RatingInput extends AsFormAssociated(AbstractWebComponent) {
    render(): void {
        /* draw the control; call `this.value = …` when the user picks a score */
    }
}

customElements.define('rating-input', RatingInput);
// <form><rating-input name="rating" value="5"></rating-input></form>
```

`AsFormAssociated` accepts abstract bases (`AbstractWebComponent`), and
`FormAssociatedElement` declares the FACE lifecycle callbacks
(`attributeChangedCallback`, `formAssociatedCallback`, `formResetCallback`,
`formDisabledCallback`, `formStateRestoreCallback`) so subclass overrides stay
typed. Value, validity, and lifecycle semantics mirror a native control:

- The **`value` attribute is the default** (it participates in submission at
  upgrade time and is the `form.reset()` target); assigning `.value` in script
  sets the **live value only** — like `input.value` versus `input.defaultValue`.
- `formResetCallback()` restores the default and re-publishes it, so a stale
  value is never submitted after `form.reset()`. The mixin also listens to the
  owning form's `reset` event (bound via `connectedCallback`/`formAssociatedCallback`),
  so reset works in jsdom where the platform does not call the callback; browsers
  may invoke both, and the restore is idempotent.
- `formDisabledCallback()` reflects a `<fieldset disabled>` ancestor to the
  `disabled` getter and a `data-ndigo-disabled` attribute.
- `formStateRestoreCallback()` adopts a browser-restored/autofilled string as
  the live value.
- Assigning an empty string to `name` clears the `name` attribute.
- `required` reflects the `required` attribute and reports `valueMissing` when
  the live value is empty. `setValidity(flags, message, anchor?)` /
  `setCustomValidity(message)` set constraint state; `validity`,
  `validationMessage`, `willValidate`, `checkValidity()`, and `reportValidity()`
  expose it like a native control. When present, `ElementInternals.setValidity`
  is mirrored automatically.

On hosts without `attachInternals`/`setFormValue` (SSR, jsdom) the element still
resolves its ancestor `form`, reflects `name`/`value`/validity locally, and
restores on reset — form submission is a progressive enhancement. For jsdom
tests that need `FormData`/`form.elements`/validity integration, install
`installFormAssociatedFixture()` from `@ndigo/test`. A subclass that overrides
`connectedCallback`/`disconnectedCallback` must call `super` so the reset
listener and base lifecycle stay wired.

### Performance

The browser comparison lane is quarantined until a real-browser runner lands;
see [`BENCHMARKS.md`](../../BENCHMARKS.md). The jsdom harness cannot execute the
module-script TodoMVC bundle, so no cross-framework numbers are published for
this engine.

### WebMCP tools

A browser element exposes a handler as a WebMCP tool with the same
`@parameters` + `validatedBy` metadata the HTTP route uses:
`webMcpToolForHandler` projects the method and its Zod schema, and
`AsWebMCPElement` registers the tools while the element is connected.

```ts
import { parameters, queryValue, validatedBy } from '@ndigo/dispatcher';
import { AsWebMCPElement, webMcpToolForHandler, type WebMCPTool } from '@ndigo/view-webcomponent';
import { z } from 'zod';

interface CatalogueItem {
    name: string;
}

class CatalogueView extends AsWebMCPElement(HTMLElement) {
    /** Assigned by the parent view before appending; the handler reads the live data. */
    catalogue: readonly CatalogueItem[] = [];

    @parameters({ query: validatedBy(z.string().min(2), queryValue('query', { required: true })) })
    search(query: string): readonly CatalogueItem[] {
        const needle = query.toLowerCase();
        return this.catalogue.filter((item) => item.name.toLowerCase().includes(needle));
    }

    override webMcpTools(): readonly WebMCPTool[] {
        return [
            webMcpToolForHandler({
                handler: this,
                method: 'search',
                name: 'search_catalogue',
                description: 'Search the tea catalogue by name.',
                readOnly: true,
            }),
        ];
    }
}

customElements.define('catalogue-view', CatalogueView);
```

`ndigo add webmcp` writes a starter `src/webmcp-tools.ts` element and a
`webmcp:verify` projection/call script; `ndigo verify --capability webmcp` runs
it.

#### Projecting a handler

`webMcpToolForHandler({ handler, method, name, description, readOnly?, annotations?, exposedTo? })`
turns one decorated method into an `AgentTool` / `WebMCPTool`.

- **`@parameters` alone is enough.** A method with `@parameters` and no
  `@routeMapping` resolves as the dispatcher's `'route'` mapping kind and
  accepts browser sources (`queryValue`, `attributeValue`, …). Do not add a
  route mapping just to make a tool.
- **Arguments are positional.** Every argument up to the last mapped one must
  be declared in `@parameters` and present in the method signature; arguments
  are passed in declaration order. The execute context's `AbortSignal` is
  appended as the final argument, so declare a trailing undeclared
  `signal: AbortSignal` parameter to observe cancellation (handlers without one
  ignore the extra argument).
- **Minification/renaming trap.** `@parameters` maps keys to arguments by
  parsing the method source (`Function.prototype.toString()`). Minifying or
  renaming parameters breaks projection — `webMcpToolForHandler` throws when a
  mapped name is not found in the minified signature. Keep WebMCP handler
  parameter names intact in your production build (or exclude them from
  mangling), and test the built bundle.
- **Schema and runtime validation come from `validatedBy`.** The property schema
  is `z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' })` with the
  top-level `$schema` stripped. Constructs Zod cannot represent as JSON Schema
  (for example `z.date()` or `z.custom(...)`) throw while the tool is built, so
  build tools in setup and check the result. Extractor-only parameters (no
  `validatedBy`) skip runtime validation and platform conversion; their
  property schema is a fallback inferred from `convertType?.target` (`number`,
  `boolean`, date-time string, string array, else string).
- **`required`.** A property is listed in `required` when the extractor sets
  `required: true` or the Zod schema's input projection marks it required (for
  example `z.string()`). `z.string().optional()` and `z.string().default('20')`
  are optional unless the extractor also sets `required: true`; extractor-only
  parameters need the explicit flag.
- **Defaults.** Extractor `defaultValue` is neither projected nor applied by
  the WebMCP adapter — declare the default in Zod instead:
  `validatedBy(z.string().default('20'), queryValue('limit'))` projects
  `{ type: 'string', default: '20' }`, omits `limit` from `required`, and
  applies `'20'` at call time.
- **Annotations.** `annotations` accepts the neutral `AgentToolAnnotations`
  hints (`readOnlyHint`, `untrustedContentHint`, `consequentialHint`,
  `idempotentHint`, `debugging`) and passes them through. The `readOnly` option
  always wins over `annotations.readOnlyHint` when supplied (both `true` and
  `false`); omit `readOnly` to let `annotations.readOnlyHint` pass through. The
  projected tool always carries an `annotations` object, `{}` when no hint is
  set.
- **Cancellation.** `execute` calls `context.signal.throwIfAborted()` before
  validation and again after a synchronous or asynchronous handler returns, so
  an already-aborted call never validates or invokes the handler and an abort
  during an async handler rejects with the signal's reason instead of returning
  stale data. The handler still receives `signal` as its trailing argument and
  may check it at its own await boundaries.
- **`exposedTo`.** Lists secure origins (for example
  `['https://partner.example']`) allowed to call the tool from a cross-origin
  embedding. Omitting it leaves the host's same-origin default; the page's own
  origin does not need to be listed. The adapter strips `exposedTo` from the
  definition passed to `registerTool` and passes it as the
  `registerTool(tool, { exposedTo })` option, matching the host-scoped
  `AgentTool.exposedTo` contract.

#### Registration lifecycle

`AsWebMCPElement(Base)` accepts any `HTMLElement` base (including
`AbstractWebComponent`):

- **Connect/disconnect.** `webMcpTools()` runs on `connectedCallback`;
  `disconnectedCallback` calls the registration's `dispose()`; a reconnect
  registers again. `AbstractWebComponent` adds `applicationContext`, but only
  when a view target mounted and set it — plain `HTMLElement` subclasses use
  ordinary properties. For a child tool element, assign its data property
  before appending it (as the `catalogue` property above shows), and keep the
  handler reading live properties so later data updates need no re-registration.
- **Registration is asynchronous but observable.** `connectedCallback` starts
  registration and does not await it; `disconnectedCallback` disposes an
  installed handle synchronously, and a handle that resolves after the element
  already disconnected is disposed immediately. Each element exposes
  `webMcpRegistrationState` (`disconnected`, `registering`, `registered`,
  `unsupported`, `failed`) and `webMcpRegistrationReady()`, which resolves with
  the `WebMCPRegistration` handle once the current attempt settles (`undefined`
  when disconnected before settling or failed). Await the promise instead of
  waiting on macrotasks; a reconnect starts a new attempt and stale resolutions
  are discarded.
- **Failures are reported, not unhandled.** A rejecting host rejects the
  registration (rolling back partial registrations) and `AsWebMCPElement`
  routes it to `webMcpRegistrationFailed(error)`. The default hook logs a
  warning through `@ndigo/log`; override it to surface the error, and note a
  throwing hook is caught and logged too.
- **DOM connectivity, not visibility.** Registration follows DOM connectivity,
  not CSS `display`/`hidden` and not the current route. A hidden tool element
  or a route that hides a container instead of removing it stays registered;
  remove/unmount the element to unregister its tools.
- **Non-element code** uses `provideWebMcpTools(tools, options)` or
  `declareWebMcpTool(tool, options)`. Browsers without
  `document.modelContext.registerTool` return `{ supported: false, dispose() {} }`
  without throwing. `webMcpAgentHost` exposes the same registration through the
  neutral `AgentToolHost` contract (the swap point for a future UI SDK adapter).
- **Cancellation modes.** An external `options.signal` is caller-owned:
  aborting it cancels the registration, but the adapter never aborts it.
  `dispose()` aborts the adapter's own internal controller, unregisters the
  tools, and never aborts a caller-supplied signal. A failed registration
  aborts the internal controller too, so tools registered before the failure
  are rolled back; the external signal is untouched. An already-aborted signal
  with a supported host registers nothing and returns
  `{ supported: true, dispose() {} }`; an absent host still returns
  `{ supported: false, dispose() {} }`.
- **Policy refusals are data.** Return `webMcpDenied(reason)` from a handler to
  produce `{ isError: true, content: [{ type: 'text', text: reason }] }`
  (`WebMCPDeniedResult` / the neutral `AgentToolDeniedResult`). Do not throw for
  policy; see the next section for the error contract.

#### Errors and validation

- **Invalid arguments throw synchronously before the handler runs.**
  `validatedBy`'s converter throws `ParameterConversionError` (from
  `@ndigo/dispatcher`) with message
  `Failed to convert validated parameter '<key>': …` and a
  `ZodValidationError` `cause` carrying `.issues` (`path`, `message`, `code`).
  The call is a thrown/rejected tool call, not an `isError` result; because
  `execute` throws synchronously, test it with a `try`/`catch` or wrap the call
  in `Promise.resolve().then(() => tool.execute(...))`. If a schema reaches the
  fallback check after conversion, the adapter throws a `TypeError` instead:
  `WebMCP argument '<key>' does not match its schema: <path>: <message>`.
- **Handler exceptions propagate.** A bug or unexpected failure thrown by the
  method rejects the tool call.
- **Host refusals stay host-side.** A host rejecting registration rejects
  `provideWebMcpTools` / `declareWebMcpTool` (and reports through
  `webMcpRegistrationFailed` on an element); a host refusing a tool call
  returns its own refusal to the agent.

#### Testing with a fake model context

`document.modelContext` is not in `lib.dom`; importing
`@ndigo/view-webcomponent` augments `Document` with the optional `ModelContext`
contract typed in `@ndigo/core` (`ModelContext`, `ModelContextTool`,
`ModelContextRegisterOptions` are re-exported here).
`installModelContext()` from `@ndigo/test` installs a recording host that
records active tools, removes them when their `signal` aborts, enforces
`exposedTo` for cross-origin calls, invokes tool handlers, and restores
`document.modelContext`:

```ts
// @vitest-environment jsdom
import { AsWebMCPElement, webMcpToolForHandler, type WebMCPTool } from '@ndigo/view-webcomponent';
import { installModelContext } from '@ndigo/test';

const modelContext = installModelContext();

class PingElement extends AsWebMCPElement(HTMLElement) {
    override webMcpTools(): readonly WebMCPTool[] {
        return [
            webMcpToolForHandler({
                handler: this,
                method: 'ping',
                name: 'ping',
                description: 'Report that the page is alive.',
                readOnly: true,
            }),
        ];
    }

    ping(): string {
        return 'pong';
    }
}

customElements.define('ping-tool-element', PingElement);
const element = new PingElement();
document.body.append(element);
await element.webMcpRegistrationReady(); // no macrotask timing needed

if (element.webMcpRegistrationState !== 'registered') throw new Error('expected registered state');
if (!modelContext.tools.has('ping')) throw new Error('expected the ping tool to register');
if ((await modelContext.call('ping')) !== 'pong') throw new Error('expected pong');
modelContext.restore();
```

`bootBrowserEntry({ modelContext: true, ... })` and
`bootWebApplication([...], { modelContext: true })` install and restore a
recorder automatically. The recorder is exposed on the returned
`page.modelContext` / `harness.modelContext`, and `bootBrowserEntry` also passes
it to the entry callback as `entry: async ({ modelContext }) => …` so the entry
can use the typed recorder while it runs (no `document.modelContext` cast).
Inspect `modelContext.tools` (the recorded `tool` and its `options`, including
`signal` and `exposedTo`), and invoke `modelContext.call(name, args, { origin?,
signal? })` (a cross-origin `origin` must be listed in the tool's `exposedTo`).
For a handler with `@parameters`, call
`webMcpToolForHandler({ handler, method, name, description })` the same way and
exercise validation, refusal results, and cancellation through
`modelContext.call(...)`. The neutral tool and host contracts live in
`@ndigo/core`; `RecordingAgentToolHost` in `@ndigo/test` is the equivalent
recording host for neutral `AgentToolHost`/bridge tests.

**Strict recorder and connect-order trap.** `installModelContext()` rejects a
duplicate active tool name (like a real host) instead of silently overwriting
it. In particular, do not recreate a `<tool-element>` in both a `set model`
property setter and a `connectedCallback`/`onConnect` path: replacing the
just-connected element registers duplicate names, the strict recorder rejects
the second registration, and rollback can leave zero active tools. Render
children once from the model setter (or guard with a rendered flag), and append
the tool element once per mount. A permissive test fake that overwrites on
duplicate hides this bug, so keep the shipped strict recorder.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **`AbstractWebComponent`** — base class with the `create`/`emit` lifecycle for component-backed views; acquire a shadow root with `ensureShadowRoot()` so a parser-created declarative root is adopted (not re-attached) at upgrade — the acquired root is cached, so a **closed** root is reused on later calls, and a mode mismatch throws instead of silently returning the wrong root
- **Engine** — per-element mount logic, model binding, DOM target (`DOMElementViewTarget`), and event bridging to Ndigo signals
- **View targets** — `DOMElementViewTarget` (element host), `ShadowRootViewTarget` (open shadow root), `IframeViewTarget` (same-origin iframe document)
- **View targeters** — `SelectorViewTargeter` (cached `selector + mount` engine), `NameViewTargeter`, `RouteViewTargeter`, `AttributeViewTargeter`, `idSelector`, `destroyViewTargeters`
- **Hydration** — `hydrateIslands` upgrades declarative-shadow islands in place (keeping the parser-created root) and replaces light-DOM markers otherwise; each marker is isolated (a throwing component is logged and skipped), a malformed `data-ndigo-model` keeps the server fallback, and hydrated markers (`data-ndigo-hydrated`) are skipped on a repeat scan
- **Forms** — `AsFormAssociated(Base)` accepts abstract bases, marks a component form-associated, routes its value through `ElementInternals.setFormValue`, and implements the typed FACE lifecycle (`attributeChangedCallback`/`formAssociatedCallback`/`formResetCallback`/`formDisabledCallback`/`formStateRestoreCallback`), validity (`required`/`setValidity`/`setCustomValidity`/`validity`/`checkValidity`/`reportValidity` with optional `ElementInternals` mirroring), and `value`-attribute reflection, so native form submission and the existing server binding/Zod path work unchanged; a `reset` listener on the owning form restores defaults in browsers and jsdom
- **Mapping** — tag-name ↔ component mapping and view mapping layers
- **WebMCP** — `AsWebMCPElement` (with `webMcpRegistrationState`/`webMcpRegistrationReady`), `webMcpToolForHandler`, `webMcpDenied`, `provideWebMcpTools`/`declareWebMcpTool`, and the `ModelContext` host types typed on `Document.modelContext`

## Development

```bash
pnpm --filter @ndigo/view-webcomponent build:lib
pnpm --filter @ndigo/view-webcomponent test
```

## See Also

- [@ndigo/view](../ndigo-view/README.md) — view contracts and targets
- [apps/07-ndigo-island](../../apps/07-ndigo-island/README.md) — server-side island hydration

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
