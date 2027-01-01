# @ndigo/mcp

> MCP tools projected from Ndigo dispatch metadata — one handler, REST route and agent tool.

An MCP tool is not a second API description. `@toolMapping` opts a handler
method into the agent surface; the tool's JSON Schema is projected from the
same `@parameters` + `validatedBy` metadata that binds the HTTP request. The
same method serves both, and the OpenAPI document and `tools/list` carry
identical schemas.

## Installation

```bash
pnpm add @ndigo/mcp
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

`ndigo add agent-surface` plans an MCP wiring module and the `mcp` script;
`--apply` writes them. The package itself is added by that capability (or by
`pnpm add @ndigo/mcp`).

## Getting Started

Mark a handler as a tool:

```ts
import { getMapping, parameters, pathValue, toolMapping } from '@ndigo/dispatcher';

declare class OrderStore {
    find(id: string): unknown;
}

export class OrdersController {
    readonly #orders = new OrderStore();

    @getMapping('/orders/:id')
    @parameters({ id: pathValue() })
    @toolMapping({ name: 'get_order', readOnly: true, description: 'Read one order.' })
    getOrder({ id }: { id: string }) {
        return this.#orders.find(id);
    }
}
```

Expose the dispatcher's tools over stdio:

```ts
import { MCPToolRegistry, startStdioServer } from '@ndigo/mcp';

const registry = MCPToolRegistry.from(dispatcher, {
    readOnly: process.env['NDIGO_MCP_READ_ONLY'] === 'true',
    // Bind tool arguments through the same resolvers HTTP uses.
    argumentResolvers: context.getValue(ARGUMENT_RESOLVERS),
});
await startStdioServer(registry);
```

## Usage

### Projection

`MCPToolRegistry.from(dispatcher, options)` walks the registered mapping tables
and projects every `@toolMapping` handler:

- **Name** — `options.name` or the snake_case method name.
- **Description** — `options.description` or `METHOD /pattern`.
- **Input schema** — one object property per caller-supplied `@parameters`
  entry, using the `validatedBy` Zod schema (or the extractor's conversion
  target when no schema is attached). Request-context bindings
  (`routeValue`, `requestSessionValue`, `attributeValue`,
  `requestSignalValue`, browser storage/history) stay on the handler for
  HTTP/tool invocation but are omitted from the schema, matching the
  OpenAPI generator's wire-parameter split.
- **Read-only** — `readOnly: true` marks the tool; the default is mutating.
- **Result normalization** — a tool result is normalized before it reaches the
  MCP client: `ModelAndView` becomes its `model ?? null`, `ResponseEntity`
  becomes its `body`, and other values pass through unchanged (`undefined`
  becomes `null`). A `@toolMapping` handler can therefore return
  `new ModelAndView(new ConditionalJSONView(...), dto)` so HTTP gets
  conditional caching while MCP receives the plain `dto` model; the
  `ResponseEntity` check is a brand check, so a plain payload carrying
  `status`/`body` keys is not unwrapped.

### Policy

- `readOnly: true` omits mutating tools from `tools/list` and rejects them on
  call.
- `authorize(call)` runs after the visibility checks and before the handler;
  returning `false` refuses the call as an `isError` tool result, never a
  protocol failure. The callback receives the descriptor, the raw arguments,
  the request id, and `call.confirm` when a confirmation sentence applies.
- `confirm(call)` returns the sentence a person must confirm. MCP has no
  confirmation round-trip, so a confirmed call is refused with
  `Needs a person: …` unless an `authorize` policy accepts it.
- `@toolMapping({ secret: ['field.path'] })` redacts the declared result
  fields with the shared `<redacted>` sentinel before the result leaves the
  registry.
- `argumentResolvers` is the dispatcher's `ARGUMENT_RESOLVERS` entry. Tools
  without parameters work without it; parameterized tools need it to bind
  path/query/header/body values. The registry appends the dispatcher's
  built-in context resolvers (path, matrix, query, request attributes, route
  meta) after the supplied chain, so `routeValue()` and
  `requestSignalValue()` bind during tool calls while staying out of the
  input schema.
- `@whenFeature('flag')` hides the tool unless `isFeatureEnabled(flag)` returns
  true. Without an evaluator, gated tools stay hidden (fail closed).
- **Route guards do not run for tool calls.** Tool invocation runs the handler
  directly, so the interceptor chain above applies to the transport route
  only — `@authenticated`/`@authorized`/`@authorizedScopes` on a tool handler
  would silently not apply. Projecting a guarded handler into a registry
  without an `authorize` policy fails at construction; pass an `authorize`
  policy (the application then owns each call) or keep the guarded handler
  HTTP-only. `readOnly: true` only hides mutating tools — a read-only tool on a
  guarded handler still triggers this check.
- The HTTP endpoint is an ordinary dispatcher route, so the interceptor chain
  (auth, rate limit, CSRF, feature gates) runs before the transport sees the
  request.

### Streamable HTTP

Mount one methodless route; every HTTP method reaches the same endpoint:

```ts
import { MCPHTTPEndpoint } from '@ndigo/mcp';
import { requestMapping } from '@ndigo/dispatcher';
import type { InspectManifest } from '@ndigo/inspect';
import type { MCPToolRegistry } from '@ndigo/mcp';
import type { Route } from '@ndigo/router';

