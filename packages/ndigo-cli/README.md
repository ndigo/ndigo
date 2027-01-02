# @ndigo/cli

> The Ndigo framework CLI — serve, build, db, generate, inspect, and the developer loop.

One `ndigo` entry absorbs the bespoke per-app scripts, fronts the
framework-owned generators and introspection, scaffolds new applications,
replicates apps across N worker slots (`--cluster`), and drives migrations
through an engine-agnostic database adapter. Built on `@stricli/core` as an
embedded library — route maps, typed flags, help, exit codes — with the
framework features (generators, introspection, ORM) staying in their packages.

## Installation

```bash
pnpm add @ndigo/cli
```

Prerequisites: Node.js ≥26 (the repository runtime baseline), pnpm ≥12.

## Getting Started

Run an application (its `package.json` `start` script) under the supervisor
lifecycle — signals relay into the app's own graceful shutdown:

```bash
ndigo serve                       # current directory
ndigo serve ./apps/05-ndigo-api --port 3000
ndigo serve --cluster 4 --port 3000   # 4 replicated worker slots
```

## Usage

### Application lifecycle

| Command                 | What it does                                                                                                                                                                                                                                            |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ndigo serve [dir]`     | Runs the app under the supervisor (`--cluster <n>`, `--port <base>`).                                                                                                                                                                                   |
| `ndigo dev [dir]`       | Runs the app's `dev` script (vite) or `start` (Node apps), `--port`.                                                                                                                                                                                    |
| `ndigo build [dir]`     | Runs the app's `build` script (one-shot).                                                                                                                                                                                                               |
| `ndigo test [dir]`      | Runs the app's `test` script.                                                                                                                                                                                                                           |
| `ndigo lint [dir]`      | Runs the app's `lint` script.                                                                                                                                                                                                                           |
| `ndigo format [dir]`    | Runs the app's `format` script.                                                                                                                                                                                                                         |
| `ndigo typecheck [dir]` | Runs the app's `typecheck` script.                                                                                                                                                                                                                      |
| `ndigo verify [dir]`    | Runs declared capability checks and app lanes (`--capability`, `--full`, `--json`). Checks run the app's own scripts (`inspect`, `mcp`, `start` for a mounted `/mcp`, and capability verify scripts), so the app boots against its configured database. |
| `ndigo clean [dir]`     | Removes `dist`/`lib`/`.nx`/`coverage` (`--dryRun` previews; `--force` required).                                                                                                                                                                        |
| `ndigo inspect [dir]`   | Runs the app's `inspect` entry (the manifest printer; output is always JSON, `--json` accepted).                                                                                                                                                        |
| `ndigo routes [dir]`    | Runs `inspect`; `--json` or `--toon` emits the manifest's route list.                                                                                                                                                                                   |
| `ndigo logs [dir]`      | Tails `logs/app.log` (`--file`, `--lines`, `--follow`).                                                                                                                                                                                                 |

### Scaffolding and generators

| Command                  | What it does                                                                                             |
| :----------------------- | :------------------------------------------------------------------------------------------------------- |
| `ndigo new <name>`       | Scaffolds an app into `apps/` (`--kind`, `--preset`, `--port`, `--number`, `--description`, `--dryRun`). |
| `ndigo generate <kind>`  | Fronts `@ndigo/generators` via Nx (alias `ndigo g`; see below).                                          |
| `ndigo add <capability>` | Plans a catalog capability; `--apply` writes the wiring (`--var`, `--force`, `--skipInstall`).           |

`generate` kinds: `package`, `component`, `readme`, `header`, `controller`,
`service`, `entity`, `middleware`, `config`, `migration`.

### Database (engine-agnostic)

The adapter-path `db` commands read the app's registered
`NdigoDatabaseAdapter`s (`@ndigo/orm`) — `--db <name>` selects among them
(`list`, `push`, `pull`, `studio`, `seed`, `rollback`). The remaining
commands front the app's declared `db:*` scripts.

| Command                     | What it does                                                                                                |
| :-------------------------- | :---------------------------------------------------------------------------------------------------------- |
| `ndigo db list`             | Prints the registered adapters and the default.                                                             |
| `ndigo db new [dir] [slug]` | Scaffolds the next versioned migration file (CLI-owned); `dir` defaults to `.` and a bare slug is accepted. |
| `ndigo db generate`         | Runs the app's `db:generate` (entities → migration).                                                        |
| `ndigo db migrate`          | Runs the app's `db:migrate` (the journaled runner).                                                         |
| `ndigo db status`           | Reports applied/pending migrations.                                                                         |
| `ndigo db push` / `pull`    | Schema push/pull, when the adapter supports it.                                                             |
| `ndigo db studio`           | Launches the engine's browser, when supported.                                                              |
| `ndigo db seed`             | Runs the app's seed routine.                                                                                |
| `ndigo db rollback [n]`     | Rolls back the last (or N) applied migrations.                                                              |

### UI registry

The `ui` family reads a shadcn-compatible registry (local file or HTTP URL),
resolves item dependencies, and installs the files into the aliases from
`ndigo.ui.json` (`src/ui`, `src/lib`, `src/components`, `src/hooks`).

| Command                  | What it does                                                                                                                          |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| `ndigo ui init [dir]`    | Writes `ndigo.ui.json` with the registry and alias defaults (`--force` overwrites).                                                   |
| `ndigo ui list`          | Lists registry items (`--registry`, `--json`).                                                                                        |
| `ndigo ui view <item>`   | Shows one item's metadata, valid variants, markup files, and README contract, installed copy first (`--dir`, `--registry`, `--json`). |
| `ndigo ui validate`      | Validates item shape, targets, and local file existence (`--registry`).                                                               |
| `ndigo ui add <item...>` | Installs items and `registryDependencies` (`--dir`, `--registry`, `--dryRun`, `--overwrite`, `--skipInstall`).                        |
| `ndigo ui catalog`       | Emits the A2UI catalog of installed items (`--dir`, `--registry`, `--json`).                                                          |
| `ndigo ui mcp`           | Runs the registry as a stdio MCP server (`--dir`, `--registry`, `--readOnly`).                                                        |

`ui add` writes `ui.lock.json` with a SHA-256 per installed file and installs
the item's npm dependencies with the application's package manager (detected
from its lockfile). When an item ships a `README.md` markup contract, `ui add`
installs it beside the item's first target (`<target dir>/README.md`) and
records `readme` and `docs` on the lock entry. A registry source outside the
application is recorded as the installed package's
`node_modules/@ndigo/ui/registry.json` path when present, keeping the lock
portable. Use `--skipInstall` when the dependencies are managed separately.

`ui view <item>` prints the item's metadata, valid `data-variant` names, the
README markup contract, and the contents of `.html` markup files when inspecting
an uninstalled registry item (`ui view app-shell --registry <source>` streams
the block markup). Without `--registry` it reads the installed copy recorded in
`ui.lock.json` first, so it works offline for an installed application; `--json`
includes the `readme` body, `variants`, and markup file `content`. `ui mcp`'s
`get_item` returns the same README and falls back to the installed copy when the
registry is unreachable.

`ui catalog` resolves the installed `@ndigo/ui` package's
`node_modules/@ndigo/ui/registry.json` first, so it works offline even when
`ui.lock.json` records a stale source-checkout path; recorded lock sources,
`ndigo.ui.json`, and the remote registry are fallbacks, and a missing local
registry points at `--registry node_modules/@ndigo/ui/registry.json`. It
projects the registry and `ui.lock.json` into an A2UI 1.0 catalog; only
installed `registry:ui` and `registry:block` items appear.

`ui mcp` exposes `list_items`, `search_items`, `get_item`, `get_catalog`,
`install_items`, and `validate_registry` to MCP clients. Installs are dry runs
by default; set `dryRun: false` to write. `--readOnly` omits the install tool.

Remote registries are read-only content sources: chunk and item file paths are
resolved against and contained within the selected local registry, HTTP(S)
fetches use a 10 s timeout and a 10 MiB cap, and chunks that declare includes
outside the selected registry fail with a message rather than silently
reading a broader path.

### Agents

`ndigo docs [guide]` lists the shipped framework guides (slug + title) or
prints one guide body by slug. The bodies ship with the CLI under
`node_modules/@ndigo/cli/assets/agent/guides/<slug>.md` alongside `guides.json`,
so an installed application can read every guide named in `docs-index.md`
offline; `--json` returns `{ version, count, guides }` or
`{ slug, title, url, content }`. Published copies live at
`https://ndigo.dev/guides/<slug>/`.

