# Getting Started with an Agent

You can build a Ndigo application by hand, or hand the repository to a coding
agent and review the result. This guide is the second path: the setup, the
prompts, and the checks that keep the agent honest.

**Use for:** starting or extending an application with an authoring agent.

**Not for:** runtime agents inside a product; those use MCP, A2UI, or WebMCP
([Agent-Facing Surfaces](agent-facing-surfaces.md)).

**Audience:** developers who will review the agent's work and run the checks.

**Prerequisites:** a repository with the Ndigo packages installed. Before 1.0,
that means the package mirror and workspace overrides; see the repository
README. You also need the `ndigo` CLI and an agent harness such as OpenCode.

**Reference app (monorepo only):** `apps/20-ndigo-agent-lab` (Node) and the consumer
[ndigo-demo](https://github.com/ndigo/ndigo-demo) rebuilt from these prompts.

## What you'll learn

- What the agent can see, and what it must not read.
- The copy-paste prompts for a new app and the common capabilities.
- How to review the diff and prove the result yourself.
- What to do when the agent stalls instead of lowering the bar.

## 1. Prepare the repository

Install the packages and confirm the baseline before the agent starts:

```bash
pnpm install
pnpm exec ndigo doctor --json
pnpm exec ndigo inspect
```

A fresh app can be scaffolded with `create-ndigo-app` or `ndigo new`; an
existing app is already a workspace over the packages. Open the repository in
the agent harness.

The agent may read the repository, the installed packages under `node_modules`,
the generated `AGENTS.md`, and the shipped skills. It must **not** read the
Ndigo framework source checkout or arbitrary directories outside the
repository. Put that boundary in every prompt.

## 2. Pick a prompt

Each prompt is a small mission with an explicit acceptance. Start with one, not
all of them.

| Goal                     | Prompt               |
| :----------------------- | :------------------- |
| Start a new app          | Bootstrap            |
| Add durable data         | Persistence          |
| Add login and roles      | Authentication       |
| Add background work      | Background job       |
| Expose tools to an agent | MCP surface          |
| Add a read-only copilot  | Copilot              |
| Add live updates         | Stream and live page |
| Diagnose or upgrade      | Diagnose / upgrade   |

## 3. The prompts

### Bootstrap a new app

```text
Build a new Ndigo application in this repository.

Use only the installed @ndigo/* packages, the ndigo CLI, and the generated
AGENTS.md and skills. Do not read the Ndigo framework source checkout or any
directory outside this repository.

1. Scaffold a Node app named <app> and make `pnpm start` boot.
2. Run `pnpm exec ndigo doctor --json` and `pnpm exec ndigo inspect`; leave
   both green.
3. Add an HTTP test for the first route and run `pnpm test`.
4. Report the commands, outputs, files changed, and any gap you hit.

Acceptance: boot, doctor ok, inspect lists at least one route, tests green.
```

### Add persistence

```text
Add durable persistence for <entity> to this Ndigo app.

Use the installed @ndigo/orm and @ndigo/orm-drizzle packages. Create the entity,
generate the committed migration with `ndigo db generate`, add a repository,
and expose create/list/get routes with Zod validation and structured errors.

Acceptance: a fresh database boots and migrates; create/list/get round-trip;
an unknown id is 404; invalid input is 422; `pnpm test`, typecheck, lint,
doctor, and inspect pass. Report any missing wiring in the docs.
```

### Add authentication and roles

```text
Add cookie-session authentication to this app.

Follow the @ndigo/auth-server "Cookie session quickstart". Seed observer,
responder, and commander accounts with the scrypt encoder. Add login, logout,
and me; install NodeSessionRouteHandlerInterceptor then AuthRouteGuard in the application
assembly. Protect mutations with the role ladder; leave reads public.

Acceptance: login sets the __Host- cookie, logout revokes it, me returns the
principal or 401; anonymous mutations are 401 and the wrong role is 403;
tests cover the matrix; `pnpm test`, typecheck, lint, doctor, and inspect pass.
```

### Add a background job

```text
Add a background job that <does X> to this Ndigo app.

Use `ndigo add background-jobs` (or the @ndigo/jobs queue, registry, and
runner directly): define the payload with a schema, a @jobHandler worker that
is idempotent (at-least-once delivery) with maxAttempts and timeoutMs, and a
service that enqueues through the context's JOB_QUEUE. Arm the runner from
the entry point with startJobs, never from a request handler; leave API-only
processes without workers.

Acceptance: an enqueued job is delivered by the running worker; a poisoned
payload does not kill the runner; attempts are observable; `pnpm test`,
typecheck, lint, doctor, and inspect pass; `ndigo verify --capability
background-jobs` runs the shipped round-trip (worker discovered, probe job
delivered).
```

### Expose the agent surface

```text
Expose this app's read handlers over MCP.

Use `ndigo add agent-surface` (or the @ndigo/mcp registry directly), mark the
read routes with @toolMapping as read-only, and start the stdio server with a
read-only registry. The MCP entry must run the app's shared boot preparation
(migrations, auth) before serving tools, so `tools/list` and the first tool
call both work on a fresh database.

Acceptance: tools/list has only the read tools; a fresh-database call succeeds;
no mutating tool is listed; `ndigo verify --capability agent-surface` passes.
```

### Add a read-only copilot

```text
Add a read-only copilot to this Ndigo app.

Use `ndigo add agent-model` (or `AIAgent` over `aiSdkModel`). Expose only the
read tools (a read-only `MCPToolRegistry`), bound the loop with maxSteps from
the bound `ai.*` configuration, and validate the final answer against a Zod
schema before returning it; a failed validation is a 502, a provider failure
is a 503. Reject mutations before the model is called.

Acceptance: a scripted-model test passes with byte-stable output; an invalid
model answer is rejected; a mutation request is denied without a model call;
`pnpm test`, typecheck, lint, doctor, and inspect pass; `ndigo verify
--capability agent-model` runs the shipped smoke (bound `ai.*` config, the
bounded loop, and schema-validated output).
```

### Add the live surface

```text
Add a live incident stream and page.

Add an authenticated SSE route that sends a snapshot, timeline events, and
incident changes, with a per-event id, Last-Event-ID replay, a bounded history,
and per-client isolation. Add an authenticated HTML page that server-renders
the current state and consumes the stream with EventSource; escape values and
do not use innerHTML. Add a public, unauthenticated status projection of active
incidents and public updates only.

Acceptance: replay is exact once; a reconnect gets missed events; the page
updates without reload; internal fields never appear publicly; tests cover the
wire and the HTML; `pnpm test`, typecheck, lint, doctor, and inspect pass.
```

### Diagnose or upgrade

```text
<Diagnose> The app fails to boot. Capture the full error cause before changing
anything, use `ndigo doctor` and the boot logs to localize it, fix the root
cause, and prove the app boots with no extra environment variables.

<Upgrade> Add <field> to <entity> with a safe default. Generate the committed
migration, update the entity, repository, API, and tests, and prove an existing
database upgrades in place while old rows remain readable.

Acceptance: the failing state is reproduced first; the fix is explained; boot,
doctor, tests, and inspect pass; the migration applies to the old database.
```

## 4. Review the result

Do not take the agent's summary as the result. Run:

```bash
git diff
pnpm test
pnpm exec ndigo doctor --json
pnpm exec ndigo inspect
pnpm exec ndigo verify --capability <id>   # when the capability declares checks
```

Check the prompt's acceptance items one by one. A passing test suite is not a
substitute for a wire probe when the mission is about HTTP, MCP, or SSE.

## 5. When the agent stalls

A failed run is data. Classify it (`install`, `scaffold`, `context`, `tool`,
`framework`, `model`, `grader`), file or link the upstream gap, and retry with
the missing context. Never remove an acceptance item to get a green run.

Use `ndigo commands --json` and `ndigo capabilities --json` as the facts; do not
let the agent guess a verb or a capability id. If a prompt fails repeatedly, the
capability or its documentation is incomplete.

## See also

- [Application Capabilities](../architecture/capabilities.md) — the status of
  each capability and the gap list.
- [Capabilities for Authoring Agents](capabilities-for-authoring-agents.md) —
  the install/verify contract.
- [Building a Node API](building-a-node-api.md) — the same path by hand.
- [Agent-Facing Surfaces](agent-facing-surfaces.md) — MCP, A2UI, and WebMCP.
