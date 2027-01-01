# Integration Testing

Unit tests prove a function works; integration tests prove the request pipeline works. The test harness boots a real application context and dispatcher, then sends requests without opening a port — interceptors, binding, validation, handlers, and view resolution all run. Tests assert on a shaped in-memory response.

**Use for:** route-level behavior, interceptor chains, and error contracts.

**Not for:** isolated logic (use plain unit tests) or end-to-end browser flows (use [Playwright](https://playwright.dev)).

`@ndigo/test` provides `bootNodeApp`, `MockHTTP`, and the timing helpers.

**Audience:** All application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) or [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views)

## What you'll learn

- Boot a real application with `bootNodeApp`.
- Drive requests through `MockHTTP`.
- Test browser apps with `MockWebClient`.
- Test MCP App UI documents and MCP servers in-process.
- Use the timing helpers for async work.
- Know what the harness deliberately is not.

## 1. Boot the application

`bootNodeApp(sources)` accepts `@configuration` classes (registered with the
context) and/or plain controller classes (stored by class name for the handler
mapping). It wires `NodeAutoConfiguration`, the handler mapping, and the
dispatcher, returning `{ context, dispatcher, close }`:

```ts
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { bootNodeApp, MockHTTP } from '@ndigo/test';
import type { NdigoTestApp } from '@ndigo/test';
import { TodoController } from '../src/todo-controller';

describe('Todo API', () => {
    let app: NdigoTestApp;
    let http: MockHTTP;

    beforeAll(() => {
        app = bootNodeApp([TodoController]); // register the sources
        http = new MockHTTP(app);
    });

    afterAll(() => app.close()); // closes the context
});
```

`app.context` is the live `MetadataConfigApplicationContext` — reach in for
entries (`app.context.getValue(...)`), or pass `@configuration` classes that
register them.

`bootNodeApp(sources, { processors, properties })` covers both test seams.
`processors` registers entry processors before refresh, the test-side equivalent
of `ApplicationBuilder.processors(...)` — that is how a suite wires
`@ndigo/advice` rules, since a declared annotation on an unadvised instance is
inert. `properties` adds dotted or nested keys to the environment before
refresh, the seam for "this test turns the flag on" (or pins a port):

**Configuration properties and `@refreshScope` work like real boot.**
`bootNodeApp` runs boot's post-refresh pass on `sources`: a
`@configurationProperties` class binds from the environment and is stored as
the entry named `camelCaseName(class)` (`NotificationConfig` →
`notificationConfig`; an existing `@entry` of that name is overwritten by the
bound instance), and a `@refreshScope` class rebinds on
`environment.refresh()` — the previous instance is torn down when it is
`Destroyable`:

```ts
const app = bootNodeApp([NotificationConfig], {
    properties: { notifications: { webhookUrl: 'https://first.test/hook' } },
});
const environment = app.context.environment as ConfigurableEnvironment;
environment.getPropertySources().addFirst('test:override', {
    notifications: { webhookUrl: 'https://second.test/hook' },
});
environment.refresh(); // notificationConfig rebinds to the new URL
```

What `bootNodeApp` still skips relative to the production boot: `@when*`
conditions are not evaluated (every passed source is registered), no config
files are loaded (the environment holds platform defaults plus
`options.properties`), no config server is wired, and the call is synchronous
(`beforeStart` runs only through `bootNodeAppWithHooks`).

`bootNodeApp` is synchronous and skips the platform's `beforeStart` hook. When
a suite needs the production boot steps in one call, `bootNodeAppWithHooks`
awaits it after refresh:

```ts
const app = await bootNodeAppWithHooks([TodoConfiguration], {
    beforeStart: async (context) => {
        await migrateOnBoot({ dataSource: context.getValue(DATA_SOURCE), dir: 'db/migrations' });
        installAuthInterceptors(context);
    },
});
```

A throw from the hook closes the app and rethrows, so a failed migration never
leaks an open context.

```ts
import { hasAnnotation, interception } from '@ndigo/advice';
import { CachedMethodInterceptor, cachedSpec } from '@ndigo/cache';

const app = bootNodeApp([TodoConfiguration], {
    processors: [interception([{ when: hasAnnotation(cachedSpec), use: new CachedMethodInterceptor() }])],
    properties: { 'feature.checkout': true, server: { port: 0 } },
});
```

`cachedBootNodeApp` takes the same options and keeps advised and unadvised apps
apart in its cache; callers needing two different advice sets of the same length
should use `bootNodeApp` directly.

### Reuse one booted context across suites

Booting is the expensive part. `cachedBootNodeApp(sources, options?)` returns the **same**
app for repeated calls with the same sources within a Vitest worker
(ref-counted); `releaseCachedNodeApp(sources, options?)` (or `app.close`) drops
one reference and closes on the last:

```ts
import { cachedBootNodeApp, releaseCachedNodeApp, MockHTTP } from '@ndigo/test';

const app = cachedBootNodeApp([TodoController]); // boots once per worker
// ... suite A ...
releaseCachedNodeApp([TodoController]); // suite B's cachedBootNodeApp reuses it
```

Vitest isolates modules per file by default, so the cache is per file. Sharing
one context across spec files requires `isolate: false` — a deliberate
trade-off, since a shared mutable context lets suites interfere.

## 2. Drive requests with `MockHTTP`

Construction takes the booted app (or a bare dispatcher). The fluent request
builder mirrors the adapter's request surface:

| Step     | Methods                                                                                                   |
| :------- | :-------------------------------------------------------------------------------------------------------- |
| Method   | `get(path)`, `post(path)`, `put(path)`, `delete(path)`, `patch(path)`, `query(path)`                      |
| Mutate   | `.query({...})`, `.body({...})`, `.rawBody(...)`, `.headers({...})`, `.cookies({...})`, `.session({...})` |
| Dispatch | `.exec` → `Promise<MockResult>`                                                                           |

```ts
const res = await http.get('/todos').query({ filter: 'active' }).exec();
const created = await http.post('/todos').body({ text: 'write docs' }).exec();
const secured = await http.get('/me').headers({ Authorization: 'Bearer t' }).exec();
```

`MockResult` is `{ response, route, json, text }`; `response` is a
`MemoryResponse` (`{ status, headers, body, completed }`):

```ts
expect(created.response.status).toBe(200);
expect(created.json()).toEqual({ text: 'write docs', checked: false });
expect(res.response.headers['content-type']).toContain('application/json');
```

Because the real interceptor chain runs, denials behave exactly as they do over
HTTP: a guard's `denialOf(403)` yields the `403` `application/problem+json`
document, a `401` adds the `WWW-Authenticate: Bearer` challenge, a denial
`body`'s fields appear in that problem document (`denialOf(403, { body: { error:
'not allowed' } })` adds `error: 'not allowed'`), and a `redirect` denial
yields `302` + `Location`.

Render-phase failures are finalized the same way as the live adapter, so a
view-resolution or negotiation error produces its real status and problem
document instead of an empty `200`: an unresolvable view is `404`, a
`NotAcceptableError` is `406 application/problem+json`, and a view that throws
is `500`.

```ts
const denied = await http.get('/admin').exec();
expect(denied.response.status).toBe(403);
expect(denied.json()).toMatchObject({ status: 403 });
```

### Multipart uploads

`rawBody(bytes)` sends a pre-serialized body verbatim. When the `Content-Type` is
`multipart/form-data`, `MockHTTP` streams the bytes through the real busboy parser
before dispatch, so `fileValue`/`requestPart` bind exactly as they do over HTTP:

```ts
const BOUNDARY = '----NdigoTestBoundary';
const body = Buffer.from(
    [
        `--${BOUNDARY}`,
        'Content-Disposition: form-data; name="file"; filename="hello.txt"',
        'Content-Type: text/plain',
        '',
        'Hello, multipart world!',
        `--${BOUNDARY}--`,
        '',
    ].join('\r\n'),
    'utf-8'
);

