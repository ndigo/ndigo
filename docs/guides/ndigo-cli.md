# The Ndigo CLI

Every app needs the same lifecycle commands: serve, build, test, lint, scaffold, migrate. Ndigo ships one CLI that covers them all, with typed flags and JSON output, so agents and humans use the same surface.

**Use for:** running, building, testing, scaffolding, and migrating Ndigo applications.

**Not for:** replacing your package manager or build tool; the CLI fronts application concerns, not package-level tooling.

Built on `@stricli/core` as an embedded library — commands, typed flags, `--help`, exit codes.

**Audience:** All application developers · **Prerequisites:** Workspace bootstrapped · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Run the app with `serve` and `dev`.
- Scaffold with `new`, `generate`, and `add`.
- Drive database migrations through the CLI.
- Inspect the app manifest and doctor output.
- Understand the shell-free script contract.

## Commands

### Application lifecycle

| Command           | Runs the app's…                                                                                                                                                       | Example                                                                                                                         |
| :---------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| `ndigo serve`     | `scripts.start` under the supervisor                                                                                                                                  | `ndigo serve ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) --port 3000 --cluster 4`         |
| `ndigo dev`       | `scripts.dev` (vite) or `scripts.start`                                                                                                                               | `ndigo dev ./[apps/15-ndigo-resilience-lab](https://github.com/ndigo/ndigo/tree/main/apps/15-ndigo-resilience-lab) --port 3200` |
| `ndigo build`     | `scripts.build` (one-shot)                                                                                                                                            | `ndigo build ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)`                                 |
| `ndigo test`      | `scripts.test`                                                                                                                                                        | `ndigo test`                                                                                                                    |
| `ndigo lint`      | `scripts.lint`                                                                                                                                                        | `ndigo lint`                                                                                                                    |
| `ndigo lint init` | writes `.oxlintrc.json` with the recommended Ndigo rules + `lint` script + devDeps                                                                                    | `ndigo lint init ./apps/my-app [--kind node                                                                                     | browser] [--force] [--json]` |
| `ndigo format`    | `scripts.format`                                                                                                                                                      | `ndigo format`                                                                                                                  |
| `ndigo typecheck` | `scripts.typecheck`                                                                                                                                                   | `ndigo typecheck`                                                                                                               |
| `ndigo verify`    | declared checks + `doctor`; `--full` adds typecheck/test/lint (`--capability`, `--json`); boots the app (its `inspect`/`mcp` scripts) against its configured database | `ndigo verify --capability agent-surface`                                                                                       |
| `ndigo clean`     | (CLI-owned: `dist`/`lib`/`.nx`/`coverage`; `--dryRun` previews, `--force` removes)                                                                                    | `ndigo clean --force`                                                                                                           |
| `ndigo inspect`   | `scripts.inspect` (the printer; always JSON, `--json` accepted)                                                                                                       | `ndigo inspect ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)`                               |
| `ndigo routes`    | `scripts.inspect`; `--json` emits the route list plus `management` exposure when present                                                                              | `ndigo routes ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) --json`                         |
| `ndigo logs`      | (CLI-owned: tails `logs/app.log`; `--follow`, `--lines`, `--file`)                                                                                                    | `ndigo logs --follow`                                                                                                           |
| `ndigo mcp`       | serves the app manifest, diagnostics, and logs over stdio MCP (`--readOnly`, `--live`)                                                                                | `ndigo mcp ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) --readOnly`                        |

### Scaffolding

| Command                  | Runs…                                                                                                                    | Example                                                                                                  |
| :----------------------- | :----------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| `ndigo new <name>`       | the `app` generator (a new app under `apps/NN-ndigo-<name>`)                                                             | `ndigo new todo-widget --preset api`                                                                     |
| `ndigo generate <kind>`  | `@ndigo/generators` via Nx                                                                                               | `ndigo generate entity --name note --package demo`                                                       |
| `ndigo add <capability>` | plans a catalog capability; `--apply` writes the wiring (`--var`, `--force`, `--skipInstall`); a failed apply rolls back | `ndigo add agent-surface --var configuration=AppConfiguration --var configurationFile=app-configuration` |

### Database

