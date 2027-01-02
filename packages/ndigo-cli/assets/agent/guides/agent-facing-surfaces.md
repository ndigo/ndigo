# Agent-Facing Surfaces

You shouldn't have to describe the same endpoint twice — once for REST, once for OpenAPI, once for an MCP tool. Ndigo projects one handler's schema into all of them: REST route, OpenAPI operation, MCP tool, MCP App, A2UI surface, and browser tool.

**Use for:** exposing the same handler as REST, OpenAPI, MCP, A2UI, and browser tools.

**Not for:** handlers that should stay internal; use `@toolMapping` only where you want agent access. For the CLI and verification workflow, see [Capabilities for Authoring Agents](capabilities-for-authoring-agents.md).

One schema, many surfaces: `@parameters` and `validatedBy` are the only declarations you write.

**Audience:** Node · browser · **Prerequisites:** Guides [Routing & Route Conditions](routing-and-route-conditions.md), [Argument Binding](argument-binding.md), [Request Validation](request-validation.md), [OpenAPI & API Docs](openapi-and-api-docs.md), [UI Components & Integration](component-integration.md), [The Ndigo CLI](ndigo-cli.md) · **Reference app (monorepo only):** [apps/20-ndigo-agent-lab](https://github.com/ndigo/ndigo/tree/main/apps/20-ndigo-agent-lab) (Node)

## What you'll learn

- Why `@parameters` and `validatedBy` are the only schema you write.
- How to project a handler into MCP over stdio and Streamable HTTP.
- How to link a tool to an MCP App `ui://` resource.
- How to serve A2UI through content negotiation and render it with the installed catalog.
- How to expose a browser handler as a WebMCP tool.
- How to test the OpenAPI ↔ `tools/list` parity.

## 1. One handler, many surfaces

| Surface    | Declaration                                 | Consumer                |
| :--------- | :------------------------------------------ | :---------------------- |
| REST route | `@getMapping` / `@postMapping`              | HTTP clients            |
| OpenAPI    | the same route metadata                     | generated document      |
| MCP tool   | `@toolMapping`                              | stdio, Streamable HTTP  |
| MCP App    | `ui` on `@toolMapping` + `createUiResource` | MCP host iframe         |
| A2UI       | `ModelAndView` + `a2uiViewResolver`         | `application/a2ui+json` |
| WebMCP     | `@parameters` + `webMcpToolForHandler`      | browser agent           |

The invariant is the metadata: `@parameters` declares the extractors and
`validatedBy` declares the Zod schema. Every surface above reads that one
description, so a renamed argument or a tightened schema cannot drift between
the route, the OpenAPI document, and `tools/list`.

## 2. Declare the tool

`@toolMapping` opts a handler into the agent surface. It carries only
agent-specific metadata — never a second argument schema.

```ts
@requestMapping('/')
export class OrderTools {
    @getMapping('/tools/orders')
    @toolMapping({ name: 'list_orders', readOnly: true, description: 'List every order.', ui: 'ui://orders' })
    listOrders(): readonly Order[] {
        return ORDERS;
    }

    @getMapping('/tools/orders/:id')
    @parameters({ id: pathVariable('id') })
    @toolMapping({ name: 'lookup_order', readOnly: true, description: 'Read one order by id.' })
    lookupOrder(id: string): Order | { error: string } {
        return ORDERS.find((order) => order.id === id) ?? { error: `order '${id}' not found` };
    }
}
```

- The name must be snake_case starting with a letter; the method name is the
  default.
- `readOnly: true` marks the tool as non-mutating. A read-only registry omits
  mutating tools from `tools/list` **and** rejects them on call.
- `description` defaults to the route summary.
- `ui` is an MCP Apps link: a `ui://…` resource URI string, or
  `{ resourceUri, visibility: ['model' | 'app'] }`. It is projected as
  `_meta.ui` (`resourceUri` and optional `visibility`). `csp`/`permissions` are
  SEP-1865 resource metadata and belong on `createUiResource`, not the tool
  link.
- `@whenFeature('flag')` removes a gated tool from `tools/list` entirely — fail
  closed when the evaluator is absent.
- Request-context `@parameters` bindings (`routeValue()`,
  `requestSessionValue()`, `attributeValue()`, `requestSignalValue()`, browser
  storage/history) stay on the handler but are omitted from the tool
  `inputSchema`; the registry appends the dispatcher's built-in context
  resolvers after the supplied `argumentResolvers`, so `routeValue()` and
  `requestSignalValue()` bind on tool calls without appearing as arguments.
- Tool results are normalized before the transport returns them:
  `ModelAndView` → `.model ?? null`, `ResponseEntity` → `.body`, and other
  values unchanged (`undefined` → `null`). A handler can therefore return
  `new ModelAndView(new ConditionalJSONView(...), dto)` for HTTP conditional
  caching while MCP receives the plain `dto` model; the `ResponseEntity` check
  is a brand check, so ordinary payloads with `status`/`body` keys are not
  unwrapped.

## 3. Serve it over stdio and HTTP

Build one registry from the dispatcher, build the inspect manifest from the
same booted context, and attach a transport:

```ts
const context = await createNodeContext([NodeAutoConfiguration, AppConfiguration], {
    beforeStart: prepareApplication,
});
const registry = MCPToolRegistry.from(context.getValue(DISPATCHER), {
    readOnly: true,
    argumentResolvers: context.getValue(ARGUMENT_RESOLVERS),
});
const manifest = inspectApplication({ context });
await startStdioServer(registry, {
    name: 'ndigo-agent-lab',
    inspect: manifest,
    uiResources: [ordersUi],
});
```

The stdio entry is a **separate application boot**. Share the same
`beforeStart` preparation and the **same full configuration assembly** with
`src/inspect.ts` (one `createAppContext()` factory calling `createNodeContext`
for both): if the inspect script boots extra capability configurations or
management while the stdio entry boots only its configuration class, MCP serves
fewer routes/mappings and omits the management block, so its
`ndigo://manifest` no longer matches `ndigo inspect`. `ApplicationBuilder.run()`
does **not** run `beforeStart`: the server would answer `tools/list` and the
first read would fail with a missing-table error. `ndigo add agent-surface`
writes `src/app-preparation.ts` and calls it from the stdio entry; fill that
function with the app's shared preparation (migrations, auth interceptors) or
replace it with the existing boot hook.

**Manifest helpers and ESM evaluation order.** `inspectApplication` takes an
`ApplicationContext` — the same type `AsApplicationContextAware` injects. Type
manifest helpers with `ApplicationContext`, not `ConfigurableApplicationContext`,
so a controller can pass its injected context directly. Keep any
configuration-class reference lazy in a module imported by a controller: a
module-scope `export const CONFIGURATIONS = [RelayConfiguration]` creates the
cycle `RelayConfiguration → controller → manifest helper → RelayConfiguration`
and boot fails with `ReferenceError: Cannot access 'RelayConfiguration' before
initialization`. Return the classes from a function instead; it runs after the
configuration module finished evaluating:

```ts
import type { ApplicationContext } from '@ndigo/context';
import { inspectApplication, type InspectManifest } from '@ndigo/inspect';
import { RelayConfiguration } from './relay-configuration';

export function relayInspectConfigurations(): Function[] {
    return [RelayConfiguration]; // evaluated lazily, never during module init
}

export function relayInspectManifest(context: ApplicationContext): InspectManifest {
    return inspectApplication({ context, configurationClasses: relayInspectConfigurations() });
}
```

`ndigo://manifest`, `ndigo://routes`, and `ndigo://config` are served only when
you pass the `inspect` manifest (`createMcpServer`, `startStdioServer`, or
`MCPHTTPEndpoint`); without `inspect`, `resources/list` contains only the
`uiResources`.

Streamable HTTP mounts the same registry on an ordinary route, so the normal
interceptor chain (auth, rate limits, CSRF, feature gates) runs before the
transport sees the request. Build the registry and endpoint lazily on the
controller instance — after all controller mappings are registered — and cache
them:

```ts
import { AsApplicationContextAware } from '@ndigo/context';
import { Null } from '@ndigo/core';
import { ARGUMENT_RESOLVERS, DISPATCHER, parameters, requestMapping, routeValue } from '@ndigo/dispatcher';
import { MCPHTTPEndpoint, MCPToolRegistry } from '@ndigo/mcp';
import type { Route } from '@ndigo/router';
import { relayInspectManifest } from './inspect-manifest';
import { ordersUi } from './orders-ui';

@requestMapping('/mcp')
export class MCPHTTPController extends AsApplicationContextAware(Null) {
    #endpoint?: MCPHTTPEndpoint;

    @requestMapping('/')
    @parameters({ route: routeValue() })
    async mcp(route: Route): Promise<void> {
        await this.#resolveEndpoint().handle(route);
    }

    #resolveEndpoint(): MCPHTTPEndpoint {
        if (this.#endpoint !== undefined) return this.#endpoint;
        const context = this.applicationContext;
        if (context === undefined) throw new Error('MCPHTTPController has no application context');
        const registry = MCPToolRegistry.from(context.getValue(DISPATCHER), {
            readOnly: true,
            argumentResolvers: context.getValue(ARGUMENT_RESOLVERS),
        });
        this.#endpoint = new MCPHTTPEndpoint(registry, {
            name: 'relay',
            version: '1.0.0',
            inspect: relayInspectManifest(context),
            uiResources: [ordersUi],
        });
        return this.#endpoint;
    }
}
```

Notes:

- The class maps `/mcp` and its method maps `/` with no HTTP method, so every
  method reaches the endpoint. `ndigo routes`/`ndigo inspect` name it
  `mcp.index` (root method paths derive `index`, class paths prefix the key);
  its mapping row has no `httpMethods`, and
  [OpenAPI omits methodless mappings](openapi-and-api-docs.md).
- `routeValue` with no name binds the whole `Route`; without it the handler
  receives no arguments.
- `name`/`version` set `initialize`'s `serverInfo` (default `ndigo` / `0.0.1`,
  same as `createMcpServer`/`startStdioServer`); `enableJsonResponse: true`
  switches POST from SSE to `application/json`.