const res = await http
    .post('/api/upload')
    .rawBody(body)
    .headers({ 'content-type': `multipart/form-data; boundary=${BOUNDARY}` })
    .exec();

expect(res.response.status).toBe(200);
```

Pass `multipartLimits` to the `MockHTTP` constructor to exercise the parser's limits
(`new MockHTTP(app, { multipartLimits: { maxFileSize: 1024 } })`); a breach surfaces as
the same `413` problem the live adapter writes.

### Real HTTP streaming (SSE) and ephemeral ports

`MockHTTP` runs in-process and completes the response before returning, so it
cannot prove the first SSE frame reaches the client before the stream ends. For
incremental framing, boot the real Node server and read `response.body`
progressively.

`createNodeApplication` reads `PORT` before configured `server.port`
properties, so `port: 0` alone is not enough when the shell exports `PORT` —
set `PORT=0` for an OS-assigned port, read the bound port from `app.port`, and
restore the environment in `afterAll`. Disable signal handlers
(`shutdown: false`) and disable config-file discovery (`configFiles: false`)
for isolation, and use a temp directory for file/SQLite state that is removed
only after `app.close()`:

```ts
// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeApplication, type NodeApplication } from '@ndigo/platform-node';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { AppConfiguration } from '../src/app-configuration';

