# The Agent Operate Contract

One vocabulary for the four ways an agent meets an application — MCP tools,
WebMCP browser tools, A2UI surfaces, and the in-page bridge — so a declaration,
a safety hint, and a denial mean the same thing wherever the agent enters.

**Use for:** understanding the shared vocabulary across MCP, WebMCP, A2UI, and the in-page bridge.

**Not for:** implementing MCP, WebMCP, or A2UI on their own; see [AI Agents & Streaming](ai-agents.md) and [Agent-Facing Surfaces](agent-facing-surfaces.md) for that, and §7 here for the AgentBridge implementation recipe.

**Audience:** Node · browser · agent tooling · **Prerequisites:** Guides [OpenAPI & API Docs](openapi-and-api-docs.md), [UI Components & Integration](component-integration.md), [AI Agents & Streaming](ai-agents.md), [Agent-Facing Surfaces](agent-facing-surfaces.md) · **Reference package:** `packages/ndigo-core`, `packages/ndigo-mcp`, `packages/ndigo-view-webcomponent`

## What you'll learn

- The vocabulary shared by the bridge, MCP, WebMCP, and A2UI.
- Which safety hint each host can express — and which one it drops.
- How attribution and denial behave on every surface.
- How to implement, mount, and detach an `AgentBridge` over an app service or hidden element.
- Where the UI SDK adapter plugs in without touching application code.

## 1. The vocabulary

| Term           | What it is                                                    | Declared by                                             |
| :------------- | :------------------------------------------------------------ | :------------------------------------------------------ |
| **Tool**       | One callable operation with a JSON Schema and safety hints    | `@toolMapping` (Node), `webMcpToolForHandler` (browser) |
| **Host**       | The agent runtime an adapter registers with                   | `AgentToolHost`                                         |
| **Adapter**    | Maps the neutral contract onto one host                       | `webMcpAgentHost` today; UI SDK later                   |
| **Entity**     | Anything an agent can see and operate in the page             | `AgentEntity`                                           |
| **Snapshot**   | The entity list at one moment                                 | `AgentBridge.snapshot`                                  |
| **Query**      | Label/text/kind filtering over entities and their items       | `AgentBridge.query`                                     |
| **Act**        | Ordered actions applied through the entities' own action APIs | `AgentBridge.act`                                       |
| **Annotation** | A safety hint (`readOnlyHint`, `consequentialHint`, …)        | `AgentToolAnnotations`                                  |
| **Scope**      | Origins allowed to see and execute a browser tool             | `exposedTo`                                             |

Two rules keep the vocabulary honest. A tool is declared once, on the handler;
an adapter never re-describes it. And a **denial is data**, not an exception
(section 5).

## 2. The four surfaces

| Surface      | Entry point                                 | Direction            | Policy owner                              |
| :----------- | :------------------------------------------ | :------------------- | :---------------------------------------- |
| MCP server   | `MCPToolRegistry`, stdio or Streamable HTTP | application → agent  | registry `readOnly`/`authorize`/`confirm` |
| MCP Apps     | `ui` on `@toolMapping` + `createUiResource` | result rendering     | host rendering + app resource             |
| A2UI         | `a2uiViewResolver` over content negotiation | result rendering     | installed-component allowlist             |
| WebMCP       | `webMcpAgentHost`, `webMcpToolForHandler`   | page → browser agent | browser host consent                      |
| Agent bridge | `AgentBridge` in the page                   | page ↔ agent         | adapter + host                            |

MCP, A2UI, and the WebMCP projection share one handler declaration through
`@parameters` + `validatedBy`; [Agent-Facing Surfaces](agent-facing-surfaces.md) covers the projection. This guide covers
what happens to policy once the projection exists.

## 3. One declaration, mapped hints

`AgentToolAnnotations` is the neutral vocabulary. Each host maps what it can and
drops what it cannot — silently converting a hint would be worse than dropping
it.