declare const registry: MCPToolRegistry;
declare const manifest: InspectManifest;

class McpController {
    readonly #endpoint = new MCPHTTPEndpoint(registry, {
        name: 'orders',
        version: '1.0.0',
        inspect: manifest,
    });

    @requestMapping({ value: '/mcp' })
    async mcp(route: Route): Promise<void> {
        await this.#endpoint.handle(route);
    }
}
```

`name` and `version` set the `serverInfo` returned by `initialize`; they default
to `'ndigo'` / `'0.0.1'`, matching `createMcpServer` and `startStdioServer`.
`enableJsonResponse: true` answers POST JSON-RPC requests with
`application/json` instead of the default `text/event-stream`.

**Stateless wire contract.** Each request gets a fresh transport, so no
`Mcp-Session-Id` is issued and an `initialize` handshake is not required before
`tools/list` / `tools/call`. The endpoint requires the Node platform adapter
because Streamable HTTP owns the raw request/response.

| Request                       | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :---------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` JSON-RPC               | Requires `Accept` containing both `application/json` and `text/event-stream` (else `406` JSON-RPC `-32000`) and `Content-Type: application/json` (else `415` `-32000`). Requests answer `200 text/event-stream` with `event: message` / `data: {…}` frames (or `200 application/json` with `enableJsonResponse: true`). Notifications and responses answer `202` with an empty body; unknown methods return JSON-RPC `-32601`. |
| `Mcp-Protocol-Version`        | On non-initialize requests, when present it must be a supported version (else `400` `-32000`); omitted means the negotiated default. `initialize` negotiates through `params.protocolVersion`.                                                                                                                                                                                                                                 |
| `GET`                         | `405` with `Allow: POST, DELETE` and JSON-RPC `-32000` — a stateless endpoint has no server-to-client SSE stream to hold open. The SDK `StreamableHTTPClientTransport` treats GET `405` as expected and continues over POST.                                                                                                                                                                                                   |
| `DELETE`                      | Empty `200`.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PUT`, `PATCH`, other methods | `405` with `Allow: POST, DELETE` and JSON-RPC `-32000`.                                                                                                                                                                                                                                                                                                                                                                        |

**Mounted on an Ndigo route.** Build the registry and endpoint lazily per
controller instance after all controller mappings are registered, and cache
them; see the complete `#resolveEndpoint` controller in the
[Agent-Facing Surfaces guide](../../docs/guides/agent-facing-surfaces.md#3-serve-it-over-stdio-and-http).
The dispatcher parses bodies before `MCPHTTPEndpoint.handle` runs: malformed
JSON or a top-level JSON-RPC batch array is rejected as `400
application/problem+json` (`urn:ndigo:malformed-body`) instead of JSON-RPC
`-32700`, and an empty POST body becomes `{}` and answers `400` JSON-RPC `-32700`
(`Invalid JSON-RPC message`). Send one JSON object per POST on a Ndigo route.

OAuth 2.1 protected-resource metadata is available as
`protectedResourceMetadata({ resource, authorizationServers, scopesSupported })`
(RFC 9728). Pair it with `AuthRouteGuard` for bearer validation and scopes; the
guard denies before the transport runs. For a cookie-session route, install
`NodeSessionRouteHandlerInterceptor` and use `AuthRouteGuard` with
`wwwAuthenticate: null` so `401` omits `WWW-Authenticate: Bearer` and MCP
clients do not start an OAuth flow the app does not implement; see the
[Agent-Facing Surfaces guide](../../docs/guides/agent-facing-surfaces.md#4-policy-auth-and-telemetry).

### MCP Apps

Link a tool to an interactive view with `ui`. Resource URIs use the `ui://`
scheme; both a single label (`ui://orders`) and the spec's server/path form
(`ui://weather-server/dashboard-template`, `ui://relay/incidents`) are valid:

```ts
import { createMcpServer, createUiResource } from '@ndigo/mcp';
import { toolMapping } from '@ndigo/dispatcher';
import type { MCPToolRegistry } from '@ndigo/mcp';

declare const registry: MCPToolRegistry;
const ORDERS_SHELL = '<main id="orders-app"><h1>Orders</h1><ul id="orders"></ul></main>';
const ORDERS_SCRIPT = '/* read ui/notifications/tool-result and render into #orders */';

class OrdersTools {
    @toolMapping({
        name: 'get_orders',
        readOnly: true,
        ui: { resourceUri: 'ui://orders/catalogue', visibility: ['model', 'app'] },
    })
    getOrders() {
        /* … */
    }
}

const orders = createUiResource({
    uri: 'ui://orders/catalogue',
    name: 'Orders',
    body: ORDERS_SHELL,
    trustedMarkup: true,
    css: 'main { color: red; }',
    script: ORDERS_SCRIPT,
    csp: { connectDomains: ['https://api.example.test'] },
    permissions: { clipboardWrite: {} },
});
createMcpServer(registry, { uiResources: [orders] });
```

The server advertises `io.modelcontextprotocol/ui`, serves the document as
`text/html;profile=mcp-app`, and follows the SEP-1865 metadata split:

- **Tool metadata** (`_meta.ui` on `tools/list`) carries `resourceUri` and,
  when declared, `visibility` (`'model'` and/or `'app'`). `@toolMapping({ ui })`
  accepts either the `ui://` URI string or `{ resourceUri, visibility }`;
  `csp` and `permissions` are resource metadata and are rejected on the tool
  link — declare them on `createUiResource`.
- **Resource metadata** (`_meta.ui` on `resources/list` and `resources/read`)
  carries `csp`, `permissions`, `prefersBorder`, and `domain`. `permissions` is
  an object map (`{ clipboardWrite: {} }`) with the allowlisted keys `camera`,
  `microphone`, `geolocation`, and `clipboardWrite`; `visibility` never appears
  on a resource.
- `createMcpServer` validates every tool's `_meta.ui.resourceUri` against
  `uiResources` at creation, so a typo or missing `createUiResource` call fails
  loudly instead of advertising a missing document. `@ndigo/inspect` carries
  the same link as `toolUi` on the mapping row, and `ndigo verify`'s
  route-parity check compares manifest `toolUi` with `tools/list`, checks the
  URI appears in `resources/list`, and reads it back as
  `text/html;profile=mcp-app`.

`createUiResource` inlines CSS and a module script into one self-contained
document and rejects `</style>`/`</script>` breakouts. `csp` entries must be
http/https/ws/wss origins (no path, query, credentials, or fragment), and
`domain` is a host name with no wildcard or URL syntax. The host renders the
document in a sandboxed iframe and builds the CSP from the declared domains —
never use a `*` origin.

The document body is escaped by default. For a UI that renders tool data, pass
a module-constant static shell with `trustedMarkup: true` and let the inline
script write every dynamic value with `textContent` (never interpolate tool
results into the HTML); untrusted content should also stay out of
`innerHTML`:

```ts
const ORDERS_SHELL = '<main id="orders-app"><h1>Orders</h1><ul id="orders"></ul></main>';
const ordersUi = createUiResource({
    uri: 'ui://orders/catalogue',
    name: 'Orders',
    body: ORDERS_SHELL,
    trustedMarkup: true,
    script: '/* parse the tool result and render rows with textContent */',
});
```

**Tool result payload.** `createMcpServer` wraps every tool result as the MCP
`CallToolResult` shape:

```ts
{
    content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }];
}
```

The UI receives that same `CallToolResult` as `ui/notifications/tool-result`
(and from its own `tools/call` requests). When the handler returns an object or
array, `content[0].text` is JSON; a string result is raw text, not JSON. Handle
`isError: true` before parsing:

```ts
function ordersFromResult(result: {
    readonly isError?: boolean;
    readonly content?: readonly { readonly type: string; readonly text?: string }[];
}): readonly unknown[] {
    if (result.isError === true) return [];
    const text = result.content?.find((block) => block.type === 'text')?.text;
    if (text === undefined) return [];
    try {
        const payload = JSON.parse(text) as unknown;
        return Array.isArray(payload) ? payload : [payload];
    } catch {
        return [];
    }
}
```

### Browser bridge (`@ndigo/mcp/apps`)

The browser-safe `@ndigo/mcp/apps` subpath ships the View half of the
SEP-1865 channel with no Node imports: `MCPAppBridge`, the protocol version
(`MCP_APP_PROTOCOL_VERSION`, `'2026-01-26'`), the method table
(`MCP_APP_METHODS`), and typed message shapes for the handshake,
notifications, `tools/call`, `ping`, teardown, and size changes. Bundle a UI
entry that imports it and pass the bundled script to `createUiResource` (or
load the same module inside the iframe document):

```ts
import { MCPAppBridge, MCP_APP_METHODS, MCP_APP_PROTOCOL_VERSION } from '@ndigo/mcp/apps';

const bridge = new MCPAppBridge({
    appInfo: { name: 'orders-view', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline'] },
});
bridge.onToolInput(({ arguments: args }) => {
    console.log(args);
});
bridge.onToolResult((result) => {
    console.log(result.isError === true);
});
bridge.onHostContextChanged((context) => {
    console.log(context.theme);
});
bridge.onTeardown(() => {
    // Cleanup hooks are awaited before the bridge answers ui/resource-teardown.
});
const initialized = await bridge.connect();
console.log(initialized.protocolVersion, MCP_APP_PROTOCOL_VERSION, MCP_APP_METHODS.toolResult);
```

Register listeners before `connect()`: it sends `ui/initialize`, awaits the
host result, and then sends `ui/notifications/initialized`. After that:

- Host notifications reach `onToolInput`, `onToolInputPartial`, `onToolResult`,
  `onToolCancelled`, and `onHostContextChanged`; context updates merge into
  `bridge.hostContext` and listeners receive the merged object.
- `bridge.callTool(name, args)` sends `tools/call` and returns the
  `CallToolResult`; `bridge.sendSizeChanged({ width, height })` sends
  `ui/notifications/size-changed`; `bridge.requestTeardown()` sends
  `ui/notifications/request-teardown`.
- The bridge answers the host's `ping` requests with `{}` and runs
  `onTeardown` hooks before answering `ui/resource-teardown` (a failed hook
  returns a JSON-RPC error so the host knows cleanup failed).
- `close()` removes the message listener and rejects pending requests.
- Options: `targetOrigin` (default `'*'`; set the host origin when known) and
  `requestTimeoutMs` (default `15000`; `0` disables the timeout).

| Direction   | Method                                  | Message type(s)                                                  |
| :---------- | :-------------------------------------- | :--------------------------------------------------------------- |
| View → Host | `ui/initialize`                         | `MCPAppInitializeRequest` → `MCPAppInitializeResult`             |
| View → Host | `ui/notifications/initialized`          | `MCPAppInitializedNotification`                                  |
| Host → View | `ui/notifications/tool-input`           | `MCPAppToolInputNotification`                                    |
| Host → View | `ui/notifications/tool-input-partial`   | `MCPAppToolInputPartialNotification`                             |
| Host → View | `ui/notifications/tool-result`          | `MCPAppToolResultNotification`                                   |
| Host → View | `ui/notifications/tool-cancelled`       | `MCPAppToolCancelledNotification`                                |
| Host → View | `ui/notifications/host-context-changed` | `MCPAppHostContextChangedNotification`                           |
| View → Host | `ui/notifications/size-changed`         | `MCPAppSizeChangedNotification`                                  |
| Host → View | `ui/resource-teardown`                  | `MCPAppResourceTeardownRequest` → `MCPAppResourceTeardownResult` |
| View → Host | `ui/notifications/request-teardown`     | `MCPAppRequestTeardownNotification`                              |
| View → Host | `tools/call`                            | `MCPAppCallToolRequest` → `MCPAppCallToolResult`                 |
| View ↔ Host | `ping`                                  | `MCPAppPingRequest`                                              |

`MCPAppHostContext`, `MCPAppHostCapabilities`, `MCPAppAppCapabilities`, and the
JSON-RPC envelope types (`MCPAppJSONRPCRequest`, `MCPAppJSONRPCNotification`,
`MCPAppJSONRPCSuccessResponse`, `MCPAppJSONRPCErrorResponse`) are exported from
the same subpath and root entry for custom hosts, bridges, and tests.

### Testing

`connectMcpServer(server)` from `@ndigo/test` links a real MCP client to the
server over the SDK's in-memory transport — no stdio process spawn and no
direct `@modelcontextprotocol/sdk` dependency in the application:

```ts
import { createMcpServer, createUiResource, MCPToolRegistry } from '@ndigo/mcp';
import { connectMcpServer } from '@ndigo/test';
import { expect, test } from 'vitest';

test('serves tools and the MCP App resource', async () => {
    const registry = MCPToolRegistry.from({ getMappingEntries: () => [] });
    const resource = createUiResource({ uri: 'ui://orders/catalogue', name: 'Orders', body: '' });
    const { client, close } = await connectMcpServer(createMcpServer(registry, { uiResources: [resource] }));
    try {
        expect((await client.listTools()).tools).toEqual([]);
        const { resources } = await client.listResources();
        expect(resources.map((entry) => entry.uri)).toEqual(['ui://orders/catalogue']);
        const read = await client.readResource({ uri: 'ui://orders/catalogue' });
        expect(read.contents[0]?.mimeType).toBe('text/html;profile=mcp-app');
    } finally {
        await close();
    }
});
```

For a mounted Streamable HTTP endpoint, `connectMcpHttp(url, options?)` from
`@ndigo/test` wraps the SDK HTTP client transport — SSE framing and
`Accept`/`Content-Type` are handled, with optional `headers` for cookie/bearer
auth — and returns the same `{ client, close }` pair:

```ts
import { connectMcpHttp } from '@ndigo/test';

const { client, close } = await connectMcpHttp('http://127.0.0.1:3210/mcp');
try {
    console.log((await client.listTools()).tools.map((tool) => tool.name));
} finally {
    await close();
}
```

For the UI side, `createUiResource` defaults to `<script type="module">`,
which jsdom does not execute; the
[Integration Testing guide](../../docs/guides/testing.md#mcp-app-ui-documents)
shows the `runScripts: 'outside-only'` + `window.eval` recipe (or drive the
document in a headless browser when the script needs module imports).

### Resources, prompts, and telemetry

`createMcpServer(registry, { inspect })` exposes the inspect manifest as
`ndigo://manifest`, `ndigo://routes`, and `ndigo://config` resources, plus the
`ui://` MCP Apps resources registered through `uiResources`. The `ndigo://`
resources are served **only when you pass `inspect`** (to `createMcpServer`,
`startStdioServer`, or `MCPHTTPEndpoint`); without it `resources/list` carries
only the `uiResources`. Build the manifest from the same application assembly
the `inspect` script boots so its routes, mappings, and management block match
`ndigo inspect`.

`uiResources` are **static documents**: `resources/read` matches the exact URI
and returns the prebuilt `html`, with no per-request or dynamic resource hook
(`MCPServerInit` has no `resources` callback). Render request- or tool-specific
data client-side from `ui/notifications/tool-result` or `tools/call`; a new
document per request requires a new `uiResource` entry. **Application-defined
resources are not supported** — `MCPServerInit` has no `resources` option, so
an app cannot register its own resource URIs. **Prompts are not supported
either**: `prompts/list` always returns `[]`.

Tool annotations project from `@toolMapping`: `readOnly` → `readOnlyHint`,
`consequential` → `destructiveHint` (declare `consequential: false` for a
non-destructive mutation such as an append), and `idempotent` → `idempotentHint`.

Each tool call emits one `execute_tool <name>` span with `gen_ai.tool.name`,
`gen_ai.tool.call.id`, and `gen_ai.tool.call.source` (the transport: `stdio`
from `startStdioServer`, `http` from `MCPHTTPEndpoint`) attributes; outbound
HTTP spans nest under it.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`).

## Development

```bash
pnpm --filter @ndigo/mcp build:lib
pnpm --filter @ndigo/mcp test
```

## Contributing

See the repository [contributing guide](../../CONTRIBUTING.md).

## License

ISC