describe('SSE over real HTTP', () => {
    let app: NodeApplication;
    let baseUrl: string;
    let dataDir: string;
    let previousPort: string | undefined;

    beforeAll(async () => {
        dataDir = mkdtempSync(join(tmpdir(), 'my-app-test-'));
        previousPort = process.env.PORT;
        process.env.PORT = '0'; // NodeAutoConfiguration reads PORT before server.port
        app = await createNodeApplication([AppConfiguration], {
            shutdown: false,
            configFiles: false,
            properties: { 'db.path': join(dataDir, 'test.db') }, // ephemeral state
        });
        baseUrl = `http://127.0.0.1:${app.port}`;
    });

    afterAll(async () => {
        await app.close(); // server + context before removing temp files
        if (previousPort === undefined) delete process.env.PORT;
        else process.env.PORT = previousPort;
        rmSync(dataDir, { recursive: true, force: true });
    });

    test('the first SSE frame arrives before the run finishes', async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prompt: 'hello' }),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        expect(response.headers.get('x-accel-buffering')).toBe('no');

        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        const first = await reader.read();
        expect(first.done).toBe(false);
        expect(first.value).toContain('event: text-delta');
        await reader.cancel(); // closes the socket; the requestSignalValue() source aborts
    });
});
```

To make incremental arrival deterministic, inject a fake `AIModel` (or fake
agent) whose generator yields its first `text-delta` and then waits on a test
gate before yielding the rest; the client can assert the first frame before
releasing the gate. `reader.cancel()` also exercises client-disconnect
cancellation through `requestSignalValue()`.

## 3. Browser applications

For browser apps (jsdom), `bootWebApp` (async) wires the real
`BrowserDispatcher` plus a `MemoryViewTarget` that captures the rendered view:

```ts
// @vitest-environment jsdom
import { bootWebApp, MockWebClient } from '@ndigo/test';

const app = await bootWebApp([TodoConfiguration]);
const browser = new MockWebClient(app);
await browser.dispatch('/account/settings');

expect(app.viewTarget.lastRender?.model).toEqual({ section: 'settings' });
app.close();
```

`MockWebClient.dispatch(path)` returns the captured render — the output
element plus the model — and records it on `app.viewTarget`, so you can
assert the view a route renders, not just the response.

An app that installs `viewTargeters` chooses its own destinations: a matched
targeter sends the output to its target and the capture stays empty, which
`dispatch` reports with a hint. Assert the real destination in jsdom, or
render a result that carries an explicit `ModelAndView.viewTarget`
([View Targeting](view-targeting.md) §8). The capture is reset
per dispatch, so a redirected render can never surface as the previous
result.

### Testing a `createWebApplication` app

When the test should exercise the real preset (DOM root, hash router, real
rendering instead of a capture target), use `bootWebApplication`. It boots
`createWebApplication` against a jsdom document, optionally replacing `fetch`,
and restores the page on `destroy()`:

```ts
// @vitest-environment jsdom
import { bootWebApplication } from '@ndigo/test';
import '../src/app-view'; // side effect: @tagMapping registers the custom element

const harness = await bootWebApplication([AppConfiguration], {
    fetch: async (url) => new Response(JSON.stringify({ ok: true })),
    init: { initialPath: '/app' }, // any createWebApplication option
});

await harness.router.navigate('/app/items/42');
expect(harness.container.innerHTML).toContain('item 42');

