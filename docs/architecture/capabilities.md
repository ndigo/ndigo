# Application Capabilities

A capability is an installable user-facing outcome, not a package. It names the
goal, the primary API or entry point, the wiring `ndigo add` performs, the check
`ndigo verify` runs, and its evidence level. The manifests under the CLI's
capability assets are the source of truth; the table below is generated from
them with `pnpm docs:capabilities`.

The catalog currently ships the application capabilities in the generated table
below, plus the UI item catalog. The consumer rebuild proved several more
app-level behaviors that are not yet declared as capabilities; they follow the
generated table.

## Status

| Status             | Meaning                                                                               |
| :----------------- | :------------------------------------------------------------------------------------ |
| **Verified**       | Cataloged, with a passing `ndigo verify --capability <id>`.                           |
| **Cataloged**      | `ndigo add <id>` exists; the consumer rebuild has not verified every check.           |
| **Proven pattern** | An external consumer passed a wire-level grader; there is no capability manifest yet. |
| **Gap**            | Not usable end to end yet.                                                            |

## Capabilities

<!-- capability-table:start -->

| Capability                                                 | Outcome                                                                                                                                   | Primary entry                                        | Install / verify                                                          | Status       |
| :--------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------- | :------------------------------------------------------------------------ | :----------- |
| [A2UI](../guides/agent-facing-surfaces.md)                 | Serve A2UI 1.0 message arrays from handlers through content negotiation — JSON by default, application/a2ui+json on request.              | `A2UIView`, `a2uiViewResolver`                       | `ndigo add a2ui` / `ndigo verify --capability a2ui`                       | **Verified** |
| [Agent model](../guides/ai-agents.md)                      | Add a bounded, provider-neutral tool-calling loop with streaming, structured output, and telemetry.                                       | `AIAgent`, `aiSdkModel`                              | `ndigo add agent-model` / `ndigo verify --capability agent-model`         | **Verified** |
| [Agent surface](../guides/agent-facing-surfaces.md)        | Expose an application's dispatch handlers as MCP tools over a stdio server.                                                               | `MCPToolRegistry.from`, `startStdioServer`           | `ndigo add agent-surface` / `ndigo verify --capability agent-surface`     | **Verified** |
| [Authentication](../guides/authentication-and-sessions.md) | Add cookie-session login, logout, and current-principal routes backed by the framework credential adapter.                                | `CredentialsAuthAdapter`, `setSessionCookie`         | `ndigo add authentication` / `ndigo verify --capability authentication`   | **Verified** |
| [Authorization](../guides/authentication-and-sessions.md)  | Protect routes with the framework session and role decorators, backed by the authentication guard.                                        | `@authenticated`, `@authorized`, `AuthRouteGuard`    | `ndigo add authorization` / `ndigo verify --capability authorization`     | **Verified** |
| [Background jobs](../guides/jobs-and-outbox.md)            | Deliver background work: a sample worker plus the queue and runner — swap drivers from in-process to durable without touching handlers.   | `@jobHandler`, `JOB_RUNNER`                          | `ndigo add background-jobs` / `ndigo verify --capability background-jobs` | **Verified** |
| [Feature flags](../guides/feature-flags.md)                | Gate a route with @whenFeature and prove both states: 404 while the flag is off, 200 once feature.<name> is on.                           | `PropertyFlagProvider`, `whenFeature`                | `ndigo add feature-flags` / `ndigo verify --capability feature-flags`     | **Verified** |
| [HTTP API](../guides/building-a-node-api.md)               | Routes with typed binding, Zod-validated bodies, and problem responses, mounted through the application composition root.                 | `@requestMapping`, `validatedBody`, `ResponseEntity` | `ndigo add http-api` / `ndigo verify --capability http-api`               | **Verified** |
| [Management](../guides/management-endpoints.md)            | Mount the management surface (health, metrics, info, loggers, env, configprops) and prove /health reports UP with a registered indicator. | `ManagementAutoConfiguration`, `HEALTH_REGISTRY`     | `ndigo add management` / `ndigo verify --capability management`           | **Verified** |
| [Persistence](../guides/persistence-and-shared-stores.md)  | Add a durable entity, a committed migration, and a repository mounted through the application composition root.                           | `DrizzleDataSource`, `DrizzleRepository`             | `ndigo add persistence` / `ndigo verify --capability persistence`         | **Verified** |
| [Scheduled jobs](../guides/scheduling.md)                  | Run recurring work with a zero-wiring @scheduled method and a deterministic fixed-clock tick for tests.                                   | `@scheduled`, `TASK_SCHEDULER`                       | `ndigo add scheduled-jobs` / `ndigo verify --capability scheduled-jobs`   | **Verified** |
| [Shared cache](../guides/persistence-and-shared-stores.md) | Share the cache across processes: a Redis-backed CacheManager replaces the per-process memory default.                                    | `CacheManager`, `RedisCacheManager`                  | `ndigo add shared-cache`                                                  | Cataloged    |
| [SSE stream](../guides/typed-service-clients-and-sse.md)   | Add a Server-Sent Events feed with monotonic ids, bounded replay, and per-client backpressure.                                            | `ServerSentEventView`                                | `ndigo add sse-stream` / `ndigo verify --capability sse-stream`           | **Verified** |
| [WebMCP](../guides/agent-facing-surfaces.md)               | Expose browser handlers as WebMCP tools on a connected custom element, with a projection and call verifier.                               | `AsWebMCPElement`, `webMcpToolForHandler`            | `ndigo add webmcp` / `ndigo verify --capability webmcp`                   | **Verified** |

<!-- capability-table:end -->

## Proven patterns and gaps

These behaviors passed the consumer rebuild's wire-level graders, or did not.
They have no capability manifest, so this table is maintained by hand.

A behavior becomes a capability when two things exist: a package whose
`ndigo` manifest block owns the outcome, and a behavioral check (`script:*`,
`mcp-stdio:*`, `route-parity:*`) that `ndigo verify` can run. The rows below
are application-composition patterns — the reusable primitive lives in the
guide, not in one package — so they stay documented patterns until an owner
and a verifier exist for them.

| Behavior              | Outcome                               | Entry point                          | Where                                                               | Status         |
| :-------------------- | :------------------------------------ | :----------------------------------- | :------------------------------------------------------------------ | :------------- |
| **Live view**         | Browser page consuming the stream     | Producer view + `EventSource`        | [Getting Started with an Agent](../guides/agent-getting-started.md) | Proven pattern |
| **Public read model** | Unauthenticated status projection     | Projection + escaped HTML view       | [Getting Started with an Agent](../guides/agent-getting-started.md) | Proven pattern |
| **Schema upgrade**    | Add a field without breaking old rows | `ndigo db generate`, `migrateOnBoot` | [ORM & Migrations](../guides/orm-and-migrations.md)                 | Proven pattern |
| **UI items**          | Components and behaviors              | `ndigo ui add <item>`                | `ndigo capabilities --json`                                         | Cataloged      |

## What a capability entry needs

A reader should be able to answer four questions without opening the source:

1. **What outcome** does this give the application?
2. **Which entry point** do I call, and in which package?
3. **How do I install it**, and **how do I prove it**?
4. **What is the current status** — verified, cataloged, proven, or a gap?

The CLI manifest carries the id, summary, public entry symbols, packages,
variables, operations, checks, and status. The table above is generated from
those fields: a new manifest adds its row, and a status change is one field.
`pnpm docs:capabilities --check` fails when a manifest changes without the page
being regenerated.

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
