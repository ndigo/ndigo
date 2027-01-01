# @ndigo/test

> Integration test harness for Ndigo — in-process MockHTTP request dispatch without binding a port.

Ndigo integration test harness — **MockHTTP**-style, socket-free request dispatch for testing Ndigo applications end-to-end (dispatcher → interceptors → argument resolvers → handler → JSON/view response) without binding a port. Tests boot the real pipeline in-process and assert on the HTTP response instead of hand-fabricating stubbed contexts.

## Installation

```bash
pnpm add -D @ndigo/test
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
// @vitest-environment node
import { describe, test, beforeAll, afterAll, expect } from 'vitest';
import { bootNodeApp, MockHTTP } from '@ndigo/test';
import { TodoController } from '../src/todo-controller';

describe('Todo API', () => {
    let mockHTTP: MockHTTP;
    let close: () => void;

    beforeAll(() => {
        const app = bootNodeApp([TodoController]); // boots context + dispatcher
        mockHTTP = new MockHTTP(app);
        close = app.close;
    });

    afterAll(() => close());

    test('GET /todos lists items', async () => {
        const res = await mockHTTP.get('/todos').exec();
        expect(res.response.status).toBe(200);
        expect(res.json()).toEqual([{ text: 'buy milk', checked: false }]);
    });

    test('POST /todos binds the JSON body', async () => {
        const res = await mockHTTP.post('/todos').body({ text: 'write docs' }).exec();
        expect(res.json()).toEqual({ text: 'write docs', checked: false });
    });

    test('unknown route yields 404', async () => {
        const res = await mockHTTP.get('/nope').exec();
        expect(res.response.status).toBe(404);
    });
});
```

`bootNodeApp` accepts `@configuration` classes (registered via `context.register`) or plain `@getMapping` controller classes (stored by class name).

## Usage

### How it works

`NodeDispatcher.render()` reads the response from `route.attributes[NODE_RESPONSE_ATTRIBUTE]` and writes through `HTTPResponseViewTarget`. MockHTTP builds the same `Route` + `NodeRequest` a real HTTP request would, swaps the real `ServerResponse` for an in-memory `ResponseSink`, and dispatches — so behavior matches a real HTTP hit with no socket, no process, no port.

Interceptor denials are finalized by the same helper as the live `NodeHTTPServerAdapter`: a guard's bare `denialOf(403)` yields the `403` `application/problem+json` document, a `401` adds the `WWW-Authenticate: Bearer` challenge (`denial.wwwAuthenticate` overrides it or `null` omits it on cookie-session routes), any `denial.body` fields are folded into that problem document (canonical `type`/`title`/`status` stay framework-owned on 401/403), a `redirect` denial yields `302` + `Location`, and an interceptor that already ended the response is left untouched.

Render-phase dispatch errors are finalized by the same helper too: a failure the dispatcher records on the route (view resolution, content negotiation, a view that throws) produces the same status and problem document as the live adapter — an unresolvable view is a `404`, a `NotAcceptableError` a `406 application/problem+json`, any other render failure a `500`.

### Running a `beforeStart` hook

`bootNodeApp` is synchronous and skips the platform's `beforeStart` hook. When a
suite needs the production boot steps (migrations, interceptor registration),
use `bootNodeAppWithHooks`:

```ts
import { DATA_SOURCE } from '@ndigo/orm';
import { migrateOnBoot } from '@ndigo/orm-drizzle';
import { bootNodeAppWithHooks } from '@ndigo/test';

const app = await bootNodeAppWithHooks([AppConfiguration], {
    beforeStart: async (context) => {
        await migrateOnBoot({ dataSource: context.getValue(DATA_SOURCE), dir: 'db/migrations' });
        installAuthInterceptors(context);
    },
});
```

The hook runs once after refresh; a throw closes the app and rethrows.

### Cookie jar

`MockHTTP` can carry cookies between requests: pass `{ cookies: true }` and
every response's `Set-Cookie` values are stored and sent on later requests
(per-request `.cookies()` values still win):

```ts
const mockHTTP = new MockHTTP(app, { cookies: true });

await mockHTTP.post('/login').body({ user: 'ada' }).exec(); // Set-Cookie: session=...
const me = await mockHTTP.get('/me').exec(); // Cookie: session=...
```