harness.destroy(); // restores fetch and the previous markup/hash
```

Import the view modules before booting: the preset's first navigation creates the
view element by tag name, and an unregistered tag stays unupgraded.

### Hand-rolled browser entries

Plain entry scripts (`web/*.ts`) are not controllers, so `MockWebClient` does
not cover them. `bootBrowserEntry` runs one against server-rendered markup in
jsdom:

```ts
// @vitest-environment jsdom
import { bootBrowserEntry } from '@ndigo/test';

const page = await bootBrowserEntry({
    markup: '<main id="app"></main>',
    fetch: async () => new Response('[]'),
    entry: () => import('../web/dashboard'),
});
page.close();
```

An entry that throws at import (a missing role-gated element, for example)
fails the test; `fetch` defaults to a rejecting stub so unstubbed network calls
are visible. Pass `eventSource` to double `EventSource`. `page.close()` restores
the markup, the `fetch`/`EventSource` globals, and `location.hash`; booting the
same entry twice works with `vi.resetModules()` between boots because
`@tagMapping` treats a same-named re-registration as a module re-evaluation.

The entry is imported through the module cache: a second boot in the same test
file reuses the first one's module instance (and listeners). Call
`vi.resetModules()` before each boot when tests need a fresh entry.

### WebMCP tools

`document.modelContext` is not in `lib.dom`; `@ndigo/view-webcomponent` augments
`Document` with the optional contract (the `ModelContext` types live in
`@ndigo/core` and are re-exported there). For element tests, `installModelContext()`
from `@ndigo/test` installs a recording host that removes tools on `signal`
abort, enforces `exposedTo` on `call(name, args, { origin })`, and restores the
previous property on `restore()`. `bootWebApplication` and `bootBrowserEntry`
accept `modelContext: true` and expose the recorder as `harness.modelContext` /
`page.modelContext`; `bootBrowserEntry` also passes the typed recorder to the
entry callback as `entry: async ({ modelContext }) => …`. `AsWebMCPElement`
exposes `webMcpRegistrationState` (`disconnected`/`registering`/`registered`/
`unsupported`/`failed`) and `webMcpRegistrationReady()`; await that instead of a
macrotask:

```ts
// @vitest-environment jsdom
import { bootWebApplication } from '@ndigo/test';
import type { WebMCPElement } from '@ndigo/view-webcomponent';
import '../src/app-view'; // connects the element that implements webMcpTools()

const harness = await bootWebApplication([AppConfiguration], {
    modelContext: true,
    init: { initialPath: '/app' },
});
const view = harness.container.querySelector('app-view') as WebMCPElement | null;
await view?.webMcpRegistrationReady();
const result = await harness.modelContext?.call('search_catalogue', { query: 'tea' });
console.log(view?.webMcpRegistrationState, harness.modelContext?.tools.has('search_catalogue'), result);
harness.destroy(); // restores document.modelContext
```

`installModelContext()` is strict: it rejects a duplicate active tool name
rather than silently overwriting it. Do not recreate a child tool element in
both `set model` and `connectedCallback`/`onConnect` — the second mount
registers duplicate names, the strict recorder rejects it, and rollback can
leave zero active tools. Render children once from the model setter (or guard
with a rendered flag) and append the tool element once per mount. Permissive
test fakes that overwrite on duplicate hide this failure; use the shipped
recorder.

`bootWebApp` uses a `MemoryViewTarget` and does not mount the element, so WebMCP
elements never connect there; use `bootWebApplication`, `bootBrowserEntry`, or
append the element to `document.body` directly. See the
[`@ndigo/view-webcomponent` WebMCP section](../../packages/ndigo-view-webcomponent/README.md#webmcp-tools)
for the projection and lifecycle details and the `webmcp` capability.

### Neutral AgentTool hosts

`RecordingAgentToolHost` tests the neutral `AgentToolHost`/`AgentBridge`
contract without DOM, WebMCP, or a hand-written stub host. It records active
tools, registration options and `active` state, and every call (args, signal,
result, or error); duplicate active names reject, registration signals remove
their tools, and `beforeRegister` models a slow host:

```ts
import { RecordingAgentToolHost } from '@ndigo/test';

const host = new RecordingAgentToolHost();
const registration = await host.registerTools([
    {
        name: 'echo',
        description: 'Echo a value.',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
        execute: (args) => args['value'],
    },
]);
console.log(await host.call('echo', { value: 'ok' }), host.registrations[0]?.active); // 'ok' true
registration.dispose();
console.log(host.tools.size, host.calls[0]?.result); // 0 'ok'
```

### MCP App UI documents

`createUiResource` defaults to `<script type="module">`. jsdom does not execute
module scripts even with `runScripts: 'dangerously'`, so the recipe is to
extract the inline script and evaluate it yourself with
`runScripts: 'outside-only'` and `window.eval`. This works for a
self-contained script (no `import` statements or top-level `await`); bundle
the UI entry first (for example with esbuild) and pass the built source as
`script`, or use a real headless host when the document needs module imports.
The `jsdom` package ships no TypeScript declarations: declare the surface used
(`JSDOM`, `runScripts`, `window.eval`) in a test ambient file, or install its
types package.

```ts
// @vitest-environment node
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';
import { createUiResource } from '@ndigo/mcp';

const resource = createUiResource({
    uri: 'ui://orders/catalogue',
    name: 'Orders',
    trustedMarkup: true,
    body: '<main id="orders"></main>',
    script: 'window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/ready" }, "*");',
});

function inlineModuleScript(html: string): string {
    const match = /<script type="module">\n([\s\S]*?)\n\s*<\/script>/u.exec(html);
    if (match?.[1] === undefined) throw new Error('no inline module script');
    return match[1];
}

test('runs the inlined module script against a fake host', () => {
    const dom = new JSDOM(resource.html, { runScripts: 'outside-only', url: 'https://app.test/' });
    try {
        const posted: unknown[] = [];
        dom.window.parent.postMessage = (message: unknown) => {
            posted.push(message);
        };
        dom.window.eval(inlineModuleScript(resource.html));
        expect(posted).toEqual([{ jsonrpc: '2.0', method: 'ui/notifications/ready' }]);
    } finally {
        dom.window.close();
    }
});
```

In jsdom `window.parent === window`; replacing `window.parent.postMessage`
captures View → Host traffic, while `window.postMessage(message, '*')` delivers
Host → View messages. For the protocol itself, `MCPAppBridge` reads only
`event.data` and posts through a structural window/host, so tests can pass fake
`window`/`host` objects and deliver message events directly without jsdom. Do
not switch `scriptType` to `'classic'` purely for tests: keep the default
module document and evaluate the extracted script so the test runs the same
document the host receives.

### Form-associated components (FACE)

jsdom 31 does not implement FACE form participation (`ElementInternals` lacks
`setFormValue`/`setValidity`/`form`, `FormData` omits custom elements, and
`form.reset()` does not call `formResetCallback`). `installFormAssociatedFixture`
from `@ndigo/test` installs the missing behavior for a jsdom test file and
returns a restore function:

```ts
// @vitest-environment jsdom
import { afterAll, beforeAll, expect, test } from 'vitest';
import { installFormAssociatedFixture } from '@ndigo/test';
import '../src/rating-input'; // defines the FACE component

let restore: () => void;
beforeAll(() => {
    restore = installFormAssociatedFixture();
});
afterAll(() => restore());

test('FACE control participates in FormData and form.reset', () => {
    const form = document.createElement('form');
    form.innerHTML = '<rating-input name="rating" value="5"></rating-input>';
    document.body.append(form); // connectedCallback binds the reset listener
    const input = form.querySelector('rating-input') as HTMLElement & { value: string };

    input.value = '9';
    expect(new FormData(form).get('rating')).toBe('9');
    expect([...form.elements]).toContain(input);

    form.reset();
    expect(input.value).toBe('5');
    form.remove();
});
```

The fixture adds `form`, `labels`, `setFormValue`, and `setValidity` to
`ElementInternals`, wraps `FormData` and `form.elements` to include associated
FACE elements, and restores the previous globals when the restore function
runs. The mixin itself listens for the owning form's `reset` event, so reset
works with or without the fixture once the element is connected; see
[Accessibility](accessibility.md#face-controls-under-jsdom) for the browser
release-gate note.

### Accessibility checks (axe-core)

`@ndigo/test` bundles `axe-core` and exports `runAxe(context, options?)` with
jsdom-safe defaults (`color-contrast` and `region` disabled because jsdom has
no layout). No separate accessibility dependency is required in an app that
already depends on `@ndigo/test`:

```ts
// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { runAxe } from '@ndigo/test';

test('screen is axe-clean', async () => {
    document.body.innerHTML = '<main><h1>Incidents</h1><button type="button">New</button></main>';
    expect((await runAxe(document.body)).violations).toEqual([]);
});
```

`import { axe } from '@ndigo/test'` exposes the underlying engine for custom
reporter options or real-browser/Playwright runs; see
[Accessibility](accessibility.md#7-testing) for the full release-gate policy.

### Capturing logs

The logger factory has a `memory` backend for tests: entries are captured with
their fields instead of written to the console, so no `console.info` spy is
needed.

```ts
import { LoggerFactory, getLogger, getCapturedLogEntries, clearCapturedLogEntries } from '@ndigo/log';

const saved = LoggerFactory.snapshot(); // type + threshold + per-name overrides
try {
    LoggerFactory.setType('memory');
    getLogger('checkout').info('order placed', { orderId: 'ord_123' });

    getCapturedLogEntries()[0]?.attributes; // { orderId: 'ord_123' }
    clearCapturedLogEntries();
} finally {
    LoggerFactory.restore(saved); // exact previous configuration — unlike reset()
}
```

`LoggerFactory.reset()` returns to the defaults and drops threshold, context-aware,
and per-name overrides; `snapshot()`/`restore()` puts back exactly what was
there before the spy. `LoggerFactory.getType()` reports the current type.

## 4. Timing helpers

`delay(ms)` is a shared promise-based helper for specs that await real or fake
timers (re-exported from `@ndigo/util`). Use it instead of ad-hoc `setTimeout`
promises so fake-timer suites stay deterministic.

### In-process MCP servers

`connectMcpServer(server)` from `@ndigo/test` creates a real MCP SDK `Client`
and links it to the server over `InMemoryTransport`. `@ndigo/test` carries the
`@modelcontextprotocol/sdk` dependency, so an application test needs no direct
SDK import, port, or child process. Pass the server from `createMcpServer` to
exercise `tools/list`, `tools/call`, `resources/list`, and `resources/read`:

```ts
// @vitest-environment node
import { createMcpServer, createUiResource, MCPToolRegistry } from '@ndigo/mcp';
import { connectMcpServer } from '@ndigo/test';
import { expect, test } from 'vitest';

test('serves the tools and MCP App resource in-process', async () => {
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

`close()` is idempotent and closes both sides. Use this for tool and resource
tests; keep the stdio spawn pattern below only when testing the actual
`src/mcp.ts` process entry (process lifecycle, stdio framing, or
`ndigo verify`-style probes).

For a mounted Streamable HTTP endpoint, `connectMcpHttp(url, options?)` returns
the same client/close pair using the SDK HTTP transport. SSE framing,
`Accept`/`Content-Type`, and JSON response mode are handled for you; pass
`headers` for cookie or bearer auth and `fetch` to inject a custom transport:

```ts
import { connectMcpHttp } from '@ndigo/test';

const { client, close } = await connectMcpHttp('http://127.0.0.1:3210/mcp', {
    headers: { Cookie: '__Host-ndigo-session=…' },
});
try {
    expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('lookup_order');
} finally {
    await close();
}
```

### Stdio MCP servers and process trees

A suite that drives the app's stdio MCP server (`"mcp": "tsx src/mcp.ts"`)
must stop the **whole process tree**, not just the direct child. App scripts
run through wrapper layers (`pnpm → sh → tsx → node`), so
`child.kill('SIGTERM')` on the wrapper leaves the Node server orphaned on every
run. Prefer a direct runtime invocation (`node --import tsx src/mcp.ts`) and,
on POSIX, spawn detached in its own process group, then signal the group and
await exit:

```ts
const child = spawn(process.execPath, ['--import', tsxLoader, 'src/mcp.ts'], {
    cwd: appDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32', // own process group
});
// ...exercise the MCP handshake over child.stdin/stdout...
if (child.pid === undefined) throw new Error('mcp server did not start');
try {
    process.kill(-child.pid, 'SIGTERM'); // whole group, not just the wrapper
    await waitForExit(child);
} finally {
    if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
}
```

`ndigo verify`'s MCP probe (`probeMcpTools`) uses this pattern: it waits for
the direct child to exit and force-kills any leftover group members before
returning.

## 5. What the harness deliberately is not

- No real listener — sockets are Playwright's job.
- No assertion library — it returns shaped values for Vitest's `expect`.
- No mocking framework — it exercises real entries and real dispatch.

## See also

in-process, socket-free harness.

- Generated API: run `pnpm doc:api` for `@ndigo/test`.
- Demo usage: [apps/03-ndigo-todo-web](https://github.com/ndigo/ndigo/tree/main/apps/03-ndigo-todo-web) —
  harness-driven controller and shell-router specs.

[Back to guides](./README.md)