These front either the app's `db:*` scripts or the adapter path: the
app's registered `NdigoDatabaseAdapter`s (see `@ndigo/orm`), where
`--db <name>` picks among multiple registered ones (`list`, `push`, `pull`,
`studio`, `seed`, `rollback`); `ndigo db list` prints them and the default.

| Command                     | Runs the app's…                                                                                                      | Example                                                                                                           |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `ndigo db list`             | (adapter registry readback)                                                                                          | `ndigo db list`                                                                                                   |
| `ndigo db new [dir] [slug]` | scaffolds the next versioned migration; `dir` defaults to `.` and a bare slug is accepted (`ndigo db new add-title`) | `ndigo db new ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) add-title-column` |
| `ndigo db generate`         | `scripts.db:generate`                                                                                                | `ndigo db generate ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)`             |
| `ndigo db migrate`          | `scripts.db:migrate`                                                                                                 | `ndigo db migrate ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)`              |
| `ndigo db status`           | `scripts.db:status` (journal readback)                                                                               | `ndigo db status ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)`               |
| `ndigo db push`/`pull`      | `scripts.db:push` / `scripts.db:pull` (adapter-optional)                                                             | `ndigo db push`                                                                                                   |
| `ndigo db studio`           | `scripts.db:studio` (adapter-optional)                                                                               | `ndigo db studio`                                                                                                 |
| `ndigo db seed`             | `scripts.db:seed` (adapter-optional)                                                                                 | `ndigo db seed`                                                                                                   |
| `ndigo db rollback [n]`     | `scripts.db:rollback` (adapter-optional)                                                                             | `ndigo db rollback 1`                                                                                             |

### UI registry

| Command                  | Runs…                                                                                                   | Example                                                      |
| :----------------------- | :------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------- |
| `ndigo ui init [dir]`    | writes `ndigo.ui.json` with the registry source and aliases                                             | `ndigo ui init ./apps/my-app --registry ../../registry.json` |
| `ndigo ui list`          | lists registry items                                                                                    | `ndigo ui list --registry registry.json`                     |
| `ndigo ui view <item>`   | shows metadata, valid variants, markup files, and README contract (installed copy first, then registry) | `ndigo ui view app-shell --registry registry.json`           |
| `ndigo ui validate`      | validates item shape, targets, and local files                                                          | `ndigo ui validate --registry registry.json`                 |
| `ndigo ui add <item...>` | installs items and `registryDependencies` into `ndigo.ui.json` aliases; a failed install rolls back     | `ndigo ui add button dialog --dir ./apps/my-app`             |
| `ndigo ui catalog`       | emits the A2UI catalog for installed items (`--json`)                                                   | `ndigo ui catalog --dir ./apps/my-app --json`                |
| `ndigo ui mcp`           | serves the registry over stdio MCP (`--readOnly` omits `install_items`)                                 | `ndigo ui mcp --dir ./apps/my-app --readOnly`                |

`ui mcp` exposes `list_items`, `search_items`, `get_item`, `get_catalog`,
`install_items`, and `validate_registry`. Installs default to a dry run;
`dryRun: false` writes files and installs npm dependencies. [UI Components & Integration](component-integration.md) covers the
component and token story.

`ui catalog` resolves the registry shipped by the installed `@ndigo/ui` package
(`node_modules/@ndigo/ui/registry.json`) first, so it works offline in a consumer
checkout even when `ui.lock.json` still records a source-checkout path. Recorded
lock sources, `ndigo.ui.json`, and the remote registry are fallbacks, and a
missing local registry points at `--registry node_modules/@ndigo/ui/registry.json`.
It projects the registry and the application's `ui.lock.json` into an A2UI 1.0
catalog: only installed `registry:ui` and `registry:block` items appear, so an
agent's component vocabulary is exactly what the application ships.