The jar is exposed as `mockHTTP.cookies` (`CookieJar | null`): assert on it
with `toRecord()` / `get()` / `has()`, or feed it directly with
`absorb('theme=dark; Path=/')`. It is off by default.

### Socket testing

`startNodeServer` starts the app's managed HTTP server (boot with
`{ properties: { 'server.port': 0 } }` for an ephemeral port), and
`SocketTestClient` connects to a WebSocket endpoint with handshake
headers/cookies:

```ts
const app = bootNodeApp([ChatConfiguration], { properties: { 'server.port': 0 } });
const server = await startNodeServer(app);

const socket = await SocketTestClient.connect(`ws://${server.origin}/ws/rooms/lobby`, {
    cookies: { session: 'token-1' },
});
socket.send({ text: 'hello' }); // strings as text, anything else JSON
console.log(await socket.nextMessage()); // string for text, Uint8Array for binary
socket.close();
console.log((await socket.closed).code); // 1000

await server.close();
app.close();
```

`messages()` is the async-iterable form of `nextMessage()`; `headers` carries
any other handshake header (an explicit `cookie` header wins over `cookies`).

### Testing a `createWebApplication` app

`bootWebApplication` boots the browser preset against a jsdom document: the
real hash router, dispatcher, and DOM view target, with an optional `fetch`
stub and full page restoration on `destroy()`:

```ts
// @vitest-environment jsdom
import { bootWebApplication } from '@ndigo/test';
import '../src/app-view'; // @tagMapping registers the custom element before boot

const harness = await bootWebApplication([AppConfiguration], {
    fetch: async () => new Response(JSON.stringify({ ok: true })),
    init: { initialPath: '/app' }, // any createWebApplication option
});

expect(harness.router.route).toBe('/app');
expect(harness.container).toBe(document.getElementById('app'));