`ndigo verify`'s HTTP MCP check can authenticate with `NDIGO_MCP_HTTP_HEADERS`
(pre-set request headers) or `NDIGO_MCP_HTTP_LOGIN` (a JSON login request that
obtains the session cookie from the booted app); pair the login option with an
ephemeral app database env var for DB-backed sessions.

`ndigo mcp [dir]` runs the application's introspection tools as a stdio MCP
server: `get_manifest`, `get_commands`, `get_routes`, `get_config_keys`
(presence only), `get_best_practices`, `run_doctor`, `get_logs`, and the
capability authoring loop: `list_capabilities`, `get_capability`,
`plan_capability`, `apply_capability` (transactional), and `run_verify`.
`run_target` (build/test/lint) and `record_rule` (`.ndigo/rules/`) are omitted
under `--readOnly`, as are `apply_capability` and `run_verify` — both spawn
application processes. `--live` delegates to the application's own `scripts.mcp`.

`ndigo ai init [dir]` writes the managed `AGENTS.md` block and the shipped skills under
`.agents/skills/`; `--mcp` also merges the `ndigo` server into `.mcp.json`.
`ndigo ai check` exits `1` on stale content; `ndigo ai update` refreshes it, and
`--force` replaces drifted generated files.

### Maintenance and DX