| Neutral hint           | `@toolMapping`  | MCP descriptor    | WebMCP       | Enforcement                                 |
| :--------------------- | :-------------- | :---------------- | :----------- | :------------------------------------------ |
| `readOnlyHint`         | `readOnly`      | `readOnlyHint`    | pass-through | `readOnly` omits and rejects mutating tools |
| `consequentialHint`    | `consequential` | `destructiveHint` | pass-through | `confirm` asks a person; host may confirm   |
| `idempotentHint`       | `idempotent`    | `idempotentHint`  | pass-through | safe to repeat; hosts may retry             |
| `untrustedContentHint` | — (app-level)   | —                 | pass-through | host sanitization and presentation          |
| `debugging`            | —               | —                 | pass-through | developer-only hosts                        |
| `exposedTo`            | —               | —                 | `exposedTo`  | browser host scopes origins                 |
| `authorize`/`confirm`  | —               | registry options  | host consent | refusal is an `isError` result              |

`readOnly: true` together with `consequential: true` is rejected at decoration
time: a read cannot be hard to reverse. MCP has no field for untrusted content
or developer-only tools, so those hints stop at the bridge; do not smuggle them
into `_meta` under a new name.

## 4. Attribution

Every MCP tool call is a span. `gen_ai.tool.call.id` carries the transport's
request id; `gen_ai.tool.call.source` names the invoking surface — `stdio` or
`http` for MCP transports, and `agent` when the `@ndigo/ai` loop executes a
tool. The loop sets `agent` on every call so a mixed trace can separate
model-driven calls from direct client calls. An adapter that forwards a browser
call passes the host's source the same way.

## 5. Denial is data

| Surface      | Denied call looks like                                                                                                                               |
| :----------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| MCP          | `MCPToolDeniedError` → `isError` result (`Needs a person: …`), not a protocol failure                                                                |
| Agent bridge | `{ ok: false, error, failedStep }` from `act`                                                                                                        |
| WebMCP       | handler returns `webMcpDenied(reason)` → `{ isError: true, content: [{ type: 'text', text }] }`; browser host registration/call refusal is host-side |
| A2UI         | the component is not in the installed allowlist; the view is unavailable                                                                             |

Throw for bugs, never for policy. A policy refusal an agent cannot read is a
crash in disguise, and every surface above has a data shape for it. For
WebMCP, `webMcpDenied(reason)` builds the handler-side `isError` result; a host
refusing registration rejects the registration (reported through
`AsWebMCPElement.webMcpRegistrationFailed`), and a host refusing a call returns
its own refusal to the agent.

## 6. Agent bridge semantics

`@ndigo/core` ships `createAgentBridge({ entities, apply, toolHost? })`, the
reference `AgentBridge` implementation. An application provides `entities()`
(the current snapshot) and `apply(entity, action, args)` (return `undefined` on
success, an error string for a refusal, and throw only for bugs). The factory
implements the semantics below; use it directly or mirror these rules when a
bridge needs different behaviour.

### Entity declarations