harness.destroy(); // destroys the app, restores fetch, markup, and hash
```

`harness` exposes the real `app`, `context`, `dispatcher`, `router`,
`viewTarget`, and `container`. Import view modules before booting: the first
navigation creates the view element by tag name, and an unregistered tag stays
unupgraded.

### Hand-rolled browser entries

`bootBrowserEntry` is the jsdom lane for plain entry scripts (`web/*.ts`) that
are not Ndigo controllers. It installs server-rendered markup, stubs the
network, runs the entry, and restores the page (markup, `fetch`/`EventSource`,
and `location.hash`) even when the entry throws. Booting the same entry twice
works with `vi.resetModules()` between boots — `@tagMapping` treats a same-named
re-registration as a module re-evaluation instead of throwing:

```ts
// @vitest-environment jsdom
import { beforeEach, test, vi } from 'vitest';
import { bootBrowserEntry } from '@ndigo/test';

// The entry is imported through the module cache: without a reset the second
// boot is a no-op that reuses the first boot's listeners.
beforeEach(() => {
    vi.resetModules();
});

test('the observer dashboard tolerates the role-gated form being absent', async () => {
    const page = await bootBrowserEntry({
        markup: '<main id="app"></main>', // what an observer's server render contains
        fetch: async () => new Response('[]'),
        entry: () => import('../web/dashboard'),
    });

    expect(page.document.querySelector('#app')?.children.length).toBeGreaterThan(0);
    page.close();
});

test('the editor dashboard wires the create form when it is present', async () => {
    const page = await bootBrowserEntry({
        markup: '<main id="app"><form id="create-form"></form></main>',
        fetch: async () => new Response('[]'),
        entry: () => import('../web/dashboard'),
    });

    expect(page.document.querySelector('#create-form')).not.toBeNull();
    page.close();
});
```

`fetch` defaults to a stub that rejects every request, so an entry that reaches
the network fails loudly instead of hitting it; pass `fetch`/`eventSource`/`webSocket`
to provide doubles. Document/body attributes (`data-*`, `lang`) from a full
server document are copied with the markup — `document.body.dataset` reads
what the live page reads — and restored on `close()`. The entry is a callback
(`() => import(…)`) so the import
resolves from the test file through its bundler; a synchronous throw or a
rejected import fails the test.

### Testing FACE components under jsdom

jsdom 31 implements `attachInternals()` without FACE form participation
(`setFormValue`/`setValidity`/`form`, `FormData`, `form.elements` membership).
`installFormAssociatedFixture()` fills that gap and returns a restore function;
append the form to `document.body` so the mixin's `connectedCallback` binds its
reset listener:

```ts
// @vitest-environment jsdom
import { installFormAssociatedFixture } from '@ndigo/test';

const restore = installFormAssociatedFixture();
const form = document.createElement('form');
form.innerHTML = '<rating-input name="rating" value="5"></rating-input>';
document.body.append(form);
const input = form.querySelector('rating-input') as HTMLElement & { value: string };
input.value = '9';
new FormData(form).get('rating'); // '9'
form.reset(); // restores the authored default through the mixin
restore();
```

The fixture adds `form`/`labels`/`setFormValue`/`setValidity` to
`ElementInternals`, wraps `FormData` and `form.elements` to include associated
FACE elements, and restores the original jsdom APIs on cleanup. See
[Accessibility](../../docs/guides/accessibility.md#face-controls-under-jsdom)
for the complete recipe.

### Testing WebMCP tools

`document.modelContext` is not in `lib.dom` yet. `installModelContext()` installs
a recording WebMCP host that records active tools, honors registration `signal`
abort, enforces `exposedTo` for cross-origin calls, invokes tool handlers, and
restores the previous `document.modelContext`:

```ts
// @vitest-environment jsdom
import { installModelContext } from '@ndigo/test';

const modelContext = installModelContext();
await modelContext.registerTool({
    name: 'echo',
    description: 'Echo a value.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    execute: (args) => args['value'],
});
console.log(modelContext.tools.size); // 1
console.log(await modelContext.call('echo', { value: 'hi' })); // 'hi'
modelContext.restore();
```

`modelContext.tools` maps active tool names to `{ tool, options }` (the
registered definition and its `signal`/`exposedTo` options);
`modelContext.call(name, args, { origin?, signal? })` triggers the tool and
rejects a cross-origin `origin` not listed in `exposedTo`.

For browser apps, opt `modelContext: true` into `bootWebApplication` or
`bootBrowserEntry`: each installs a recorder before boot/entry, restores it on
`destroy()`/`close()`, and returns it as `harness.modelContext` /
`page.modelContext`. `bootBrowserEntry` also passes the typed recorder into the
entry callback as `entry: async ({ modelContext }) => …`, so the entry can
register/inspect tools while it runs without casting `document.modelContext`.
WebMCP element registration is asynchronous but observable through
`element.webMcpRegistrationState` and `await element.webMcpRegistrationReady()`
(no macrotask wait needed). `installModelContext()` is strict: a duplicate active
tool name rejects rather than overwriting, so render a tool element once per
mount (prefer the model setter over re-rendering in `connectedCallback`):

```ts
// @vitest-environment jsdom
import { bootWebApplication } from '@ndigo/test';
import type { ModelContext } from '@ndigo/view-webcomponent';

const harness = await bootWebApplication([], { modelContext: true });
const context: ModelContext | undefined = document.modelContext;
await context?.registerTool({
    name: 'ping',
    description: 'Report that the page is alive.',
    inputSchema: { type: 'object' },
    execute: () => 'pong',
});
console.log(await harness.modelContext?.call('ping')); // 'pong'
harness.destroy();
```

For an entry with its own model context, use the callback argument:

```ts
const page = await bootBrowserEntry({
    markup: '<main id="app"></main>',
    modelContext: true,
    entry: async ({ modelContext }) => {
        await modelContext?.registerTool({
            name: 'ping',
            description: 'Report that the page is alive.',
            inputSchema: { type: 'object' },
            execute: () => 'pong',
        });
        console.log(await modelContext?.call('ping')); // 'pong'
    },
});
page.close();
```

`bootWebApp` uses `MemoryViewTarget` (no DOM mount), so WebMCP elements do not
connect there; use `bootWebApplication`, `bootBrowserEntry`, or append the
element to `document.body` directly. See the
[`@ndigo/view-webcomponent` WebMCP docs](../ndigo-view-webcomponent/README.md#webmcp-tools)
for the element and handler projection and the `webmcp` capability.

### Testing MCP servers in-process

`connectMcpServer(server)` links an MCP SDK `Client` to a server over
`InMemoryTransport`. The helper owns the `@modelcontextprotocol/sdk`
dependency, so an application test never imports it directly and never spawns
an stdio process:

```ts
import { createMcpServer, MCPToolRegistry } from '@ndigo/mcp';
import { connectMcpServer } from '@ndigo/test';

const registry = MCPToolRegistry.from({ getMappingEntries: () => [] });
const { client, close } = await connectMcpServer(createMcpServer(registry));
try {
    console.log((await client.listTools()).tools); // []
} finally {
    await close();
}
```

Use it for `tools/list`, `tools/call`, `resources/list`, and `resources/read`
against the `createMcpServer` server (including `ui://` MCP Apps resources);
`close()` is idempotent. See the
[Integration Testing guide](../../docs/guides/testing.md#in-process-mcp-servers)
for the complete example and the jsdom recipe for testing a `createUiResource`
inline module script.

For a mounted Streamable HTTP endpoint, `connectMcpHttp(url, options?)` uses
the SDK's HTTP transport and returns the same `{ client, close }` pair. It
handles `Accept`/`Content-Type`, SSE `event: message` framing, and JSON response
mode, so the test needs no direct `@modelcontextprotocol/sdk` dependency:

```ts
import { connectMcpHttp } from '@ndigo/test';

const { client, close } = await connectMcpHttp('http://127.0.0.1:3210/mcp', {
    headers: { Cookie: '__Host-ndigo-session=…' }, // optional cookie/bearer auth
});
try {
    console.log((await client.listTools()).tools.map((tool) => tool.name));
} finally {
    await close();
}
```

Pass `headers` for cookie-session or bearer-protected routes and `fetch` to
inject an in-process/custom transport; `close()` is idempotent.

### Recording a neutral AgentTool host

`RecordingAgentToolHost` implements the neutral `AgentToolHost`/`AgentBridge`
registration contract without DOM or WebMCP. It tracks active tools, every
registration's options and `active` flag, and every call's arguments, signal,
result, or error; it rejects duplicate active names, honors registration
signals, and offers a `beforeRegister` hook for slow-host/async cases:

```ts
import { RecordingAgentToolHost } from '@ndigo/test';

const host = new RecordingAgentToolHost();
const registration = await host.registerTools([
    {
        name: 'echo',
        description: 'Echo a value.',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
        execute: (args, { signal }) => {
            signal.throwIfAborted();
            return args['value'];
        },
    },
]);
console.log(await host.call('echo', { value: 'ok' }), host.tools.has('echo')); // 'ok' true
console.log(host.registrations[0]?.active, host.calls[0]?.result); // true 'ok'
registration.dispose();
console.log(host.tools.size, host.registrations[0]?.active); // 0 false
```

### Accessibility checks with axe-core

`@ndigo/test` bundles `axe-core` and exports `runAxe(context, options?)` plus
the underlying `axe` engine. `runAxe` disables the layout-dependent
`color-contrast` and `region` rules for jsdom; option `rules` merge over those
defaults. Apps that already depend on `@ndigo/test` need no extra package.

```ts
// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { runAxe } from '@ndigo/test';

test('screen is axe-clean', async () => {
    document.body.innerHTML = '<main><h1>Incidents</h1><button type="button">New</button></main>';
    const results = await runAxe(document.body);
    expect(results.violations).toEqual([]);
});
```

Use `import { axe } from '@ndigo/test'` for custom reporters or real-browser
runs with the full rule set.

### Not included

- No browser for `MockHTTP` (use Playwright for E2E; `MockWebClient` for jsdom).
- No real listener by default.
- No assertion library — MockHTTP returns shaped values for Vitest's `expect`.

## API

Complete generated reference (all exports): [`api/`](api/README.md) (run `pnpm doc:api`).

- **`bootNodeApp(sources: Function[], options?: BootNodeAppOptions): NdigoTestApp`** — boots a real `MetadataConfigApplicationContext` with `NodeAutoConfiguration`, wires the handler mapping + dispatcher. Returns `{ context, dispatcher, close }`. `options.processors` is the test-side equivalent of `ApplicationBuilder.processors(...)`, which is how a suite advises entries with `@ndigo/advice` rules.
- **`bootNodeAppWithHooks(sources, options?): Promise<NdigoTestApp>`** — boots like `bootNodeApp`, then awaits `options.beforeStart(context)` (the `createNodeApplication` seam), closing the app if the hook throws.
- **`cachedBootNodeApp(sources, options?)` / `releaseCachedNodeApp(sources, options?)`** — same-sources dedupe within a worker: multiple suites booting the same sources share one context (ref-counted; released via `releaseCachedNodeApp` or `app.close()`). The cache key includes the processor count, so an advised app is never handed to a caller that asked for an unadvised one — callers needing distinct advice sets should use `bootNodeApp` directly.
- **`MockHTTP(dispatcher | app, init?)`** — socket-free request client. Methods `get/post/put/delete/patch/query`, then fluent `.query()/.body()/.headers()/.cookies()/.session()`, then `.exec()` → `MockResult`. `init.cookies: true` turns on the cross-request cookie jar (`mockHTTP.cookies`).
- **`MockResult`** — `{ response, route, json(), text() }`. `response` is a `MemoryResponse` `{ status, headers, body, completed }`.
- **`startNodeServer(app)`** — starts the managed HTTP server; returns `{ origin, port, server, close() }`.
- **`SocketTestClient.connect(url, init?)`** — WebSocket test client whose handshake carries `headers`/`cookies`; `send()`, `nextMessage()`, `messages()`, `close()`, `closed`.
- **`bootBrowserEntry(options)`** — installs server-rendered markup (document/body attributes included) and optional `fetch`/`EventSource`/`WebSocket` stubs plus an opt-in recording `document.modelContext` (`modelContext: true`), passes `{ modelContext }` to the entry callback, runs a hand-rolled browser entry, and returns the page with an idempotent `close()` and `page.modelContext`.
- **`RecordingAgentToolHost`** — recording neutral `AgentToolHost` (`tools`, `registrations`, `calls`, `call(name, args?, { signal? })`, `registerTools`, optional `beforeRegister` slow-host hook); rejects duplicate names, honors/cancels registration signals, and never aborts a caller signal.
- **`bootWebApplication(sources, options?)`** — boots the real `createWebApplication` preset in jsdom (`markup`, `fetch`, `init`, `modelContext`); returns the app, its `container`, and an idempotent `destroy()` that restores the page (and `harness.modelContext` when requested).
- **`installModelContext()`** — installs a recording `document.modelContext` (`tools`, `call`, `restore`); honors `signal` abort, `exposedTo` origin scope, and restores the previous property.
- **`connectMcpServer(server, options?)`** — links an MCP SDK `Client` to an MCP server over `InMemoryTransport`; returns `{ client, close }` (`close()` idempotent) for in-process `tools/list`, `tools/call`, `resources/list`, and `resources/read` tests without spawning a process or importing the SDK directly.
- **`connectMcpHttp(url, options?)`** — connects an MCP SDK `Client` to a Streamable HTTP endpoint with SSE/JSON handling, optional `headers` and custom `fetch`; returns the same idempotent `{ client, close }` pair without a direct SDK dependency.
- **`installFormAssociatedFixture()`** — jsdom FACE fixture: adds `form`/`labels`/`setFormValue`/`setValidity` to `ElementInternals`, includes FACE elements in `FormData`/`form.elements`, and returns a restore function.
- **`runAxe(context, options?)` / `axe` / `AXE_JSDOM_OPTIONS`** — accessibility checks over `axe-core` with jsdom-safe rule defaults; `axe` is the underlying engine for custom runs.
- **`delay(ms)`** — shared promise-based timing helper for specs awaiting real or fake timers; re-exported from `@ndigo/util` (where packages the harness itself depends on import it directly).

## Development

```bash
pnpm --filter @ndigo/test build:lib
pnpm --filter @ndigo/test test
```

## See Also

- [apps/03-ndigo-todo-web](../../apps/03-ndigo-todo-web/README.md) — harness-driven controller/pipeline tests

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