| Command                                   | What it does                                                                                           |
| :---------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| `ndigo commands`                          | Lists every verb with its flags, positionals, and exit codes (`--json`).                               |
| `ndigo capabilities`                      | Lists, shows, or validates capabilities and UI items (`list`, `get`, `check`; `--json`).               |
| `ndigo docs [guide]`                      | Lists or prints a shipped framework guide body by slug (`--json`).                                     |
| `ndigo ai`                                | Generates agent context: `init`, `check`, `update` (`--skills`, `--mcp`, `--force`).                   |
| `ndigo doctor`                            | Environment diagnostics — the issue-report starter.                                                    |
| `ndigo info`                              | `doctor` plus the installed `@ndigo/*` packages.                                                       |
| `ndigo update [dir]`                      | Bumps `@ndigo/*` from a version manifest (`--check` compares; apply pins exact versions).              |
| `ndigo config`                            | Gets/sets app-level keys in `.ndigorc.json`.                                                           |
| `ndigo env [dir]`                         | Validates required env vars against `.env.example`.                                                    |
| `ndigo openapi [dir]`                     | Emits an OpenAPI document (`--out`, `--format json\|yaml`).                                            |
| `ndigo completion`                        | Prints a bash completion script (`--shell`).                                                           |
| `ndigo secrets keygen`                    | Prints a fresh base64url 32-byte key for `NDIGO_SECRET_KEY`.                                           |
| `ndigo secrets encrypt <value> <keyPath>` | Prints the `{cipher:v1:…}` marker for a config value bound to its key path (reads `NDIGO_SECRET_KEY`). |

Every command: `--help`/`-h`, `--version`/`-v`, exit `0` ok / `2` usage /
`1` runtime. Commands with a machine-readable form take `--json`: one JSON
document on stdout, diagnostics on stderr, exit codes unchanged, and human
output untouched without the flag. `inspect` always prints the manifest JSON
(and accepts `--json` as an explicit alias); `serve`, `build`, `test`, and
`mcp` have no `--json`. `ndigo routes` also takes `--toon` (one TOON document
on stdout) — **experimental**, measured against `scripts/toon-measure.mjs`
(−59% vs pretty / −36% vs minified JSON on a real 20-route manifest, the only
verb above the ≥30% keep-threshold so far), and the two flags error when
passed together. Scripts run **shell-free** (single commands only) so OS
signals reach the actual application — package-manager `run` wrappers and
dash-style shells both swallow `SIGTERM`.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports: `runCli(args)` — the dispatcher
the `ndigo` binary invokes — and `buildCliApp()`, the Stricli application
for embeddings.

## Development

```bash
pnpm --filter @ndigo/cli build:lib   # the bin runs from lib/ (Stricli route maps)
pnpm --filter @ndigo/cli test        # unit + real-bin integration lanes
```

## Contributing

Follow the repository's [contributing guide](../../CONTRIBUTING.md); lint
checks run with `--deny-warnings` (the `!` non-null assertion is banned).

## License

ISC — see the repository license.