| Field       | Meaning                                                                                                                                                                                                                             |
| :---------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ref`       | Stable, unique identity within a snapshot; exact refs beat labels during resolution.                                                                                                                                                |
| `component` | App-defined kind, matched exactly and case-sensitively by `query.kind`. It may be a custom-element tag or a logical kind such as `incident-row` / `incident-card`; it need not be a DOM tag.                                        |
| `label`     | Human-readable name used for label references and text matching; may repeat, in which case a label reference is ambiguous.                                                                                                          |
| `value`     | Public JSON-serializable state (scalar or structured record). Returned in `snapshot()` and `query` matches; **not** searched by `query.text`.                                                                                       |
| `actions`   | Action names the entity accepts; an action outside this list fails `act` before `apply`.                                                                                                                                            |
| `items`     | Closed set of **selectable choices** (`{ value, label? }`) for select / radio / listbox / combobox entities. Do not use it for tags, status badges, or other informational metadata; omit it when the entity has no closed choices. |

`query` matches project the entity's `ref`, optional `label`, optional `value`,
and `items` (closed-choice entities only), so an agent gets values in one call.

### Query matching

- `{}` is valid and matches every entity. Valid fields are `within`, `text`,
  and `kind`; unknown fields, non-string fields, and blank field values return
  `{ error: string }` (never throw).
- `text` splits on whitespace. Every token must match as a whole word (Unicode
  letter/number boundaries, case-insensitive) somewhere in the entity's `label`
  or one of its items' `label`/`value` — tokens are ANDed, never ORed. Entity
  `value` and `component` are not searched.
- `kind` matches `component` exactly (case-sensitive).
- `within` resolves one entity by exact `ref`, or by trimmed case-insensitive
  `label` when no ref matches. No match or several label matches returns
  `{ error: string }` (ambiguous scope cannot be served).
- A well-formed query with no matches returns `[]`; `{ error }` is reserved for
  malformed or unresolvable queries. Results preserve snapshot order.

### `act` execution

- Steps apply sequentially; execution stops at the first failure. Earlier steps
  stay applied — there is no rollback.
- `step.ref` follows the same resolution as `within`: exact ref first, then
  unique trimmed case-insensitive label. Missing or ambiguous refs fail the
  step.
- A failure returns `{ ok: false, error, failedStep }`, where `failedStep` is
  the zero-based failing step index. A malformed step object at index _N_
  reports `failedStep: N`; when `steps` itself is not an array there is no
  step, so `failedStep` is omitted. `[]` returns `{ ok: true }`.
- `apply` returns `undefined` on success or a refusal string (reported as
  `error`); throwing is a bug and rejects `act`.

## 7. Implementing an AgentBridge

`createAgentBridge` covers the query/act contract; the application supplies the
current entity list and the action executor. This recipe shows where the bridge
lives, how it attaches across route transitions, and how to declare structured
values and closed choices.

### Where the bridge lives

- **App service or controller (recommended):** a plain class or factory whose
  `entities()` reads live application state and whose `apply()` calls existing
  controllers/stores. It needs no DOM and is easy to unit-test. Create it with
  the route's view/controller and discard it when that route leaves.
- **DOM element:** a short-lived element (often a hidden child element using
  `AsWebMCPElement`, or the view component itself) can own the bridge when the
  tools are tied to element lifecycle. Assign the bridge/data property before
  appending, append exactly once per mount (do not recreate the tool element
  from both a model setter and `onConnect`), and remove it on unmount so
  `disconnectedCallback` disposes its registration.
- **Route lifetime:** either shape lives only while its view/route is active.
  On route leave or unmount, dispose registered tools (element disconnect or
  `registration.dispose()` / aborting the route's `AbortController`) and stop
  observing route state. A global forever-bridge exposes stale entities and
  duplicate tool names after navigation.

### Attach, tool registration, and detach

`AgentBridge` extends `AgentToolHost`: pass `toolHost: webMcpAgentHost` to
`createAgentBridge` so `bridge.registerTools(tools, { signal })` registers
through the browser host, or call `webMcpAgentHost.registerTools` from the
route. Registration is **global per origin** and duplicate tool names reject
at the host: namespace bridge tools (for example `incidents_list`,
`incidents_status`) and make bridge-tool registration opt-in (a flag/property
or route gate) when the app or its tests pin an existing tool set.

```ts
import { createAgentBridge, type AgentBridge, type AgentEntity } from '@ndigo/core';
import { webMcpAgentHost } from '@ndigo/view-webcomponent';

interface Incident {
    readonly id: string;
    readonly title: string;
    readonly severity: string;
    readonly status: string;
}

export function createIncidentBridge(
    incidents: () => readonly Incident[],
    setStatus: (id: string, status: string) => void
): AgentBridge {
    return createAgentBridge({
        entities: () =>
            incidents().map((incident): AgentEntity => ({
                ref: `incident:${incident.id}`,
                component: 'incident-card', // app-defined kind, not a DOM tag
                label: incident.title,
                value: {
                    id: incident.id,
                    severity: incident.severity,
                    status: incident.status,
                },
                actions: ['setStatus'],
            })),
        apply: (entity, action, args) => {
            if (action !== 'setStatus') return `no action '${action}'`;
            const value = entity.value as { id: string };
            const status = args[0];
            if (typeof status !== 'string') return 'status must be a string';
            setStatus(value.id, status);
            return undefined;
        },
        toolHost: webMcpAgentHost,
    });
}