`ui add` installs each item's `README.md` beside its first installed file
(`<item target dir>/README.md`) and records the path in `ui.lock.json`; `docs`
is recorded on the lock entry too. When the registry source lies outside the
application and `@ndigo/ui` is installed, the lock records the in-checkout
`node_modules/@ndigo/ui/registry.json` path instead of the outside source. `ui view <item>` prefers that installed copy,
so an agent with only the installed application can read attributes, events,
methods, and keyboard/ARIA notes offline — no network access or registry
checkout required. When viewing an uninstalled registry item, `ui view` also
prints valid `data-variant` names (from the README table and CSS selectors) and
the contents of its `.html` markup files, so `ui view app-shell` streams the
block markup without opening `node_modules` by hand. Pass `--json` for one JSON
document (`readme`, `variants`, and markup file `content` included), or
`--registry` to inspect an item from a specific registry. `ui mcp`'s `get_item`
tool returns the same README and falls back to the installed copy when the
registry is unavailable.

### Agents

`ndigo mcp` serves application introspection to MCP clients. The static profile
exposes `get_manifest` (the `scripts.inspect` output), `get_routes`,
`get_config_keys` (presence only — values are never in the manifest),
`get_best_practices` (`STYLE_GUIDE.md`/`ARCHITECTURE.md` sections), `run_doctor`,
`get_logs`, and the capability authoring loop: `list_capabilities` and
`get_capability` read the catalog, `plan_capability` plans an install (read-only),
`apply_capability` performs it (transactional — a failure rolls everything
back), and `run_verify` proves the result. `run_target`
(`scripts.build`/`test`/`lint`) and `record_rule` (`.ndigo/rules/*.md` plus an
index) are omitted under `--readOnly`, as are `apply_capability` and
`run_verify` — both spawn application processes. `--live` hands stdio to the
application's own `scripts.mcp` instead of the static set.

`get_commands` exposes the same command index (`ndigo commands --json`) to MCP
clients, so an agent can discover the CLI surface without shelling out. The
index includes route families (`lint`, `ai`, `ui`, `db`) with their default
commands — `ndigo lint` runs `lint run` — so a bare family verb resolves too.
The `ui mcp` server stays registry-specific.

### Agent context

`ndigo ai init [dir]` writes the version-matched agent context:

- the managed block in `AGENTS.md` between `<!-- BEGIN:ndigo-agent-rules -->`
  and `<!-- END:ndigo-agent-rules -->`, preserving everything outside;
- the shipped skills under `.agents/skills/<id>/SKILL.md` (read by Codex, Cursor,
  Copilot, Gemini CLI, OpenCode, Antigravity, Junie, and OpenClaw);
- `.mcp.json` only with `--mcp`, merging the `ndigo` server and preserving every
  other server.

`ndigo ai check` exits `1` when the generated content is stale; `ndigo ai update`
refreshes it. `--force` replaces drifted generated skill files; `--skills`
writes skills only; `--instruction-file <path>` targets another instruction
file; `--dry-run` prints the plan. The content ships with the CLI, so it matches
the installed framework version, not the website.

Claude Code reads `.claude/skills/` only; symlink each generated skill
(`ln -s ../../.agents/skills/<id> .claude/skills/<id>`) or install the standalone
skills repository with `npx skills add ndigo/ndigo-skills`.

An agent working inside an installed application reads the same content from
`node_modules/@ndigo/cli/assets/agent/` — `instructions.md`, `docs-index.md`,
`guides.json`, `guides/<slug>.md`, and `skills/<id>/SKILL.md`. `ndigo docs
<slug>` prints a guide body and `ndigo docs` lists every slug, so reading a
guide named in the docs index needs neither the framework checkout nor network
access. Some skills also ship with the package they describe, at
`node_modules/@ndigo/<pkg>/skills/<id>/SKILL.md`, when that package is a direct
dependency; the CLI copy remains authoritative. Every `@ndigo/*` package
additionally ships a version-matched export index at
`node_modules/@ndigo/<pkg>/docs/llms.txt`.

### Agent tools

`@ndigo/mcp` turns `@toolMapping` handlers into MCP tools over stdio or
Streamable HTTP. The input schema is projected from the same `@parameters` +
`validatedBy` metadata that binds the request, so the OpenAPI document and
`tools/list` carry identical schemas.

```ts
@getMapping('/orders/:id')
@parameters({ id: pathValue() })
@toolMapping({ name: 'get_order', readOnly: true })
getOrder({ id }: { id: string }) {
    /* … */
}
```