- **Wire contract:** stateless per request (no session id; `initialize` is not
  required before `tools/list`/`tools/call`). POST requires `Accept` with both
  `application/json` and `text/event-stream` (else `406` `-32000`) and
  `Content-Type: application/json` (else `415` `-32000`); JSON-RPC requests
  answer `200 text/event-stream` (`event: message` / `data: {…}`, or JSON with
  `enableJsonResponse`), notifications `202` empty, unknown methods `-32601`.
  A present `Mcp-Protocol-Version` must be supported (`400` `-32000`), and
  `DELETE` answers empty `200`. `GET` and other methods answer `405` with
  `Allow: POST, DELETE`; stateless GET opens no SSE stream (the SDK client
  treats GET `405` as expected).
- **Bodies pass through the dispatcher first.** The Node pipeline parses
  bodies before dispatch and `MCPHTTPEndpoint.handle` forwards
  `getNodeRequest(route)?.body` as the pre-parsed body. Malformed JSON and
  top-level arrays (JSON-RPC batches) are rejected as `400
  application/problem+json` (`type: urn:ndigo:malformed-body`) before MCP sees
  them — not JSON-RPC `-32700` — so batching cannot work on a Ndigo route. An
  empty POST body arrives as `{}` (not `undefined`) and MCP answers `400`
  JSON-RPC `-32700` (`Invalid JSON-RPC message`). Send one JSON object per POST;
  use a raw Node transport if you need batching.