export async function attachIncidentBridge(bridge: AgentBridge, tools: Parameters<AgentBridge['registerTools']>[0]) {
    const routeAbort = new AbortController();
    const registration = await bridge.registerTools(tools, { signal: routeAbort.signal });
    return {
        detach() {
            registration.dispose();
            routeAbort.abort();
        },
    };
}
```

For the hidden-child element variant, keep the same bridge object and let the
element's lifecycle own registration:

```ts
import { AsWebMCPElement, type WebMCPTool } from '@ndigo/view-webcomponent';

class IncidentToolsElement extends AsWebMCPElement(HTMLElement) {
    bridge!: AgentBridge;

    override webMcpTools(): readonly WebMCPTool[] {
        return incidentTools(this.bridge);
    }
}
customElements.define('incident-tools', IncidentToolsElement);
// on mount: element.bridge = bridge; container.append(element);
// on unmount: element.remove(); // disconnectedCallback disposes tools
```

### Entity shapes: `component`, `value`, and `items`

- **`component` is an app-defined kind, not a required DOM tag.** Use a
  custom-element tag when one exists, or a logical kind such as `incident-row`
  / `incident-card` for plain `<li>`/`<div>` rows. Keep the kind stable: it is
  what `query({ kind })` matches (exact, case-sensitive). A collection needs
  no per-card custom element.
- **`value` is public JSON-serializable state (scalar or structured record).**
  The example above exposes `{ id, severity, status }`; `snapshot()` and every
  `query` match return it so an agent needs no second `snapshot()` call to read
  severity/status. `query.text` searches labels and item labels/values, not
  `value`.
- **`items` is a closed set of selectable choices, not metadata.** Declare it
  only on an entity that represents a closed-choice control (select, radio
  group, listbox, combobox), where each item is a selectable `{ value, label? }`
  and the entity's action changes the selection:

```ts
const statusSelect: AgentEntity = {
    ref: 'filter:status',
    component: 'status-select', // app-defined kind
    label: 'Status filter',
    value: 'open',
    actions: ['setStatus'],
    items: [
        { value: 'open', label: 'Open' },
        { value: 'investigating', label: 'Investigating' },
        { value: 'resolved', label: 'Resolved' },
    ],
};
```

Do not attach lifecycle statuses or tags as `items` on a read-only row: a row
list is read-only when it has a `listIncidents` tool/action on its own entity
and no selectable choices; put status values in `value`. If status becomes
selectable through a control, expose that control as a separate entity with
`actions: ['setStatus']` and `items` listing the choices. `items` is searchable
by `query.text` through both `label` and `value`.

## 8. Neutral AgentTool authoring

`AgentTool` is the host-independent tool shape. `webMcpToolForHandler` projects
a decorated handler into it when the app uses `@ndigo/view-webcomponent`; a
contract-only bridge or service can hand-build neutral `AgentTool` objects
with its own JSON Schema and validation and no browser-adapter dependency.

### Hand-built tool example

```ts
import type { AgentBridge, AgentTool, AgentToolDeniedResult } from '@ndigo/core';

declare const bridge: AgentBridge; // createAgentBridge(...) or your implementation