`ndigo add agent-surface` plans the stdio server wiring; `--apply` writes
`src/mcp.ts` and the `mcp` script. The capability names the packages it needs,
so `@ndigo/mcp` is resolved through the catalog rather than the command line.
Projection, transports, policy, MCP Apps, and WebMCP are covered end-to-end in
[Agent-Facing Surfaces](agent-facing-surfaces.md).

### Maintenance

| Command              | Runs…                                                                                                                                                                                           | Example                                                                                           |
| :------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| `ndigo commands`     | (CLI-owned: every verb, flag, positional, exit code, route family, and default command; `--json`)                                                                                               | `ndigo commands --json`                                                                           |
| `ndigo capabilities` | `list`/`get`/`check` over the shipped catalog and UI registry items (`--json`)                                                                                                                  | `ndigo capabilities check`                                                                        |
| `ndigo docs`         | lists every shipped framework guide, or prints one guide body by slug (`--json`)                                                                                                                | `ndigo docs argument-binding`                                                                     |
| `ndigo ai`           | `init`/`check`/`update` — `AGENTS.md` rules, `.agents/skills/`, optional `.mcp.json`                                                                                                            | `ndigo ai init`                                                                                   |
| `ndigo doctor`       | (self-diagnostics: versions, workspace, git, checks)                                                                                                                                            | `ndigo doctor`                                                                                    |
| `ndigo info`         | `doctor` + installed `@ndigo/*` packages                                                                                                                                                        | `ndigo info`                                                                                      |
| `ndigo update`       | (CLI-owned: applies exact pins from a version manifest, then `pnpm install`; `--check` compares, `--manifest` picks the file)                                                                   | `ndigo update --check`                                                                            |
| `ndigo config`       | `.ndigorc.json` get/set/list                                                                                                                                                                    | `ndigo config set db.primary analytics`                                                           |
| `ndigo env`          | validates env vars against `.env.example`                                                                                                                                                       | `ndigo env --file .env.example`                                                                   |
| `ndigo openapi`      | `scripts.openapi` (`--out`, `--format json\|yaml`)                                                                                                                                              | `ndigo openapi --out openapi.json`                                                                |
| `ndigo completion`   | prints a bash completion script                                                                                                                                                                 | `ndigo completion > /etc/bash_completion.d/ndigo`                                                 |
| `ndigo secrets`      | `keygen` prints a base64url 32-byte `NDIGO_SECRET_KEY`; `encrypt <value> <keyPath>` prints the `{cipher:v1:…}` marker bound to that key path (reads `NDIGO_SECRET_KEY`, exits `1` when missing) | `export NDIGO_SECRET_KEY=$(ndigo secrets keygen)` · `ndigo secrets encrypt 'hunter2' db.password` |

Every command follows the Stricli contract: `--help`/`-h`, `--version`/`-v`,
exit `0` ok / `2` usage / `1` runtime. Usage covers every input failure — an
unknown verb (the colon forms like `ai:init`), unknown flag, or missing
argument exits `2` with a message-only error. `ndigo doctor` exits `1` when a
check fails (an unsupported Node, a missing pnpm/git, or no workspace above
the cwd).

### `--json`

