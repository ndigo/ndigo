# Application Capabilities

A capability is an installable user-facing outcome, not a package. It names the
goal, the primary API or entry point, the wiring `ndigo add` performs, and the
check `ndigo verify` runs. This page is the reader-facing list; the manifests
under the CLI's capability assets are the source of truth.

The catalog currently ships seven application capabilities and the UI item
catalog. The consumer rebuild proved several more app-level behaviors that are
not yet declared as capabilities. Both are listed here, with their status.

## Status

| Status             | Meaning                                                                               |
| :----------------- | :------------------------------------------------------------------------------------ |
| **Verified**       | Cataloged, with a passing `ndigo verify --capability <id>`.                           |
| **Cataloged**      | `ndigo add <id>` exists; the consumer rebuild has not verified every check.           |
| **Proven pattern** | An external consumer passed a wire-level grader; there is no capability manifest yet. |
| **Gap**            | Not usable end to end yet.                                                            |

## Capabilities

| Capability                  | Outcome                                         | Primary entry                                     | Install / verify                                                          | Status                                     |
| :-------------------------- | :---------------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------------------ | :----------------------------------------- |
| **Agent surface**           | Expose dispatch handlers as MCP tools           | `MCPToolRegistry.from`, `startStdioServer`        | `ndigo add agent-surface` / `ndigo verify --capability agent-surface`     | **Verified**                               |
| **Agent model**             | Bounded tool-calling loop and structured output | `AIAgent`, `aiSdkModel`                           | `ndigo add agent-model`                                                   | Cataloged                                  |
| **Background jobs**         | Queue, handler, and runner                      | `@jobHandler`, `JOB_RUNNER`                       | `ndigo add background-jobs`                                               | Cataloged                                  |
| **Shared cache**            | Cross-process cache                             | `CacheManager`, Redis driver                      | `ndigo add shared-cache`                                                  | Cataloged, unexercised                     |
| **HTTP API**                | Routes, binding, validation, problem responses  | `createNodeApplication`, `@requestMapping`        | [Building a Node API](../guides/building-a-node-api.md)                   | Proven pattern                             |
| **Persistence**             | Entity, committed migration, repository         | `DrizzleDataSource`, `DrizzleRepository`          | `ndigo add persistence` / `ndigo verify --capability persistence`         | **Verified**                               |
| **Authentication**          | Cookie session login/logout/me                  | `CredentialsAuthAdapter`, `setSessionCookie`      | `ndigo add authentication` / `ndigo verify --capability authentication`   | **Verified**                               |
| **Authorization**           | Role-gated handlers                             | `@authenticated`, `@authorized`, `AuthRouteGuard` | `ndigo add authorization` / `ndigo verify --capability authorization`     | **Verified**                               |
| **SSE stream**              | Live events with replay and backpressure        | `ServerSentEventView` + an app-owned hub          | [Typed Service Clients & SSE](../guides/typed-service-clients-and-sse.md) | Proven pattern                             |
| **Live view**               | Browser page consuming the stream               | Producer view + `EventSource`                     | [Getting Started with an Agent](../guides/agent-getting-started.md)       | Proven pattern                             |
| **Public read model**       | Unauthenticated status projection               | Projection + escaped HTML view                    | [Getting Started with an Agent](../guides/agent-getting-started.md)       | Proven pattern                             |
| **Schema upgrade**          | Add a field without breaking old rows           | `ndigo db generate`, `migrateOnBoot`              | [ORM & Migrations](../guides/orm-and-migrations.md)                       | Proven pattern                             |
| **Scheduled jobs / outbox** | Automatic background runs                       | `@scheduled`, outbox                              | [Scheduling](../guides/scheduling.md)                                     | Gap                                        |
| **A2UI surface**            | Agent-rendered UI                               | `a2uiViewResolver`, `ndigo ui add a2ui-surface`   | [Agent-Facing Surfaces](../guides/agent-facing-surfaces.md)               | Gap: the catalog has no display primitives |
| **UI items**                | Components and behaviors                        | `ndigo ui add <item>`                             | `ndigo capabilities --json`                                               | Cataloged                                  |

## What a capability entry needs

A reader should be able to answer four questions without opening the source:

1. **What outcome** does this give the application?
2. **Which entry point** do I call, and in which package?
3. **How do I install it**, and **how do I prove it**?
4. **What is the current status** — verified, cataloged, proven, or a gap?

The CLI's capability manifest already carries the id, summary, packages,
variables, operations, checks, and guide. The site list should be generated
from that manifest, not maintained as a second hand-written inventory.

## How this list was built

The consumer rebuild ran eight wire-graded missions against packed packages:
incident core, auth and roles, MCP, SLA job, SSE, live page, public status, and
copilot. Each mission used only the installed packages, the CLI, and the
generated agent context. The rebuild avoided the v1 singleton and
live-entity-migration patterns, used static migrations generated by the CLI,
and found the MCP cold-start gap that the capability template now addresses.

The evidence and the open findings live in the
[consumer demo](https://github.com/ndigo/ndigo-demo): the report, the findings
register, and the per-run artifacts.

## See also

- [Getting Started with an Agent](../guides/agent-getting-started.md) — the
  prompts that exercise these capabilities.
- [Capabilities for Authoring Agents](../guides/capabilities-for-authoring-agents.md)
  — the install/verify contract.
- [Agent-Facing Surfaces](../guides/agent-facing-surfaces.md) — MCP, A2UI, and
  WebMCP.