const setStatus: AgentTool = {
    name: 'incidents_set_status',
    description: 'Set the status of an incident.',
    inputSchema: {
        type: 'object',
        properties: {
            id: { type: 'string' },
            status: { type: 'string', enum: ['open', 'investigating', 'resolved'] },
        },
        required: ['id', 'status'],
        additionalProperties: false,
    },
    annotations: { readOnlyHint: false, consequentialHint: false, idempotentHint: true },
    execute: async (args, { signal }) => {
        signal.throwIfAborted();
        const id = args['id'];
        const status = args['status'];
        if (typeof id !== 'string' || typeof status !== 'string') {
            throw new TypeError('id and status must be strings');
        }
        const outcome = await bridge.act([{ ref: `incident:${id}`, action: 'setStatus', args: [status] }]);
        if (!outcome.ok) {
            const error = outcome.error ?? 'action refused';
            const text = outcome.failedStep === undefined ? error : `${error} (step ${outcome.failedStep})`;
            return {
                isError: true,
                content: [{ type: 'text', text }],
            } satisfies AgentToolDeniedResult;
        }
        return { ok: true };
    },
};
```

- **Schema and validation.** `inputSchema` is plain JSON Schema (draft 2020-12
  input shape when projected by `@toolMapping` / `webMcpToolForHandler`).
  Hand-built tools declare the schema and validate `args` in `execute`
  themselves — the schema is the contract for the host/model, not an
  automatic validator. Throw a `TypeError` (or a specific validation error) for
  malformed arguments; do not return a denial result for type errors.
- **Cancellation.** `context.signal` is aborted when the caller or host
  cancels. Check it at entry and at each await boundary; when aborted, stop
  work and throw the signal's reason — call `context.signal.throwIfAborted()`
  (a default `AbortController.abort()` throws a `DOMException` named
  `AbortError`; a custom `reason` is thrown as-is), or throw an Error whose
  `name` is `'AbortError'`. Never return partial or stale data after
  cancellation. `webMcpToolForHandler` enforces this before validation/handler
  and after a synchronous or async handler returns; handlers still receive the
  signal as their trailing argument.
- **Denial shape.** `AgentBridge.act` returns `AgentActResult`
  (`{ ok: false, error, failedStep }`); an `AgentTool.execute` that wraps
  `act` must return `AgentToolDeniedResult`
  (`{ isError: true, content: [{ type: 'text', text }] }`) for a failed or
  refused action, as the example does, not the raw `AgentActResult`. Return
  `AgentToolDeniedResult` for every policy refusal and throw only for bugs,
  validation failures, and cancellation.
- **`registerTools` ownership.** The caller owns `options.signal`; a host
  implementation must never abort it. Aborting it cancels and unregisters the
  tools; `dispose()` unregisters only the adapter's internal registration and
  never aborts the caller's signal. A wrapper host must forward `options`
  (including `signal`) to the inner host and dispose the inner registration
  from its own `dispose()`:

```ts
import type { AgentToolHost } from '@ndigo/core';
import { webMcpAgentHost } from '@ndigo/view-webcomponent';

