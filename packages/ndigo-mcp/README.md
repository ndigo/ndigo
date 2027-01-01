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
  HTTP-only.
- The HTTP endpoint is an ordinary dispatcher route, so the interceptor chain
  (auth, rate limit, CSRF, feature gates) runs before the transport sees the
  request.

### Streamable HTTP

Mount one route; every HTTP method reaches the same endpoint:

```ts
import { MCPHTTPEndpoint } from '@ndigo/mcp';
import { requestMapping } from '@ndigo/dispatcher';
import type { InspectManifest } from '@ndigo/inspect';
import type { MCPToolRegistry } from '@ndigo/mcp';
import type { Route } from '@ndigo/router';

declare const registry: MCPToolRegistry;
declare const manifest: InspectManifest;

class McpController {
    readonly #endpoint = new MCPHTTPEndpoint(registry, { inspect: manifest });

    @requestMapping({ value: '/mcp' })
    async mcp(route: Route): Promise<void> {
        await this.#endpoint.handle(route);
    }
}
```

The endpoint is stateless: each request gets a fresh transport. It requires the
Node platform adapter because Streamable HTTP owns the raw request/response.

OAuth 2.1 protected-resource metadata is available as
`protectedResourceMetadata({ resource, authorizationServers, scopesSupported })`
(RFC 9728). Pair it with `AuthRouteGuard` for bearer validation and scopes; the
guard denies before the transport runs.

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
    @toolMapping({ name: 'get_orders', readOnly: true, ui: 'ui://orders/catalogue' })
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
  when declared, `visibility` (`'model'` and/or `'app'`).
- **Resource metadata** (`_meta.ui` on `resources/list` and `resources/read`)
  carries `csp`, `permissions`, `prefersBorder`, and `domain`. `permissions` is
  an object map (`{ clipboardWrite: {} }`) with the allowlisted keys `camera`,
  `microphone`, `geolocation`, and `clipboardWrite`; `visibility` never appears
  on a resource.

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

### Resources, prompts, and telemetry

`createMcpServer(registry, { inspect })` exposes the inspect manifest as
`ndigo://manifest`, `ndigo://routes`, and `ndigo://config` resources, plus the
`ui://` MCP Apps resources registered through `uiResources`. **Application-defined
resources are not supported** — `MCPServerInit` has no `resources` option, so an
app cannot register its own resource URIs. **Prompts are not supported either**:
`prompts/list` always returns `[]`.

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