- `#resolveEndpoint` caches the endpoint per controller instance after every
  controller is registered; do not construct the registry or endpoint at module
  scope.
- `ndigo verify --capability agent-surface` boots `scripts.start` on a free
  `PORT` and runs its `mcp-http:*` check when the inspect manifest contains a
  methodless `/mcp` mapping. Override the path with `NDIGO_MCP_HTTP_PATH`; pass
  auth headers as JSON in `NDIGO_MCP_HTTP_HEADERS` (for example
  `{"Cookie":"__Host-ndigo-session=…"}`), or set `NDIGO_MCP_HTTP_LOGIN` to a
  JSON login request (`path`, optional `method`/`headers`/`body`) so verify logs
  in against the booted app and sends the resulting `Set-Cookie` headers as
  `Cookie`. For DB-backed cookie sessions, configure the login route and seeded
  account and point the app at an ephemeral database with its own env var, for
  example:

    ```bash
    RELAY_DB_URL=:memory: \
    NDIGO_MCP_HTTP_LOGIN='{"path":"/auth/login","body":{"username":"observer","password":"demo"}}' \
      ndigo verify --full
    ```

    A `401` failure names both `NDIGO_MCP_HTTP_LOGIN` and `NDIGO_MCP_HTTP_HEADERS`.

- `ndigo add agent-surface` plans the wiring — a stdio entry, a shared
  `src/app-preparation.ts` hook, a `scripts.mcp` entry, and the `@ndigo/mcp`
  dependency; `--apply` writes it. The stdio entry boots
  the application's configuration, so pass `--var configuration=<Class>` and
  `--var configurationFile=<module>` when the class is not at a known path.

## 4. Policy, auth, and telemetry

- **Read-only by default.** The generated stdio entry passes `readOnly: true`:
  mutating tools are omitted from `tools/list` **and** rejected on call. Pass
  `readOnly: false` only when the application deliberately exposes mutations.
  `ndigo verify`'s `route-parity` check follows the same rule: every read-only
  `@toolMapping` must be listed, mutating tools are expected to be hidden (the
  report says how many).
- **Per-call policy.** `authorize(call)` decides each call — returning `false`
  refuses it as an `isError` tool result, never a protocol failure — and
  `confirm(call)` returns the sentence a person must confirm. MCP has no
  confirmation round-trip, so a confirmed call is refused with
  `Needs a person: …` unless an `authorize` policy accepts it. Both run after
  the visibility policy and before argument binding.