Commands with a machine-readable form take `--json`: exactly one JSON document
on stdout, diagnostics on stderr, exit codes unchanged, and human output
untouched without the flag. `doctor` and `info` return `{ ok, exitCode, rows,
failures, … }`; `logs` returns one snapshot (and rejects `--follow`);
`config list` returns `{ entries }`; `env` returns `{ file, entries, missing,
ok }`; `routes` returns `{ routes, management? }` (the optional `management`
exposure block is the manifest's `management.endpoints` state); `lint`,
`typecheck`, and `db status`
return `{ target, exitCode, stdout, stderr }`; `openapi` emits the document
itself; `commands` returns the full index; `docs` returns the guide list or one
guide body with its published URL; `ui catalog` returns the A2UI catalog.
`inspect` always prints the app manifest JSON and accepts `--json` as an
explicit alias; `serve`, `build`, `test`, and `mcp` deliberately have no
`--json`.

### `ndigo verify` and the application's data

`ndigo verify` executes the application's own scripts — `inspect` for
`app-boot` and `route-parity`, `mcp` for the `mcp-stdio` checks, `start` for the
`mcp-http` check when the manifest has a methodless `/mcp` mapping, and each
capability's verify script — **in the application directory with the invoking
environment**. The application boots its normal composition, so it connects to
its configured database and runs its boot migrations (`migrateOnBoot` and
similar `beforeStart` work). A verify run therefore creates or migrates the
configured database, including an app's default `data/` file.

`agent-surface`'s `mcp-http:*` check boots `scripts.start` on a free local
`PORT`, validates the unauthenticated `401` problem challenge when the route is
protected, then checks read-only `tools/list`, one read-only `tools/call`, and
`resources/list`/`read` over Streamable HTTP. It skips when no methodless `/mcp`
mapping is present. Set `NDIGO_MCP_HTTP_PATH` when the route is mounted
elsewhere, and pass credentials for an authenticated route either as JSON
request headers in `NDIGO_MCP_HTTP_HEADERS`:

```bash
NDIGO_MCP_HTTP_HEADERS='{"Cookie":"__Host-ndigo-session=…"}' \
  ndigo verify --capability agent-surface
```

or let the probe log in first with `NDIGO_MCP_HTTP_LOGIN`, a JSON login request
(`path` relative to the booted app; optional `method` defaulting to `POST`,
`headers`, and JSON `body`). Verify posts the login request to the booted app,
collects every `Set-Cookie` header, and sends them as the `Cookie` header on the
MCP requests:

```bash
RELAY_DB_URL=:memory: \
NDIGO_MCP_HTTP_LOGIN='{"path":"/auth/login","body":{"username":"observer","password":"demo"}}' \
  ndigo verify --full
```

This is the workflow for DB-backed sessions: the booted `start` script uses the
same environment (for example `RELAY_DB_URL`), so the seeded account creates
its session in that run's database without manually booting the app or copying
a cookie. Use an ephemeral database (`:memory:` or a temporary file) so verify
leaves no durable session rows. Without credentials, a `401` failure names both
`NDIGO_MCP_HTTP_LOGIN` and `NDIGO_MCP_HTTP_HEADERS`.

To keep a verify run off durable data, point the app at an ephemeral database
through its own environment variable or configuration before running it, e.g.:

```bash
RELAY_DB_URL=:memory: ndigo verify --capability agent-surface
```

`ndigo inspect` and `ndigo routes` run the same `inspect` script and have the
same side effects.

## `ndigo dev` and server watch

`ndigo dev` runs `scripts.dev` (vite for browser apps) or `scripts.start`
under the same supervisor as `serve`. **Server-side watch/hot-reload is
deferred to v1.1** — for Node apps `ndigo dev` is a supervised
single start, not a watch loop.

## How scripts run — and why

The CLI resolves `package.json` scripts and runs them **shell-free**
(single commands; `tsx src/index.ts`, `vite`, `node app.mjs`):

- SIGTERM/SIGINT relayed by `serve` reach the **actual application
  process**, which runs its own `gracefulShutdown` ([Building a Node API](building-a-node-api.md)). This is
  deliberate: both package-manager `run` wrappers (which kill children
  without granting a drain) and dash-style `/bin/sh` (which forks instead
  of execs) were verified to swallow the signal (2026-10-07).
- The app's local `.bin` goes on PATH, so `tsx`/`vite` resolve without a
  package manager.
- A script that uses shell operators (`&&`, `|`, …) fails with a hint —
  keep start/dev scripts single commands.

## Generate

`ndigo generate <kind>` fronts `@ndigo/generators` — the repo-local
collection in `tools/generators/`. Kinds: `package`, `component`,
`readme`, `header`, `controller`, `service`, `entity`, `middleware`,
`config`, `migration`:

```bash
ndigo generate package --name my-app --description "A demo package" --jobs
ndigo generate component --name widget --package ndigo-demo
ndigo generate header --file packages/ndigo-demo/src/index.ts --force
ndigo generate entity --name note --package ndigo-demo
ndigo generate controller --name notes --package ndigo-demo
```

Each kind forwards exactly the flags its generator declares (`--name`,
`--package`; `--file`; `--force`; …), so the required fields reach Nx; the
generators' own prompts fill anything omitted.

## New apps

`ndigo new <name>` scaffolds an application into this repository's `apps/`
ladder (`apps/NN-ndigo-<name>`) through the framework-owned `app` generator:

```bash
ndigo new todo-widget --kind node
ndigo new todo-widget --kind browser --description "Widget demo"
ndigo new todo-widget --preset api              # node + sample entity + DB adapter
ndigo new todo-widget --kind node --port 3190 --dryRun
```

- **Kinds:** `node` (the `02-ndigo-hello-node` shape — server + smoke test)
  and `browser` (the `01-ndigo-hello` shape — Vite SPA + bundle guard).
- **Presets:** `minimal` (default), `browser`, and `api` (node plus a sample
  `@entity` and a `db.ts` adapter registry). `--preset` resolves the kind when
  `--kind` is omitted.
- **Numbering:** the reading-order number defaults to one past the highest
  existing app; `--number` overrides it (a taken number fails).
- **Ports:** the dev port defaults to the first free multiple-of-ten slot
  above 3000, scanned from the apps' own conventions (vite `server.port`,
  `PORT` defaults, `DEFAULT_PORT` constants); an explicit `--port` that
  collides fails and names the owning app.