const forwardingHost: AgentToolHost = {
    async registerTools(tools, options) {
        const inner = await webMcpAgentHost.registerTools(tools, options); // never drop options.signal
        return { supported: inner.supported, dispose: () => inner.dispose() };
    },
};
```

When the host is absent, `registerTools` resolves to
`{ supported: false, dispose() {} }`. When the host is present but
`options.signal` is **already aborted**, register nothing and resolve to
`{ supported: true, dispose() {} }` — `supported` reports host availability,
not that tools are active. A failed registration rolls back any tools already
registered and leaves the caller's signal untouched.

- **Tool sets and namespacing.** Tool names are unique per host and origin;
  duplicate names are rejected globally. Namespace each set by domain
  (`incidents_list`, `incidents_set_status`, `orders_get`), and make secondary
  sets (bridge tools alongside element WebMCP tools) opt-in behind a feature
  flag/property or route gate when the app or host expects a fixed set.
  Register only while the owning route/view is active and dispose on leave; a
  hidden route must not leave its tools registered. Strict test records reject
  duplicates rather than overwriting them; `@ndigo/test` ships
  `RecordingAgentToolHost` (active `tools`, `registrations`, `calls`, signal
  handling, optional `beforeRegister`) for neutral host tests.

## 9. The UI SDK slot

`AgentToolHost` and `AgentBridge` are the swap point. Application code depends
on the contract from `@ndigo/core`; the browser adapter today is
`webMcpAgentHost` in `@ndigo/view-webcomponent`. When UI SDK leaves beta, its
adapter implements the same interfaces and replaces that object — no handler,
schema, or tool declaration changes. Until then, no application code imports a
`@ui-sdk/*` package; the migration is tracked in issues #550–#555.

Registration lifecycle is part of the contract:

- An external `AbortSignal` passed by the caller cancels the registration when
  aborted and stays caller-owned — the adapter never aborts it. A wrapper host
  forwards `options.signal` to the inner host and disposes the inner
  registration from `dispose()`.
- An already-aborted signal with a supported host registers nothing and
  resolves to `{ supported: true, dispose() {} }`; an absent host returns
  `{ supported: false, dispose() {} }`.
- `dispose()` aborts only the adapter's internal registration controller,
  unregisters the tools, and never aborts a caller-supplied signal.
- A failed registration aborts the internal controller so tools registered
  before the failure roll back; the external signal is untouched.
- An unsupported host returns `{ supported: false, dispose() {} }` instead of
  throwing.
- `AsWebMCPElement` reports asynchronous registration failures through
  `webMcpRegistrationFailed(error)` (the default logs a warning); it does not
  produce an unhandled rejection.
- The host surface is typed in `@ndigo/core` as `ModelContext`,
  `ModelContextTool`, and `ModelContextRegisterOptions`;
  `@ndigo/view-webcomponent` re-exports them and augments `Document.modelContext`,
  and `@ndigo/test` ships `installModelContext()` for tests.

## 10. Conformance

The contract is executable, not aspirational.

Shipped with the installed packages:

- The [`@ndigo/view-webcomponent` README](../../packages/ndigo-view-webcomponent/README.md)
  WebMCP section carries the full option, error, lifecycle, and testing
  contract.
- `@ndigo/test` ships `installModelContext()` — a recording
  `document.modelContext` that records active tools, removes them on `signal`
  abort, enforces `exposedTo` for cross-origin calls, invokes handlers, and
  restores the property. `bootBrowserEntry` / `bootWebApplication` accept
  `modelContext: true` and expose the recorder on the returned page/harness.
- [Agent-Facing Surfaces](agent-facing-surfaces.md) §7 documents projection,
  minification and JSON Schema traps, `exposedTo`, annotation precedence,
  visibility versus DOM connectivity, plain-element data, refusals, and the
  async registration boundary.
- `ndigo verify --capability <id>` runs the declared checks against a live
  application: `scripts.inspect` for the manifest, a JSON-RPC handshake with
  `scripts.mcp`, and `scripts.openapi` for route parity.

In this repository (source tests, not shipped in installed packages):

- `@ndigo/core` ships the `createAgentBridge` reference implementation; the
  repository conformance suite in `packages/ndigo-core/test/agent-bridge.spec.ts`
  covers snapshot/matches (`value` included), whole-word/AND/item matching,
  `within`/ref resolution and ambiguity, malformed query errors, sequential
  `act` stop/no-rollback/`failedStep`, refusal strings vs thrown bugs, and host
  delegation.
- `packages/ndigo-mcp/test/project.spec.ts` — `readOnly`/`consequential` project
  to `readOnlyHint`/`destructiveHint`.
- `packages/ndigo-mcp/test/parity.spec.ts` — the OpenAPI document and
  `tools/list` still describe the same operations.
- `packages/ndigo-ai/test/agent.spec.ts` — the loop records `source: agent`.
- `packages/ndigo-view-webcomponent/test/webmcp.spec.ts` — required projection,
  signal/cancellation behavior (including already-aborted before validation and
  async abort), rollback/disposal modes, already-aborted registration, rejection
  hook, refusal results, and async registration disposal.
- `packages/ndigo-test/test/model-context.spec.ts` — recording host
  install/restore, active tools, abort removal, `exposedTo` origin scoping, and
  element registration integration.

A new host adapter is done when a stub-backed conformance test covers
`registerTools`, annotations, refusal, and disposal — not when the happy path
registers one tool.

## 11. Measuring (optional)

If you compare surfaces, measure the same operation end to end: schema
projection, transport, model turn, and tool execution. A number from the
browser includes the model and the page; a number from stdio does not. Report
the boundary with the number.

## See also

- [AI Agents & Streaming](ai-agents.md)
- [Agent-Facing Surfaces](agent-facing-surfaces.md)
- [Capabilities for Authoring Agents](capabilities-for-authoring-agents.md)
- [UI Components & Integration](component-integration.md)
- [`@ndigo/core` — the bridge contract](../../packages/ndigo-core/README.md)
- [`@ndigo/mcp` — registry policy](../../packages/ndigo-mcp/README.md)