- **Stdio vs shared surfaces.** Over stdio the host is the local operator, so a
  policy can trust the launch (`authorize: () => true`). A registry shared with
  a copilot or another untrusted host should admit only read-only tools
  (`authorize: ({ tool }) => tool.annotations?.readOnlyHint === true`). A
  read-only registry needs no policy for the mutating tools it hides, and
  calling one of those raises `MCPToolDeniedError` with the surface reason
  instead of the unknown-tool error. **Guarded read-only tools still need
  `authorize`.** Route guards never run for tool calls, so a read-only
  `@toolMapping` whose handler carries `@authenticated`/`@authorized`/
  `@authorizedScopes` still fails `MCPToolRegistry.from(..., { readOnly: true })`
  at construction unless an `authorize` policy is supplied. Make that policy
  enforce the same access rule, or stop projecting the guarded handler as a
  tool.
- **Consequential tools.** `@toolMapping({ consequential: true })` projects
  `destructiveHint` and pairs with `confirm`; `consequential: false` is the
  neutral declaration for a non-destructive mutation (an append), and
  `idempotent: true` projects `idempotentHint` for a call that is safe to
  repeat. `readOnly` and `consequential` together are rejected. The full hint
  mapping across hosts is in
  [The Agent Operate Contract](agent-operate-contract.md#3-one-declaration-mapped-hints).
- **Secret results.** `@toolMapping({ secret: ['field.path'] })` replaces the
  declared result fields with the shared `<redacted>` sentinel before the
  result leaves the registry.
- **OAuth 2.1.** Serve `protectedResourceMetadata(...)` beside the endpoint and
  let `AuthRouteGuard` validate the bearer token, `@authorized` roles, and
  `@authorizedScopes` scopes. The guard denies before the transport runs.
- **Limits.** Apply per-tool or per-principal budgets through
  `@ndigo/rate-limit`; wrap downstream calls in `@circuitBreaker` / `@retry`.
- **Telemetry.** Every call emits one `execute_tool <name>` span with
  `gen_ai.tool.name`, `gen_ai.tool.call.id`, and `gen_ai.tool.call.source` (the
  invoking surface: `stdio`, `http`, or `agent` from the `@ndigo/ai` loop);
  outbound HTTP spans nest under it. A policy
  refusal is marked with `gen_ai.tool.call.denied` — an expected outcome, so
  the span does not become an error.
- **Audit.** Log the tool name and principal in an interceptor; never log
  arguments that may carry secrets.

```ts
export const metadata = protectedResourceMetadata({
    resource: 'https://api.example.test/mcp',
    authorizationServers: ['https://auth.example.test'],
    scopesSupported: ['tools.read'],
});
```

`scopesSupported` is advertised [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html) metadata and is enforced with
`@authorizedScopes(...)` on the handler. The guard reads the `scope` (OAuth
2.0 string), `scp` (Azure AD array/string), or `scopes` (custom array) claim
into the principal and denies with 403 when a required scope is missing. A
scope requirement also implies authentication.

```ts
@getMapping('/tools/orders')
@authorizedScopes('tools.read')
@toolMapping({ name: 'list_orders', readOnly: true })
listOrders(): readonly Order[] {
    return ORDERS;
}
```

**Shared HTTP route auth.** The interceptor chain protects the `/mcp` route;
tool calls still rely on the registry `authorize` policy. Both cookie-session
and bearer routes work:

- **Cookie session.** Install `NodeSessionRouteHandlerInterceptor(sessionStore)`
  then `AuthRouteGuard(authServer, sessionToken, 'credentials', { wwwAuthenticate: null })`,
  where `sessionToken` reads `getNodeRequest(route)?.cookies?.[SESSION_COOKIE]`.
  `wwwAuthenticate: null` makes a `401` omit `WWW-Authenticate: Bearer` so an
  MCP client does not start an OAuth flow the app does not implement. Do not
  serve `protectedResourceMetadata` on a cookie-only route; add a bearer
  adapter if OAuth is required.
- **Bearer/OAuth.** Use a bearer extractor with `AuthRouteGuard` and
  `@authorizedScopes`; serve `protectedResourceMetadata` beside the route.
- **Any-of-ranks.** `@authorized('observer')` is exact membership and stacked
  decorators are ANDed. For "observer or above", put `@authenticated` on the
  route and check `hasAnyRole` in the handler (the method here is on the
  `/mcp` controller from §3):

```ts
@requestMapping('/')
@authenticated
@parameters({ route: routeValue(), principal: requestSessionValue('principal', { required: true }) })
async mcp(route: Route, principal: Principal): Promise<void> {
    if (!principal.hasAnyRole('observer', 'responder', 'commander')) {
        throw new ApplicationError('Forbidden', {
            disposition: 'client',
            problemStatus: { code: 403, text: 'Forbidden' },
            problemType: 'urn:ndigo:auth:forbidden',
        });
    }
    await this.#resolveEndpoint().handle(route);
}
```

**Denial shapes and headers.** Tests and clients see:

- Guard `401` — `application/problem+json`
  `{ "type": "urn:ndigo:unauthorized", "title": "Unauthorized", "status": 401, "error": "Unauthorized" }`
  plus `WWW-Authenticate: Bearer` by default (`wwwAuthenticate: null` omits it;
  a string overrides it). `denial.body` fields fold into the problem.
- Guard `403` — `{ "type": "urn:ndigo:forbidden", "title": "Forbidden", "status": 403, "error": "Forbidden" }`.
- Handler `403` from the rank check above — `ApplicationError` renders
  `{ "type": "urn:ndigo:auth:forbidden", "title": "Forbidden", "status": 403, "detail": "Forbidden" }`
  (different `type` from the guard's `urn:ndigo:forbidden`, and `detail`
  instead of `error`).

## 5. MCP Apps

An MCP App is a tool plus a `ui://` document the host renders in a sandboxed
iframe. Link the tool with `ui` (a `ui://` URI, including the spec's
server/path form such as `ui://orders/catalogue`), then build the document:

```ts
const ORDERS_SHELL = '<main id="orders-app"><h1>Orders</h1><table id="orders"></table></main>';

export const ordersUi = createUiResource({
    uri: 'ui://orders/catalogue',
    name: 'Orders',
    description: 'The order catalogue rendered by an MCP Apps host.',
    trustedMarkup: true,
    body: ORDERS_SHELL,
    css: 'table { border-collapse: collapse; }',
    script: '/* render ui/notifications/tool-result into #orders with textContent */',
    csp: { connectDomains: ['https://api.example.test'] },
    permissions: { clipboardWrite: {} },
});
```

- `createUiResource` inlines CSS and one script into a self-contained document
  and rejects `</style>` / `</script>` breakouts. `csp` entries are origins
  (http/https/ws/wss, no path or fragment); `domain` is a host name, not a URL.
- `body` is HTML-escaped by default. For a UI that renders tool data, use a
  module-constant static shell with `trustedMarkup: true` and write every
  dynamic value from the inline script with `textContent` — never interpolate
  tool results into HTML.
- SEP-1865 splits metadata: tool `_meta.ui` carries `resourceUri` and
  `visibility` (`@toolMapping({ ui: { resourceUri, visibility: ['model', 'app'] } })`);
  resource `_meta.ui` carries `csp`, `permissions` (an object map like
  `{ clipboardWrite: {} }`), `prefersBorder`, and `domain`. `csp` belongs on
  `createUiResource`, not the tool link.
- `createMcpServer` validates every tool's `_meta.ui.resourceUri` against the
  supplied `uiResources` at creation, so a typo fails at startup. The inspect
  manifest exposes the link as `toolUi` on the mapping row; `ndigo verify`'s
  route-parity check compares it with `tools/list`, confirms the URI is in
  `resources/list`, and reads it back as `text/html;profile=mcp-app`.
- `uiResources` are static: `resources/read` matches the exact URI and returns
  the prebuilt document. There is no per-request/dynamic resource hook —
  render request- or tool-specific data client-side from
  `ui/notifications/tool-result` or `tools/call`, and register a separate
  `uiResource` anywhere the static HTML itself must differ.
- Testing: `connectMcpServer` from `@ndigo/test` links a real MCP client to
  `createMcpServer` over the SDK in-memory transport — no stdio spawn and no
  direct `@modelcontextprotocol/sdk` dependency — for `tools/list`, `tools/call`,
  `resources/list`, and `resources/read`. See
  [Integration Testing](testing.md#mcp-app-ui-documents) for the jsdom recipe
  that evaluates a `createUiResource` inline module script.
- The server advertises `io.modelcontextprotocol/ui`, serves the document as
  `text/html;profile=mcp-app`, and returns `CallToolResult` payloads: a
  handler result becomes `{ content: [{ type: 'text', text: string | JSON }] }`,
  and the UI receives that same shaped payload in `ui/notifications/tool-result`
  (and from its own `tools/call`). Parse `content[0].text` as JSON for object
  or array payloads; a string result is raw text; check `isError` first:

```ts
function payloadOf(result: {
    readonly isError?: boolean;
    readonly content?: readonly { readonly type: string; readonly text?: string }[];
}): unknown {
    if (result.isError === true) return null;
    const text = result.content?.find((block) => block.type === 'text')?.text;
    if (text === undefined) return null;
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}
```

- Import the browser-safe `@ndigo/mcp/apps` subpath for the View side: it
  exports `MCPAppBridge`, `MCP_APP_PROTOCOL_VERSION` (`'2026-01-26'`),
  `MCP_APP_METHODS`, and the typed message shapes for `ui/initialize`,
  tool-input/result/cancelled, host-context-changed, size-changed, teardown,
  `tools/call`, and `ping`. Bundle the UI entry and pass its script to
  `createUiResource` (or load it in the iframe): register listeners before
  `connect()`, then call `connect()`, which runs the handshake and sends
  `ui/notifications/initialized`. `callTool(name, args)` proxies `tools/call`;
  `sendSizeChanged({ width, height })` reports size; `onTeardown` hooks are
  awaited before answering `ui/resource-teardown`; the bridge answers `ping`
  itself. The `@ndigo/mcp` README carries the full method/message-type table.
- Declare every external origin in `csp`; never use `*`.
- Pass the resource to both transports: `startStdioServer(registry, {
   uiResources })` and `new MCPHTTPEndpoint(registry, { uiResources })`.

## 6. A2UI

A2UI is a representation, not a runtime dependency: the handler returns an
array of A2UI 1.0 messages and content negotiation picks it. The `a2ui`
capability (`ndigo add a2ui`, verified by `ndigo verify --capability a2ui`)
wires the sample report and resolver below into an app.

```ts
export function orderSurfaceMessages(): readonly unknown[] {
    return [
        { version: '1.0', createSurface: { surfaceId: 'orders', catalogId: 'ndigo-ui' } },
        {
            version: '1.0',
            updateComponents: {
                surfaceId: 'orders',
                components: [{ id: 'root', component: 'Switch', checked: true }],
            },
        },
    ];
}

@requestMapping('/reports')
export class ReportController {
    @getMapping('/orders')
    orders(): ModelAndView {
        return new ModelAndView('orders', orderSurfaceMessages());
    }
}
```

Register the resolver so `orders` has two representations. JSON stays first,
so an unopinionated `Accept: */*` keeps the JSON default. The app owns **one**
`viewResolvers()` collection entry and composes every resolver into it: two
single `viewResolver` entries are last-write-wins, and the loser's routes 404.

```ts
@configuration
export class AgentLabConfiguration {
    @entry()
    viewResolvers(): ViewResolver[] {
        const manager = new ContentNegotiationManager([
            new PathExtensionContentNegotiationStrategy(
                new Map([
                    ['json', MediaTypes.APPLICATION_JSON],
                    ['a2ui', MediaTypes.APPLICATION_A2UI_JSON],
                ])
            ),
        ]);
        const resolver = new ContentNegotiationViewResolver(manager);
        const jsonOrders: ViewResolver = {
            resolveViewName: async (name: string) => (name === 'orders' ? new JSONView() : null),
        };
        resolver.viewResolvers = [jsonOrders, a2uiViewResolver('orders')];
        // Compose the rest of the app's resolvers here too (e.g. the EJS pages).
        return [resolver];
    }
}
```

The `a2ui` capability exports its resolver as `createA2UIViewResolver()` for
exactly this composition step; it does not register an entry of its own.

```bash
curl -s localhost:3210/reports/orders -H 'accept: application/a2ui+json'
```

The client renders the messages with `<nd-a2ui-surface>` from the ndigo-ui
design system's registry:

```ts
const surface = document.querySelector<NdA2UISurface>('#a2ui-demo');
surface.messages = orderSurfaceMessages();
```

The catalog is the security model: the surface renders only components the
application installed (`ndigo.ui.json` + `ui.lock.json`). An unknown component
sets `data-error` and emits `nd-a2ui-error` instead of rendering. Tell the
agent what it may use with `ndigo ui catalog --json` or the `get_catalog` MCP
tool on `ndigo ui mcp`; both resolve the installed
`node_modules/@ndigo/ui/registry.json` offline first, and fall back to
`--registry <source>` when that package is absent.

Display components render alongside the interactive ones: the A2UI `Text`
component maps to `nd-text` (heading and body runs through `variant`) and
`Card` maps to `nd-card`, so an agent surface can compose real content, not
just controls.

## 7. WebMCP

A browser element exposes a handler as a WebMCP tool with the same
`@parameters` + `validatedBy` metadata the HTTP route uses. The method needs no
`@routeMapping`: a bare `@parameters` method resolves as the dispatcher's
`'route'` mapping kind.

```ts
import { parameters, queryValue, validatedBy } from '@ndigo/dispatcher';
import { AsWebMCPElement, webMcpToolForHandler, type WebMCPTool } from '@ndigo/view-webcomponent';
import { z } from 'zod';

interface CatalogueItem {
    name: string;
}

export class WebMCPDemo extends AsWebMCPElement(HTMLElement) {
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

customElements.define('web-mcp-demo', WebMCPDemo);
```

`ndigo add webmcp` writes a starter `src/webmcp-tools.ts` (the tagged element,
handler projection, and `webMcpToolForHandler`) plus a `webmcp:verify` script;
`ndigo verify --capability webmcp` runs it. It complements `agent-surface`:
MCP exposes Node dispatch handlers through `@toolMapping`, WebMCP exposes
browser handlers through `webMcpToolForHandler`, and both share `@parameters` +
`validatedBy`.

- **Options.** `webMcpToolForHandler({ handler, method, name, description, readOnly?, annotations?, exposedTo? })`
  projects one decorated method into an `AgentTool` / `WebMCPTool`. Arguments
  are passed positionally in declaration order (every argument up to the last
  mapped one must be declared in `@parameters`), and the execute context's
  `AbortSignal` is appended as the final argument so a trailing undeclared
  `signal: AbortSignal` parameter can observe cancellation.
- **Minification trap.** `@parameters` maps keys to arguments by parsing
  `Function.prototype.toString()`. Minifying or renaming handler parameters
  breaks projection (`webMcpToolForHandler` throws when a mapped name is not
  found); keep WebMCP handler parameter names intact in production builds and
  test the built bundle.
- **Hand-built neutral tools.** When a bridge or service does not use the
  adapter, build an `AgentTool` from `@ndigo/core` directly: plain JSON Schema,
  validation inside `execute`, `signal.throwIfAborted()` on cancellation, and
  `AgentToolDeniedResult` for policy refusals (see
  [The Agent Operate Contract](agent-operate-contract.md#8-neutral-agenttool-authoring)).
- **Schema projection.** `validatedBy(schema, extractor)` supplies both the
  JSON Schema (`z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' })`,
  top-level `$schema` stripped) and runtime validation. Zod constructs that
  cannot be represented as JSON Schema (for example `z.date()` or
  `z.custom(...)`) throw while the tool is built. Extractor-only parameters
  skip runtime validation and platform conversion and get a fallback schema
  from `convertType?.target`.
- **Required and defaults.** A property is required when the extractor sets
  `required: true` or the Zod schema's input projection marks it required (for
  example `z.string()`). `.optional()` and `.default(...)` are optional unless
  the extractor also requires them.
  Extractor `defaultValue` is neither projected nor applied — use
  `validatedBy(z.string().default('20'), queryValue('limit'))`, which projects
  the default, omits `limit` from `required`, and applies it at call time.
- **Annotations and `readOnly` precedence.** `annotations` passes the neutral
  `AgentToolAnnotations` hints (`readOnlyHint`, `untrustedContentHint`,
  `consequentialHint`, `idempotentHint`, `debugging`) through. When `readOnly`
  is supplied it overwrites `annotations.readOnlyHint` (both `true` and
  `false`); omit `readOnly` to keep the annotation. The projected tool always
  carries an `annotations` object (`{}` when no hint is set).
- **`exposedTo`.** Lists secure origins allowed to call a tool from a
  cross-origin embedding. Omit it for the host's same-origin default; the
  page's own origin need not be listed. The adapter strips `exposedTo` from the
  tool definition and passes it as `registerTool(tool, { exposedTo })`.
- **Lifecycle.** `AsWebMCPElement` calls `webMcpTools()` on connect and
  registers through `document.modelContext.registerTool`; `disconnectedCallback`
  disposes the registration, and a reconnect registers again. Browsers without
  WebMCP get `{ supported: false, dispose() {} }` without throwing.
- **Async registration boundary.** `connectedCallback` does not await the
  registration, but the element exposes `webMcpRegistrationState`
  (`disconnected`/`registering`/`registered`/`unsupported`/`failed`) and
  `webMcpRegistrationReady()` (resolves with the registration handle, or
  `undefined` when disconnected before settling or failed). Tests await that
  promise instead of waiting on macrotasks. A handle that resolves after the
  element already disconnected is disposed immediately.
- **Failures.** A rejecting registration rolls back partial registrations and
  rejects the host call; on an element it reaches `webMcpRegistrationFailed(error)`
  (default logs a warning via `@ndigo/log`; override to surface it, and a
  throwing hook is caught and logged).
- **Visibility is DOM connectivity, not route/CSS visibility.** A hidden tool
  element or a route that hides a container instead of unmounting it leaves
  its tools registered. Remove/unmount the element to unregister its tools.
- **Plain elements and data.** `AsWebMCPElement` accepts any `HTMLElement`
  base. `this.applicationContext` exists only on `AbstractWebComponent`
  mounted by a view target that set it; plain `HTMLElement` views use ordinary
  properties. The hidden-child pattern is: create the tool element, assign its
  data property (e.g. `tools.incidents = incidents`), append it (so
  `connectedCallback` registers with data in place), and remove it when the
  view unmounts. The handler reads the live property; only the set of tools
  needs `webMcpTools()` at connect time. Append the tool element once per
  mount: recreating it in both a `set model` render and `connectedCallback`/
  `onConnect` registers duplicate tool names, which the strict recorder (and a
  real host) rejects — rollback can leave zero active tools.
- **Cancellation modes.** `provideWebMcpTools(tools, options)` and
  `declareWebMcpTool(tool, options)` take an external `options.signal`: aborting
  it cancels the registration, but it stays caller-owned. `dispose()` aborts
  only the adapter's internal controller, unregisters the tools, and never
  aborts a caller-supplied signal. A failed registration aborts the internal
  controller to roll back partial tools and leaves the external signal
  untouched. An already-aborted signal with a supported host registers nothing
  and returns `{ supported: true, dispose() {} }` (absent host:
  `{ supported: false, dispose() {} }`). `webMcpToolForHandler` does not
  validate or invoke the handler when the execute signal is already aborted.
  `webMcpAgentHost` exposes the same lifecycle through the neutral
  `AgentToolHost` contract.
- **Errors and policy denials.** Invalid arguments throw `ParameterConversionError`
  synchronously from `execute` before the handler runs, with a
  `ZodValidationError` `cause` carrying `.issues`; tests use a `try`/`catch` or
  `Promise.resolve().then(() => tool.execute(...))`. (The fallback schema check
  throws `TypeError: WebMCP argument '<key>' does not match its schema: …`.)
  Handler exceptions propagate. For a policy refusal return
  `webMcpDenied(reason)` → `{ isError: true, content: [{ type: 'text', text }] }`
  instead of throwing; a host refusing registration rejects it (or calls the
  element hook), and a host refusing a call reports its own refusal.
- **Host typings and testing.** `ModelContext`, `ModelContextTool`, and
  `ModelContextRegisterOptions` live in `@ndigo/core`; importing
  `@ndigo/view-webcomponent` re-exports them and augments the optional
  `Document.modelContext` (not in `lib.dom` yet). `@ndigo/test` ships
  `installModelContext()` — a strict recording host with `tools` (active
  `{ tool, options }` by name; duplicate names reject), `call(name, args,
  { signal, origin })`, removal on `signal` abort, `exposedTo` origin
  enforcement, and an idempotent `restore()`. `bootBrowserEntry({
  modelContext: true })` and `bootWebApplication(..., { modelContext: true })`
  install/restore it and expose `page.modelContext` /
  `harness.modelContext`; `bootBrowserEntry` also passes `{ modelContext }` to
  the entry callback while it runs, and `bootWebApp` has no DOM mount. Await
  `element.webMcpRegistrationReady()` rather than a macrotask. For neutral
  `AgentToolHost`/`AgentBridge` tests, `@ndigo/test` also ships
  `RecordingAgentToolHost` (`tools`, `registrations`, `calls`, signals,
  duplicate rejection, optional `beforeRegister` slow-host hook). The neutral
  conformance contract is `AgentToolHost` / `AgentTool` in `@ndigo/core`; see
  the [`@ndigo/view-webcomponent` README](../../packages/ndigo-view-webcomponent/README.md#webmcp-tools)
  for a complete test example.

## 8. Prove the parity

The parity test is mechanical: generate the OpenAPI document from the same
dispatcher tables and compare each operation's parameters and body with the
tool's `inputSchema`.

```ts
const tables = dispatcher.handlerMappings.filter((mapping) => 'getHandlerMethods' in mapping);
const document = new OpenAPISpecGenerator().generate(tables as RouteMappingTable[]);
const tools = await registry.listTools();
```

`packages/ndigo-mcp/test/parity.spec.ts` proves the projection itself;
[apps/20-ndigo-agent-lab/test/parity.spec.ts](https://github.com/ndigo/ndigo/blob/main/apps/20-ndigo-agent-lab/test/parity.spec.ts) proves the demo wiring (tool list,
`_meta.ui`, the `lookup_order`schema against the generated operation, and A2UI
serialization). The ndigo-ui design system's conformance suite covers
installed-component rendering and unknown-component rejection.

## See also

- Package references: [`@ndigo/mcp`](../../packages/ndigo-mcp/README.md),
  [`@ndigo/view`](../../packages/ndigo-view/README.md),
  [`@ndigo/view-webcomponent`](../../packages/ndigo-view-webcomponent/README.md)
- [Views & Content Negotiation](views-and-content-negotiation.md)
- [UI Components & Integration](component-integration.md)
- [Model Context Protocol](https://modelcontextprotocol.io/) — the tool and app surface Ndigo projects into
- [RFC 9728 — OAuth 2.0 Protected Resource Metadata](https://www.rfc-editor.org/rfc/rfc9728.html) — the metadata advertised beside the endpoint
- [The Ndigo CLI](ndigo-cli.md)
- [AI Agents & Streaming](ai-agents.md)
- [Capabilities for Authoring Agents](capabilities-for-authoring-agents.md)
- [The Agent Operate Contract](agent-operate-contract.md)
- Reference app: [apps/20-ndigo-agent-lab](https://github.com/ndigo/ndigo/tree/main/apps/20-ndigo-agent-lab)