- **Naming:** pick the slug from the app's domain; a paired front end and back
  end take `-web` / `-api` and sit next to each other in the ladder
  ([Application Conventions](application-conventions.md)).
- `--dryRun` previews the file plan without writing anything. After
  generating, add the app's entry to `apps/manifest.json` and run
  `pnpm apps:index` — the app indexes in both READMEs regenerate from the
  manifest ([Application Conventions](application-conventions.md)).

`ndigo generate app` is deliberately not a kind: it fails with a pointer at
`ndigo new` so there is one canonical path per artifact.

## Serve and the cluster

`ndigo serve --cluster <n>` runs the app across N worker slots:

```bash
ndigo serve ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) --port 3000 --cluster 4
```

The slot count defaults to `--cluster`, then `NDIGO_CLUSTER_SIZE` (ignored
when the CLI runs inside an already-spawned slot child), then 1. The base port
is `--port`, then `PORT`, then 3000 when clustered, so `ndigo serve --cluster 2`
with no `--port` still gives the two slots distinct ports (3000 and 3001) —
never the inherited-but-identical `PORT`. Each slot gets
`NDIGO_CLUSTER_SLOT`/`SIZE` and `PORT = base + slot` (guide 25);
single-executor work self-arbitrates through the job leases and locks
(guides [Background Jobs](jobs-and-outbox.md)/[Distributed Locks](distributed-locks.md)). `ndigo serve` alone is the same supervisor with one slot —
signals relay, crashes reap.

## Adding the conventions

`db:migrate`, `db:generate`, `db:status` and `inspect` look for the app's
declared scripts. `ndigo new` scaffolds `src/inspect.ts` and the `inspect`
script for Node apps; existing apps add them when the CLI reports them
missing. The entry builds the manifest without binding a port; routes and
mappings derive from the context, so it names only its configuration classes
(job rows, when wanted, come from an explicit structural source — see
[apps/02-ndigo-hello-node/src/inspect.ts](https://github.com/ndigo/ndigo/blob/main/apps/02-ndigo-hello-node/src/inspect.ts)
and
[apps/05-ndigo-api/src/inspect.ts](https://github.com/ndigo/ndigo/blob/main/apps/05-ndigo-api/src/inspect.ts)). The `db:*` lifecycle — versioned
migration files, generation from entity metadata, and run-on-boot — is
[ORM & Migrations](orm-and-migrations.md).

## See also

- [Upgrading Ndigo](upgrading.md) — `update` and migration guides
- [Capabilities for Authoring Agents](capabilities-for-authoring-agents.md)
  — what a capability is and the contract its CLI verbs follow
- [Clustering](clustering.md) — what `serve --cluster` runs
- [Background Jobs](jobs-and-outbox.md) and [Distributed Locks](distributed-locks.md) — the coordination the CLI fronts
- [apps/05-ndigo-api/src/inspect.ts](https://github.com/ndigo/ndigo/blob/main/apps/05-ndigo-api/src/inspect.ts) — the inspect-entry template
