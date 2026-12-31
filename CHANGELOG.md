# Changelog

All notable changes to Ndigo are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Maintenance convention

- Every merged change that alters user-visible behavior adds an entry under
  `[Unreleased]` in the matching category (Added / Changed / Deprecated /
  Removed / Fixed / Security).
- Feature work links the relevant guide or architecture page where one exists;
  this file is the user-facing _what changed_.
- Entries are imperative, user-facing, and unnumbered; keep them short
  enough for release notes. Formatting is oxfmt-checked.
- Pre-1.0: entries accumulate under `[Unreleased]`; the first release cuts
  it as `## [1.0.0]`.

## [Unreleased]

> **UI extraction note:** Entries below that mention `@ndigo/ui` or
> `@ndigo/ui-web` record work done in this repository before those packages
> moved to the separate ndigo-ui project. No release shipped them here; the
> **Removed** entry is authoritative.

### Added

- `@ndigo/context`: `@imports(...classes)` composes configuration classes, so a capability's `@configurationProperties` class binds when only the importing app configuration is a boot source.
- `@ndigo/test`: `bootNodeAppWithHooks` boots a test app and awaits a `beforeStart`
  hook (the `createNodeApplication` seam) before returning it, so migrations and
  interceptor registration are not copied into every spec; a throwing hook closes
  the app.
- `@ndigo/test`: `bootBrowserEntry` runs a hand-rolled browser entry (`web/*.ts`) against
  server-rendered markup in jsdom with `fetch`/`EventSource` stubs and automatic restore,
  closing the runtime gap where entries were bundled but never executed.
- `@ndigo/ui`: indigo tonal ramp `--nd-palette-indigo-50`–`950` (OKLCH H270; step 700 is the brand indigo `#293896`), catalogued in `token-catalog.ts`.
- Migration lifecycle depth (`@ndigo/orm-drizzle`, `ndigo db migrate`):
  targeted forward apply (`--to <version>` / `migrate(migrations, { to })` —
  stage a rollout, never a rollback), a **dry-run preview**
  (`--dry-run` / `migrator.plan()` — pending migrations with their declared
  statements, nothing executes), **checksum verification** (generated
  migrations embed a SHA-256 of their statement text; the journal records it
  and a later run whose source declares a different checksum fails before
  any SQL — a post-apply edit cannot slip past), and a **SQLite-native
  lease** (`_ndigo_migration_locks`) that makes "one runner at a time"
  enforced: a concurrent migrator fails loud with the holder id, a crashed
  holder's lease expires and is taken over, and the lease renews after every
  applied migration. There is still no `down()` — forward-fix stays the
  rollback contract (the downgrade path is restore-from-backup, and the
  optional app-owned `rollback` hook is unchanged). See
  [ORM & Migrations](docs/guides/orm-and-migrations.md#1-the-runner-drizzlemigrator).
- Migration generation for declared constraints (`@ndigo/orm`,
  `@ndigo/orm-drizzle`): the committed schema snapshot advances to
  `predicate: 2` and projects the foreign key an owning relation implies
  (`@manyToOne`/`@oneToOne` with a declared join column),
  `@column({ unique: true })`, and single-column `@index()` definitions
  (default name `<table>_<column>_idx`). Generated migrations emit the
  matching DDL — inline `UNIQUE`/`FOREIGN KEY` fragments and idempotent
  `CREATE INDEX` statements — and a fresh database builds the same schema by
  construction (`createTableStatements` shares the projector). Constraint
  changes SQLite cannot `ALTER` (FK add/remove/retarget on existing columns,
  UNIQUE flips, added NOT NULL or UNIQUE columns) still route to the
  hand-written report, and older predicate-1 snapshots upgrade in place.
  CHECK constraints and composite indexes stay hand-written. See
  [ORM & Migrations](docs/guides/orm-and-migrations.md#the-fidelity-ceiling).
- `@index` decorator (`@ndigo/orm`): marks a `@column` field as carrying a
  single-column index, with an optional explicit name. DDL-only — runtime
  queries and the in-memory backend are unaffected.
- Management `/info` endpoint (`@ndigo/management`): opt-in deployment metadata
  assembled by an `InfoRegistry` of `InfoContributor`s — built-in `runtime` and
  `framework` groups plus the optional `build-info.json` (`app`, `git`,
  `builtAt`, projected through a schema that strips unknown keys). Contributors
  merge at the root; a throwing contributor is omitted. No environment or
  configuration values are served. See the
  [management endpoints guide](docs/guides/management-endpoints.md#4-info--deployment-metadata).
- Wildcard health-group includes (`@ndigo/management`): `health.groups.<name>.include`
  entries are wildcard patterns expanded against the registered indicators at
  request time — `'*'` selects every indicator and `'db*'` a prefix, while exact
  names keep working. A group matching nothing still answers `404`. `/sessions`
  and `/shutdown` stay unbuilt — each has a recorded reason and revisit trigger.
- Entry-package catalog (`entry-packages.json`): the `@ndigo/*` packages a new
  application installs directly are written down once, the
  [Package Map](docs/architecture/package-map.md) marks them, and `ndigo new`
  renders scaffold manifests from the same list. `pnpm manifest:check` fails
  when the catalog, the map, or the app templates drift.
- Agent authoring eval (`benchmarks/agent`): `pnpm bench:agent` runs a task
  fixture through a coding agent and grades the result with the app's own
  tests, `ndigo routes --json`, and a wire-level probe — never the agent's
  claim. Context variants (`none` / `agents` / `agents+skills`) measure what
  the managed context contributes; the harness and graders are validated in
  `pnpm test:tooling`, and the model run is manual, never a CI gate. See
  [`BENCHMARKS.md`](BENCHMARKS.md) and
  [`benchmarks/agent/README.md`](benchmarks/agent/README.md).
- MCP authoring loop (`ndigo mcp`): `plan_capability`, `apply_capability`, and
  `run_verify` return the same documents as the CLI verbs, backed by one
  shaping module; the mutating tools are omitted under `--readOnly`. See the
  [capabilities guide](docs/guides/capabilities-for-authoring-agents.md).
- `@ndigo/inspect`: a `jobs` manifest slice fed by a structural job-handler
  source, with no dependency on `@ndigo/jobs`.
- `@ndigo/platform-node`: `createNodeContext`, the build-only half of
  `createNodeApplication` — the same assembly and teardown without binding a
  port, for inspect entries and tests.
- Node app template: `ndigo new` scaffolds `src/inspect.ts` and an `inspect`
  script with `@ndigo/inspect`, so a generated app answers `ndigo inspect`
  from the start.
- CLI command index: `ndigo commands --json` describes route families and
  their default commands (`ndigo lint` runs `lint run`).
- Agent content: the vendored skill snapshot carries manifest and
  compatibility metadata, and the tooling lane verifies that skill command
  references still exist in the CLI route map.
- Web Locks lock driver (`@ndigo/locks`): `WebLocksLockDriver` uses
  `navigator.locks` (browsers and Node 24+) for same-origin mutual exclusion —
  non-blocking acquire via `ifAvailable`, the lease TTL emulated by releasing
  the underlying lock when it lapses, and local fencing (`renew`/`release`
  after expiry fail). `destroy()` releases only the instance's own locks.
  See the distributed-locks guide for the mapping and its divergences.
- Signal-backed event subscriptions (`@ndigo/context`): `Emitter.on` and
  `once` accept `{ signal }` (an `AbortSignal`). Aborting the signal removes
  the listener; a pre-aborted signal never registers it; a listener removed
  first (`off`, `clear`, `destroy`) detaches its abort listener so a live
  signal never retains the emitter. The DOM `addEventListener` shape, matching
  the framework's other cancellation surfaces.
- Request-scoped cancellation (`@ndigo/dispatcher`, `@ndigo/platform-node`):
  every HTTP route carries an `AbortSignal` — `getRequestSignal(route)` for
  interceptors and readers, `requestSignalValue()` for handler parameters, and
  `NodeRequest.signal` on the Node platform — aborted when the client
  disconnects or the shutdown deadline forces in-flight requests closed.
  Downstream calls (service client, ORM, AI) can derive cancellation from it.
  A graceful shutdown still gives in-flight requests `shutdownTimeoutMs` to
  finish; the abort marks the point where the server can no longer complete
  them.
- OAuth scope enforcement (issue #377): `Principal.scopes` with
  `hasScope`/`hasAnyScope`, the `@authorizedScopes(...)` decorator, and
  scope checks in `AuthRouteGuard`, `AuthMatrixGuard`, and the socket dispatch
  path (403 on HTTP, `1008 insufficient scope` on sockets). The JWT and OIDC
  adapters read the `scope` (space-delimited), `scp` (Azure AD), and `scopes`
  (custom) claims; `TokenSubject.scopes` emits the `scope` claim for
  store-less issuance. A scope requirement implies authentication.
- Benchmarks: `pnpm bench` is now a serial lane with JSON artifacts and an
  environment fingerprint, a committed reference baseline, `pnpm bench:compare`,
  and a user-facing [`BENCHMARKS.md`](BENCHMARKS.md). Comparator rows verify
  semantic equivalence before timing; `pnpm bench:http` compares four routes
  against Fastify, Express, and Hono; jsdom DOM targets that cannot execute
  module-script bundles fail fast with an explicit quarantine reason.
- `@ndigo/cli`: `ndigo routes --toon` — one TOON document on stdout for the
  route list, an experimental sibling beside the `--json` contract (issue
  #349). Measured first (`scripts/toon-measure.mjs`): on a real 20-route
  manifest TOON is −59% vs pretty / −36% vs minified JSON; `ui list`'s
  heterogeneous registry items measure −21%/<0% and stay JSON-only. The two
  flags error together, `--json` stays canonical, the flag brief is marked
  `[experimental]` while TOON is a Working Draft, and the SDK arrives as a
  regular lazily imported dependency (CLI startup untouched).
- `@ndigo/view-toon`: the TOON view technology — `TOONView`
  (`text/toon;charset=utf-8`), `toonViewResolver(viewName, options?)` for
  opt-in per-route negotiation (register the JSON resolver first:
  registration order is what keeps JSON the default), and `encodeToon()`
  for synchronous in-process prompt composition. `@toon-format/toon` is a
  regular pinned dependency (spec v4.4), so the wire surface fails at
  install time, never as a request-time missing-module error. Supersedes
  part of the earlier TOON response scope: TOON may appear in HTTP responses as an explicitly
  composed representation with an app-registered `.toon` extension; the
  framework wires nothing for it, and storage, SSE, WS/STOMP, external
  protocols, MCP results/schemas, and every negotiation default stay
  out of reach. JSON remains the fallback and the fixed default
  everywhere.
- `@ndigo/ai`: provider-neutral agent contracts — messages, streaming events,
  structured output, and a bounded tool-calling loop over `@ndigo/mcp` tool
  sources, with GenAI spans, rate limits, and rollout flags.
- `@ndigo/ai-sdk`: the Vercel AI SDK integration layer (`ai`), the only package
  that imports the SDK; tools are declared but executed by the agent loop.
- `@ndigo/mcp`: `MCPToolRegistry.from(dispatcher)` now accepts the real
  dispatcher type, and `argumentResolvers` binds parameterized tools through
  the same chain HTTP uses. Tools without it fail with a clear error instead
  of a missing-resolver crash.
- `apps/21-ndigo-agent-lab`: a local-model tool loop over the same
  `@toolMapping` handlers served by HTTP and MCP, streamed over SSE with one
  trace.
- `@ndigo/boot`: `ApplicationBuilder.fromConfig(url, options?)` accepts TOON
  documents — a `.toon` address suffix decodes as TOON
  (query strings and fragments stripped first), an explicit
  `format: 'json' | 'toon'` option overrides the address, and `format:
  'json'` over a `.toon` address errors instead of silently re-parsing.
  Extensionless and `.json` addresses stay JSON, the optional
  `@toon-format/toon` peer is only resolved on the TOON path, and the
  decode contract is identical to `.toon` config files (strict mode,
  JSON-shaped rename hint, object shape guard, bounded diagnostics).
- `@ndigo/ui`: the owned design system — canonical `--nd-*` tokens, the opt-in
  base layer, the typed token catalog, and a shadcn-compatible copy-in registry
  (41 items: theme, element foundation, native-first and Zag.js primitives, and
  five blocks).
- `@ndigo/cli`: the `ui` family — `ui init`, `list`, `view`, `validate`, `add`,
  and `mcp` (a stdio MCP server for registry discovery and installation).
- `@ndigo/cli`: `mcp` — a stdio MCP server over application introspection
  (`get_manifest`, `get_routes`, `get_config_keys`, `get_best_practices`,
  `run_doctor`, `get_logs`, `run_target`, `record_rule`), with `--readOnly`
  gating and `--live` delegation to the app's `scripts.mcp`.
- `@ndigo/cli`: one `--json` contract across `doctor`, `info`, `logs`,
  `config list`, `env`, `openapi`, `db status`, `lint`, `typecheck`, and
  `routes` — one document on stdout, diagnostics on stderr, exit codes
  unchanged, human output untouched without the flag. `ndigo commands` (and
  the MCP `get_commands` tool) publishes the command index with flags,
  positionals, and exit codes.
- `@ndigo/cli`: `ai:init`/`ai:check`/`ai:update` — a version-matched managed
  `AGENTS.md` block, nine skills under `.agents/skills/`, and optional
  `.mcp.json` wiring, generated from `tools/agent-content/` and shipped with
  the CLI. `create-ndigo-app` gains `--agents`/`--no-agents` for the bootstrap
  pointer.
- `create-ndigo-app`: `--ui`/`--no-ui` — browser scaffolds can opt into the
  Ndigo design system. The flag writes the version-free pointers only
  (`ndigo.ui.json` with the `ndigo ui init` aliases, a `src/styles.css` that
  imports `@ndigo/ui/tokens.css`, and the `@ndigo/ui` dependency); components
  and the lockfile stay with `ndigo ui`. Off by default and never implied by
  `--yes`; `--ui` without `--kind` means browser, and `--kind node --ui` is a
  usage error.
- `@ndigo/cli`: `ui catalog` and the `get_catalog` MCP tool — an A2UI 1.0
  catalog derived from the registry and the application's `ui.lock.json`, so
  an agent can only generate components the application installed.
- `@ndigo/mcp`: MCP tools projected from dispatch metadata — `@toolMapping`
  handlers serve `tools/list`, `tools/call`, resources, and prompts over stdio
  and Streamable HTTP, with read-only and `@whenFeature` policy, OpenAPI schema
  parity, and one GenAI span per call. `ndigo add @ndigo/mcp` runs the
  `mcp-setup` generator. `@ndigo/platform-node` exposes the raw request on the
  route for transport-owning handlers.
- `@ndigo/view-webcomponent`: WebMCP tools — `provideWebMcpTools` /
  `declareWebMcpTool` (AbortSignal lifecycle), `AsWebMCPElement`
  (connect/disconnect registration), and `webMcpToolForHandler` (schema from
  `@parameters` + `validatedBy`).
- `@ndigo/mcp`: MCP Apps — `_meta.ui.resourceUri` from `@toolMapping({ ui })`,
  `ui://` resources served as `text/html;profile=mcp-app`, a
  `createUiResource` single-file document helper, and the
  `io.modelcontextprotocol/ui` capability.
- `@ndigo/core` + `@ndigo/view`: `application/a2ui+json` and `A2UIView` — an
  A2UI 1.0 message-array representation selected by content negotiation, with
  an `a2uiViewResolver` helper and no A2UI runtime dependency.
- `@ndigo/ui`: the `a2ui-surface` registry item — `<nd-a2ui-surface>` renders
  A2UI 1.0 surfaces with `@a2ui/web_core` and the installed `nd-*` elements.
  The component map is generated from `registry.json` and filtered to elements
  the page defines; unknown components emit `nd-a2ui-error`.
- `apps/20-ndigo-ui-lab`: a browser lab for the full ndigo-ui registry — tokens,
  native-first primitives, Zag.js behaviour elements, and all five blocks — with
  keyboard and axe coverage.

- `@ndigo/cli`: the command surface expanded from the core (serve, dev,
  generate, db, inspect, doctor) to the full developer loop — `build`, `test`,
  `lint`, `format`, `typecheck`, `clean`, `info`, `config`, `routes`, `logs`,
  `completion`, `env`, `openapi` (`--out`/`--format`), `add` (installs an
  `@ndigo/*` capability and runs its setup generator), `update`
  (manifest-driven `@ndigo/*` bumps with `--check`), and `new --preset`
  (`minimal`, `browser`, `api`).
- `@ndigo/cli`: the engine-agnostic `db` family — `list`, `push`, `pull`,
  `studio`, `seed`, `rollback`, plus `--db <name>` selection on the existing
  `migrate`/`generate`/`status`. Commands front the app's `db:*` scripts or
  its registered adapter, so the CLI carries no ORM knowledge.
- `@ndigo/orm`: the `NdigoDatabaseAdapter` contract and `runDbCommand`
  dispatcher — the seam `@ndigo/cli` talks to, with engine packages providing
  adapters (`@ndigo/orm-drizzle` ships `createDrizzleAdapter`).
- `@ndigo/generators`: `entity` (real `@entity`/`@column` template),
  `controller`, `service`, `middleware`, and `config` generators, plus
  `redis`/`jobs`/`socket`/`cache` setup generators invoked by `ndigo add`.
  The `app` generator gains `--preset` and an `api` preset that scaffolds a
  sample entity and a database adapter registry.
- `@ndigo/openapi`: `writeOpenAPISpec` — generate an `OpenAPIDocument` and
  write it to a file (`json`; `yaml` reserved in the signature).
- `@ndigo/ai-sdk`: `provider.chatModel` model naming plus `provider/rollout`
  setup; the same integration is reachable through `@ndigo/ai` (agent) and
  `@ndigo/mcp` (tool registry).
- `@ndigo/boot`: `application.json` decode-time file context, rejected absolute
  URLs, and safer JSON path segmentation.
- `@ndigo/cli`: `doctor` and `info` surface their failing checks as issue-report
  starter text.
- `@ndigo/ui`: harden `nd-a2ui-surface` DOM projections (`tabindex` and
  `aria-live`) and support multiple surfaces in one element.
- `@ndigo/mcp`: `mcp` validation and generated tool naming checks for the
  `@toolMapping` surface.
- `@ndigo/mcp`: `createUiResource`'s body renderer, `scriptType` runtime
  check, and CSP-domain validation.
- `@ndigo/cluster`: `waitForExit` now resolves for a child that has already
  exited, and maps signal termination to a defined exit code — removes an
  intermittent supervisor shutdown hang.

- `@ndigo/auth-client` (issue #61): the **OIDC refresh-token grant** —
  `OIDCAdapter.refresh(refreshToken)` performs the `grant_type=refresh_token`
  exchange (discovery-resolved, client-secret auth for confidential clients)
  and verifies the response's ID token through the full path with no nonce
  and subject stability against the token's binding. Refresh tokens are
  captured at code exchange and bound to the verified subject in a
  `refreshStore` (default in-memory, `pendingStore`-style instance affinity);
  only captured tokens are redeemable — access/ID tokens are rejected before
  any network call — and rotation consumes the presented token single-use.
  Provider rejections (`400 invalid_grant`) surface as `invalid_token`.
  `exchangeCodeForTokens` now returns `OIDCResult` (the `AuthResult` plus
  `refreshToken`), the adapter gains an optional `prompt` authorization
  parameter (several providers require `prompt: 'consent'` before granting
  `offline_access`), and `AuthClient` captures rotated refresh tokens from
  any refresh-capable adapter and presents them on `client.refresh(adapterId)`.
  The conformance leg runs against a live provider: `18-ndigo-auth-playground`
  mode 6 captures the embedded `oidc-provider`'s refresh token **server-side**
  and redeems it via `GET /oidc/refresh`, rotation included.
- `@ndigo/auth-core`: `AuthResult` gains an optional `refreshToken` seat for
  rotation-capable adapters.
- `@ndigo/flags-openfeature`: the **browser entry**
  (`@ndigo/flags-openfeature/web`) — `WebOpenFeatureFlagEvaluator` over
  `@openfeature/web-sdk` (static-context snapshot semantics, the same
  reason/error mapping, `null` narrowing, and never-throw boundary as the
  server evaluator) — and **`FeatureFlagTelemetryHook`**: one
  `feature_flag.evaluation` span per evaluation with the OTel feature-flag
  semconv attributes (`feature_flag.key`, `feature_flag.provider.name`,
  `feature_flag.result.reason`, `feature_flag.result.variant`, `error.type`
  on abnormal outcomes), usable on both SDKs and inert until telemetry
  providers are wired. Security Hardening gains the browser recipe and provider
  notes (flagd/OFREP).
- `@ndigo/platform-node`: the flag targeting-context
  seam — the **`FLAG_CONTEXT_RESOLVER`** entry
  (`FlagEvaluationContextResolver`; default
  `SessionPrincipalFlagContextResolver`: the session-bag principal's id as
  the targeting key with its roles as attributes, falling back to the
  client address; `ClientAddressFlagContextResolver` ships for
  address-only targeting), and **late-bound gate dependencies**: the
  `FeatureGateInterceptor` now resolves `FLAG_EVALUATOR` /
  `FLAG_CONTEXT_RESOLVER` from the application context per check, so
  app-level entry overrides (the vendor-bridge recipe included) reach
  `@whenFeature` routes instead of pinning the auto-configuration
  defaults.
- `@ndigo/flags`: the evaluation vocabulary widens to the full
  OpenFeature surface — reasons `CACHED`/`UNKNOWN`/`STALE`, error codes
  `TARGETING_KEY_MISSING`/`INVALID_CONTEXT`, and an optional
  `flagMetadata` on `FlagEvaluation` (`DISABLED` is documented as a
  successful evaluation).
- `@ndigo/flags-openfeature`: the **OpenFeature bridge** — a
  `FlagEvaluator` over `@openfeature/server-sdk` clients (global,
  domain-scoped, or explicit), never-throw at the boundary, provider
  `flagMetadata` passed through; vendor flagging (flagd, OFREP,
  LaunchDarkly, …) plugs in behind the existing SPI, so `@whenFeature`
  gates and app code stay unchanged.
- `@ndigo/generators`: the **`app` generator** — scaffolds a demo
  application under `apps/NN-ndigo-<slug>` from the `01-ndigo-hello` (browser)
  or `02-ndigo-hello-node` (node) shape, allocating the reading-order number
  and dev port automatically (the port scan covers the ladder's documented
  conventions; explicit `--number`/`--port` fail loud on collisions). The
  generator factories now load through Node's native TypeScript stripping —
  Nx-loaded generator files import their own modules with `.ts` specifiers,
  rewritten on emit by `rewriteRelativeImportExtensions`.
- `@ndigo/cli`: **`ndigo new <name>`** (`--kind`, `--number`, `--port`,
  `--description`, `--dry-run`) fronts the app generator through the
  workspace's Nx bridge; `ndigo generate app` fails with a pointer at it (one
  canonical path per artifact).
- `@ndigo/generators` (drive-by, 2026-11-01): the `package` generator's
  manifest now ships `files: ["api", "lib"]` — the docs standard the manifest
  gate enforces.
- `@ndigo/flags`: feature flags — the **`FlagEvaluator`** SPI
  (typed, async, **never-throw**: abnormal evaluation returns the supplied
  default with a `reason` + `errorCode`), the zero-config
  **`PropertyFlagProvider`** (flag `name` → `feature.<name>` properties,
  read-through so `environment.refresh()` flips flags live; **percentage
  rollouts** via `feature.rollout.<flag>` ∈ [0, 1] bucketed per targeting
  key — `SPLIT` reason), the **`@whenFeature`** class/method gate metadata
  (flag-key validated at decoration time), and the `FLAG_EVALUATOR` entry
  token.
- `@ndigo/platform-node`: the **`FeatureGateInterceptor`** —
  default-on in the node mapping, evaluates `@whenFeature` gates per
  request and denies an off flag with a 404 problem document
  (`urn:ndigo:not-found`; the `@FeatureGate`/`DisabledFeaturesHandler`
  analog); the default `FLAG_EVALUATOR` entry reads the application
  environment.
- `apps/04-ndigo-api`: the gated `/gated-report` demo route
  (`@whenFeature('gated.report')`, `feature.gated.report` in
  `config/application.json`).

- `@ndigo/orm-drizzle`: migration **files** — `loadMigrations(dir)`
  (one versioned module per file, `db/migrations/<NNNN>-<slug>.ts` by
  convention), `nextMigrationVersion(dir)`, and `migrateOnBoot({dataSource,
  dir})` — apply pending journaled migrations at boot, failing closed. The
  runner contract is unchanged.
- `@ndigo/orm-drizzle`: schema **generation** — `projectEntities`,
  `diffProjections`, `renderMigrationFile`, and the committed `schema.json`
  snapshot (`renderSnapshot`/`readSnapshot`, `predicate: 1`). Generation is
  a diff against the committed snapshot; constraints the metadata cannot
  express are reported, never emitted silently.
- `ndigo db new|generate|status`: scaffold the next versioned
  migration, generate one from entity metadata (runs the app's
  `scripts.db:generate`), and report the journal (runs the app's
  `scripts.db:status`).
- `apps/04-ndigo-api`: the migration reference consumer — `db:migrate` /
  `db:generate` / `db:status` scripts, committed baseline migration +
  `db/schema.json`, `migrations.{runOnBoot,dir}` configuration with
  `migrateOnBoot` in the start path, and config-file loading
  (`config/application.json`) as the dotted-key carrier.
- Browser Authentication & OIDC — ORM & Migrations (the journaled lifecycle, the snapshot
  freshness gate, and the fidelity ceiling).
- `@ndigo/rate-limit`: the `RateLimiter` SPI as a leaf package —
  async `consume`, `RateLimitPolicy`/`RateLimitResult`,
  `validateRateLimitPolicy`, `likeRateLimiter`, `FixedWindowRateLimiter`
  (moved from `@ndigo/platform-node`), and the `RATE_LIMITER` context
  token. The platform interceptor awaits, the entry registers under the
  token, and apps import `RateLimitPolicy` from the new package (clean
  cutover — no re-exports).
- `@ndigo/redis/rate-limit`: `RedisRateLimiter` — the shared-store
  fixed-window driver, one Lua script per consume (INCR, PEXPIRE on the
  first request of a window, PTTL as the `Retry-After` basis), keys
  `ndigo:rl:<namespace>:<windowMs>:<key>`, windows anchored at first
  request; budgets survive restarts and N processes share one budget
  (fail-closed by default; `onError: 'fail-open'` logs through
  `@ndigo/log` and allows).
- `@ndigo/platform-node`: opt-in TLS origin with
  native HTTP/2 — `tls?: TLSServerOptions` on `HTTPServerOptions` and the
  adapter (`key`/`cert`/`ca` inline-or-path, `minVersion?`, `ciphers?`,
  `clientAuth?` for mutual TLS, `maxConcurrentStreams?` to bound h2
  streams per connection), plus the all-or-nothing `NDIGO_TLS_KEY` /
  `NDIGO_TLS_CERT` + optional `NDIGO_TLS_CA` env pair (default adapter only;
  blank values count as unset). TLS material switches the listener to an
  `http2.createSecureServer` in `allowHTTP1` mode — ALPN negotiates h2
  with an HTTP/1.1 fallback, and WebSockets keep riding h1.1 (no RFC 8441
  in `ws`/browsers). Plaintext, edge-terminated stays the default posture;
  a half-configured env pair throws rather than silently serving
  plaintext.
- `@ndigo/platform-node`: the **`createNodeApplication(sources, options)`**
  lifecycle preset — composes `NodeAutoConfiguration` and `NodeEnvironment`
  with config files (new default reader `nodeConfigFileReader`), the
  `configureBuilder` / `beforeStart` hooks, extra teardown `resources`, and
  the `SIGINT`/`SIGTERM` wiring, then starts the managed `HTTP_SERVER` and
  returns `{ context, server, port, close }`. Every implicit action has a
  `false` switch; `ApplicationBuilder` and `gracefulShutdown` stay public
  and unchanged.
- `@ndigo/platform-node`: `HTTPServer.port` reports the **bound**
  port once started — the kernel-assigned port when `port: 0` was requested —
  and reverts to the configured port on `close()`.
- `@ndigo/platform-web`: the **`createWebApplication(sources, options)`**
  lifecycle preset — composes `WebAutoConfiguration` and `BrowserEnvironment`
  with the `DOMElementViewTarget` / `BrowserDispatcher` / `HashRouter` wiring
  and the first navigation, registers `VIEW_TARGET` / `DISPATCHER` / `ROUTER`,
  and exposes `root` / `eventMap` / `interceptors` / `initialPath` /
  `autoNavigate` / `beforeNavigate` / `platform` / `profiles` / `properties`
  options; `destroy()` is idempotent. The manual
  `MetadataConfigApplicationContext` path stays public and unchanged.
- `create-ndigo-app`: an unscoped `npm create ndigo-app` bin that
  scaffolds a standalone pnpm project (node or browser kind) using the
  presets (`createNodeApplication` / `createWebApplication`), with
  `--local` dev mode against the workspace, a copied decorator-lowering
  plugin, and a smoke + bundle guard in the generated app. Ships at 1.0.
- `@ndigo/ui`: six built-in visual themes — `ndigo-dark`,
  `ndigo-light`, `solarized-dark`, `solarized-light`, `high-contrast-dark`, and
  `high-contrast-light` — with `createTheme`, `withThemeTokens`, `applyTheme`,
  `removeTheme`, and `themeToCss`. Themes override only `--nd-*` color tokens
  and switch through `data-theme` in CSS, so a theme change needs no
  JavaScript; the legacy `dark`/`light` values alias the Ndigo themes.
- `@ndigo/router` + `@ndigo/dispatcher`: per-request theme negotiation
  — `REQUESTED_THEME_ATTRIBUTE` (`requestedTheme`), `THEME_ATTRIBUTE`
  (`theme`), `applyNegotiatedTheme`, `AttributeThemeResolver`, and
  `SystemThemeResolver`. `@ndigo/platform-node` stamps the `theme` cookie on
  HTTP and socket routes and registers the attribute resolver;
  `@ndigo/content` exports `normalizeThemeName` for untrusted names.
- `@ndigo/ui-web`: browser theme adapter — `connectBrowserTheme`
  resolves the `theme` cookie through `prefers-color-scheme` to the context
  default, applies the result, and returns a `setTheme`/`destroy` handle;
  `setVisualTheme` performs a single switch. `@ndigo/ui` gains the pure
  `resolveVisualTheme` and `themeAttributes` helpers, so framework packages
  never take a UI dependency.
- `@ndigo/oxlint-plugin`: the consumer lint surface. The plugin now
  ships eight rules and a typed `recommended` preset
  (`@ndigo/oxlint-plugin/recommended`), and every rule carries
  `meta.docs.url` plus its page URL at the end of every diagnostic
  (`https://ndigo.dev/lint/<rule>`), with a page per rule under
  [`docs/lint/`](docs/lint/README.md). `no-raw-console` and
  `no-browser-globals` rejoin the public set, de-hardcoded: they take
  `{ methods? }` and `{ extraGlobals? }` and leave path scoping to the
  consuming config's `overrides` (both opt-in — a pure browser app should not
  see the global guard).
- `@ndigo/advice` (new): runs the advice annotations declare. A
  `MethodInterceptorRule` pairs a `Matchable<MethodDescriptor>` with a
  `MethodInterceptor`, `MethodInterceptorRegistry` lets features contribute
  rules independently, and one `interception(...)` processor compiles them into
  one advice chain per method. Shadow weaving is the default — identity is
  preserved and self-invocation is advised — with a `Proxy` fallback for
  frozen, sealed, and function-shaped targets. `interceptMethods` and
  `createIntercepted` run the same compiler without a container.
- `@ndigo/core`: annotation primitives — `AnnotationKey`,
  `methodAnnotation`, `classAnnotation`, `annotationOf` (inheritance walk), and
  `ensureSymbolMetadata` — plus `matchAll`, `matchAny`, and `matchNot` beside
  `Matchable`. Keys follow `<namespace>:<name>[:<member>]`, where the namespace
  names the declaring package.
- `@ndigo/cli`: `ndigo lint init [dir] [--kind node|browser] [--force]
  [--json]` writes the recommended `.oxlintrc.json`, adds a `lint` script and
  the `oxlint` + `@ndigo/oxlint-plugin` dev dependencies, and refuses when an
  ancestor config already governs the directory.
- `create-ndigo-app`: scaffolded apps ship `.oxlintrc.json` (the recommended
  preset; the Node template adds `no-browser-globals`), a `lint` script, and
  the plugin dev dependencies, so a new project lints out of the box.
- Agent-facing package context (issue #557): every `@ndigo/*` package ships a
  version-matched export index at `docs/llms.txt`, generated from committed
  inputs (manifest, README, and the `src/index.ts` re-export graph) so it needs
  no build or TypeDoc run. Skills that declare a workspace package in their
  frontmatter (`ndigo-endpoint`, `ndigo-persistence`, `ndigo-reactive`,
  `ndigo-ui`, `ndigo-views`) also ship under that package's `skills/` for
  direct dependencies; the CLI assets stay authoritative. The managed
  `AGENTS.md` block and guide 37 document the installed read paths, and each
  skill gains an example prompt.
- `@ndigo/core`: the agent-bridge contract — `AgentBridge` and the
  registration-only `AgentToolHost` view, the `AgentTool` shape with its
  safety annotations (`readOnlyHint`, `untrustedContentHint`,
  `consequentialHint`, `debugging`), and the `snapshot`/`query`/`act`
  vocabulary — the neutral surface every agent host adapter implements
  (issue #558).
- `@ndigo/view-webcomponent`: `webMcpAgentHost`, the WebMCP adapter over the
  neutral `AgentToolHost` contract; the WebMCP tool types are that contract,
  and annotations pass through registration unchanged. A future UI SDK
  adapter implements the same types, so host swaps change only the adapter.
- `@ndigo/mcp`: per-call policy and secret-safe results (issue #559) —
  `authorize(call)` refuses a call as an `isError` tool result (never a
  protocol failure) before the handler runs; `confirm(call)` withholds a call
  pending a person (`Needs a person: …`) unless `authorize` accepts it;
  `@toolMapping({ secret: ['field.path'] })` replaces declared result fields
  with the shared `<redacted>` sentinel; tool-call spans record
  `gen_ai.tool.call.source` (the transport: `stdio`/`http`) and mark policy
  refusals with `gen_ai.tool.call.denied`.
- `@ndigo/dispatcher`: `@toolMapping` gains `secret`, the dot-separated result
  field paths the MCP registry redacts.

### Changed

- `@ndigo/context`: `@property(path, Type)` on a plain `@configuration` class now converts the value to the declared type (a numeric field is a number); without a `Type` the raw environment value is kept.
- Constructor input bags are now `*Init` instead of `*Options`/`*Config`
  (106 types across 33 packages), and constructor parameters are named
  `init`; `*Options` is reserved for per-call tweaks. No runtime behavior
  changed. See the
  [migration guide](docs/migrations/2026-12-21_INIT_NAMING.md).
- Factory-function input bags follow the same `*Init` convention (13 types,
  e.g. `MCPHostOptions` → `MCPHostInit`, `HTTPConfig` → `HTTPClientInit`),
  with parameters named `init`. See the
  [migration guide](docs/migrations/2026-12-21_INIT_NAMING.md).
- `ndigo lint init` writes `oxlint` `^1.98.0` (the workspace catalog), keeping
  the generated config aligned with the `@oxlint/plugins` type surface.
- `ndigo db generate` blocked-run messages list each destructive or
  unexpressible change and name an added NOT NULL column with the two-step
  recipe (add nullable, backfill, rebuild `NOT NULL`); a refused run writes
  neither a migration nor `db/schema.json`. The guide also documents an entity
  fixture factory for stable tests. See
  [ORM & Migrations](docs/guides/orm-and-migrations.md#adding-a-required-column-two-step-recipe).
- `@ndigo/ui`: `--nd-color-info` moves to the teal family (`#54cec2` dark, `#007b71` light) so informational status sits 82° from the accent hue instead of 3.7–13.4°.
- Public interceptor classes and their options types now state their pipeline
  (`<Concern><Pipeline>Interceptor`): the colliding `RetryInterceptor` became
  `RetryHTTPInterceptor` (`@ndigo/http`) and `RetryMethodInterceptor`
  (`@ndigo/resilience`), with `CacheInterceptor`, `CachedInterceptor`,
  `CORSInterceptor`, `NodeSessionInterceptor`, and 26 other classes renamed the
  same way. `Symbol.toStringTag` follows the new names. See the
  [migration guide](docs/migrations/2026-12-08_INTERCEPTOR_NAMES.md).
- `@ndigo/telemetry` / `@ndigo/management`: metric snapshot providers now
  stack instead of replacing each other — every registered source merges with
  the management feature-aggregator fallback into one `/metrics` plane, newest
  registration first. A repeated metric name merges its attribute series, keeps
  the higher-precedence value for an exact duplicate, and takes
  `type`/`unit`/`description` from the higher-precedence source.
  `unregisterMetricSnapshotProvider(provider)` removes one registration and
  restores the previous source; the no-argument form still clears the stack.
- `@ndigo/telemetry` / `@ndigo/management`: `/metrics` Prometheus exposition
  names carry the unit suffix Prometheus conventions derive from the meter
  unit — `s` → `_seconds`, `By` → `_bytes`, annotation units add none — so the
  semconv duration histogram scrapes as
  `http.server.request.duration_seconds_count`. Existing dashboards can keep
  the declared names with `management.endpoints.metrics.unitSuffixes: false`
  (or `prometheusUnitSuffixes: false` on the auto-configuration).
- `@ndigo/orm`: `sortComparator` now defines a strict order between `null`
  and `undefined` (`null` before `undefined` in both directions), so a page
  mixing the two no longer depends on whether the value is an array element
  or an object property.
- `@ndigo/core`: `isJSONValue`, `isJSONObject`, and `isJSONArray` now require
  the value to survive a JSON round trip with its prototype intact, matching
  the documented contract. Class instances and Array subclasses are no longer
  treated as JSON values; plain objects, arrays, and null-prototype records
  are unchanged.
- `@ndigo/core`: `KeypathConverter` accepts only the grammar the framework
  uses — dotted identifier segments, non-negative integer indices
  (`items[0].title`), and quoted keys for non-identifier segments
  (`user["first-name"]`). Trailing text (`user-name`, `a[1x]`) now returns
  `null` instead of a silently truncated prefix, and bare bracket keys
  (`a[k]`) are no longer parsed; keys that are not keypaths stay literal at
  the call sites that accept literal keys. Pre-1.0 breaking change; the
  class's API docs carry the grammar.
- `@ndigo/view-webcomponent`: the `@TagMapping` and `@ViewMapping` decorators
  are renamed to `@tagMapping` and `@viewMapping`, matching the camelCase
  decorator convention every other Ndigo decorator follows (the old exports
  are removed — update imports and usages; the decorators' callable-object
  helpers `define`/`delete`/`of` are unchanged). Pre-1.0 breaking rename; see
  the [web components guide](docs/guides/building-a-browser-app.md).
- `ndigo inspect` derives routes and handler mappings from the live
  application context instead of requiring a separately wired inspection
  source. Explicit `routes` / `mappings` inputs still win, and an explicit
  `null` is still an error.
- Capability and UI installs are transactional: a failed package install,
  write, or a file changed between plan and apply rolls back every written
  file and JSON edit and restores `package.json` plus the lockfile to their
  pre-apply bytes. The `--json` document carries `rolledBack` and
  `failedStep`, and a failed UI install now exits `1`. See the
  [capabilities guide](docs/guides/capabilities-for-authoring-agents.md).
- Standard error and promise protocols: `@ndigo/util` exports `isError`, which
  prefers the standard `Error.isError` brand check (cross-realm safe — worker,
  VM, and child-process errors) with an `instanceof` fallback, and
  `getErrorMessage`/`toError` use it. Runtime error boundaries (boot, context,
  HTTP retries, Redis, sockets, cluster, flags) use it too. `toAsyncDestroyable`
  uses `Promise.try`, so a synchronously throwing dispose rejects instead of
  throwing out of `destroy()`.
- Explicit resource management (issue #783): `@ndigo/factory` exports
  `toDestroyable` / `toAsyncDestroyable`, bridging standard
  `Symbol.dispose` / `Symbol.asyncDispose` resources onto the container's
  `Destroyable` / `AsyncDestroyable` contracts (idempotent, nullish-safe,
  errors propagate; the sync adapter refuses async-only resources). The
  container never recognizes the symbols implicitly. Caller-owned types carry
  them: `ctx[Symbol.dispose]()`, `await app[Symbol.asyncDispose]()`, and
  `@reactive` instances — all idempotent twins of `close()`/teardown. A
  rejected `AsyncDestroyable.destroy()` is now reported instead of becoming an
  unhandled rejection. No contract or target change; consumer `tsconfig`s that
  use `using` add `"esnext.disposable"` to `lib`.
- Signals declarations (#842): `@signal`, `@computed`, `@effect`, and
  `@reactive` now record `signals:signal:<field>`,
  `signals:computed:<getter>`, `signals:effect:<method>`, and
  `signals:reactive` on the class metadata record, so tooling can discover
  reactive members — and detect a class that declares them without `@reactive`
  — without importing `@ndigo/signals`. Execution stays definition-time:
  values remain per instance in the construction handoff. `@reactive` now
  preserves the declared class name, throws when applied twice, and documents
  the required decorator order (innermost, so outer class decorators receive
  the activated subclass; `@tagMapping` in particular).
- Annotation key space (issue #838): every annotation key now follows the
  `<namespace>:<name>[:<member>]` grammar and every decorator writes one key.
  `@scheduled` stores under `schedule:scheduled:<method>` (was
  `schedule:<method>`); `@configurationProperties` stores one
  `{ prefix, relaxed, schema }` record (was four class keys); `@entity`
  stores `{ name }` (was marker + `orm:entityName`); `@property` stores
  `{ path, type }` (was path + `config:propertyType:<field>`); the `@*Call`
  family stores per-method keys (was one class-level map), so a subclass's
  call configs union with the ones it inherits. Inherited `@scheduled` and
  `@jobHandler` methods now register on decorated subclasses, and the
  startup diagnostic warns only about annotations an advice rule is expected
  to claim (`{ advised: false }` opts scanner metadata out). Decorator names,
  call signatures, and the supported read functions are unchanged. See the
  [migration guide](docs/migrations/2026-11-28_ANNOTATION_KEY_SPACE.md).
- Annotation and advice model:
  `@cached`, `@traced`, `@counted`, and `@transactional` now declare instead of
  wrapping the method, and an interceptor runs each one. A decorated method on
  an unadvised instance is inert, so applications register a rule for the
  capabilities they use — the container processor warns once per class when an
  annotation nothing claims would otherwise run silently. `@transactional`
  nesting joins the open boundary instead of opening a second one.
  `@traced`/`@counted` advisory stays synchronous, so a sync method stays sync.
  See the [migration guide](docs/migrations/2026-11-20_ANNOTATION_ADVICE_MODEL.md).
- Selection moved out of interceptors: `MethodInterceptor.matches` is replaced
  by a rule's `when` matcher, and fail-loud spec checking moves to
  `validate(method)`, called once when the plan is compiled. Ordering is a
  stable sort on the rule's `order`, then the interceptor's, then
  `AdviceOrder.Application`; the shipped capabilities name their own band.
- Lint rule keys follow one naming scheme: `no-*` (prohibition), `require-*`
  (requirement), `valid-*` (well-formedness). Renamed:
  `no-cross-paradigm-decorators` → `no-mixed-decorator-paradigms`,
  `no-string-registry-lookup` → `no-string-token-lookup`,
  `no-duplicate-mapping-path` → `no-duplicate-mapping`,
  `internal/requires-doc-header` → `internal/require-doc-header`,
  `internal/tsdoc-syntax` → `internal/valid-tsdoc`.
- Every app under `apps/` declares `"lint": "oxlint"`; the in-repo `app`
  generator writes the same script (in-repo apps inherit the root config).
- Agent skills are authored in the standalone
  [`ndigo-skills`](https://github.com/ndigo/ndigo-skills) repository. The
  monorepo vendors a pinned snapshot under `tools/agent-content/skills/`
  recorded in `skills.lock.json` (source, version, commit, per-file sha256);
  `pnpm agent-content:sync` refreshes it from a clean checkout and
  `agent-content:check` fails on drift, so builds no longer depend on a
  sibling repository being present.
- `@ndigo/platform-node`: rename `runNodeApplication` to `createNodeApplication`
  (and `RunNodeApplicationOptions` to `CreateNodeApplicationOptions`) for naming
  parity with `@ndigo/platform-web`'s `createWebApplication`. Hard cutover, no
  deprecated aliases (pre-1.0). Internal file renamed `run-node-application.ts`
  → `node-application.ts`.
- `@ndigo/auth-core`: the `Principal` contract gains `scopes`,
  `hasScope`, and `hasAnyScope`. Custom principal implementations must add
  them (return `[]`/`false` when the identity has no OAuth scopes); the
  framework's `DefaultPrincipal` takes scopes as its fourth constructor
  argument.
- `@ndigo/core`: the benchmark estate's LRU row exposed a structural flaw in
  the Map-insertion-order cache (O(n) eviction once delete tombstones pile up
  at the table front); main's #382 adopted a doubly-linked-list LRU in
  response. Measured against the estate's pre-382 baseline: `get`
  55.78 → 33.85 ns (−39%) and `set` 25.29 → 7.70 ns (−70%), both RME < 1%
  (`BENCHMARKS.md`).
- `@ndigo/dispatcher`: `RadixMetadataHandlerMapping._getHandler` candidate
  selection is a single allocation-free pass (was `filter()`+`reduce()` per
  request, identical winner semantics). Same-host bench: −8% static, −8.5%
  single-param, −2.6% deep, RME < 0.4% (`BENCHMARKS.md`).
- `@ndigo/router` / `@ndigo/dispatcher`: the resolved pattern is a normal
  optional `Route.pattern` property assigned directly, instead of a
  non-enumerable `Reflect.defineProperty` that pushed route objects into V8
  dictionary mode. Same-host bench: static 306 → 197 ns (−36%), fresh route
  373 → 202 ns (−46%), deep −26%, RME < 0.4% (`BENCHMARKS.md`).
- `@ndigo/dispatcher`: `RouteHandlerMethod.invoke` caches the handler's route
  mapping per instance and fast-paths zero-parameter handlers before the
  metadata read. Same-host bench: zero-param 99 → 3 ns, one path 173 → 57 ns,
  three mixed 329 → 220 ns, RME < 0.3% (`BENCHMARKS.md`).
- `@ndigo/dispatcher`: `validatedBy` memoizes the normalized failure for the
  three empty-body shapes per schema. Nullish bodies fail from the template
  before parsing; keyless plain objects are classified after a failed parse,
  so valid bodies pay nothing. Same-host bench: `{}` −7 to −10%, `undefined`
  −12 to −14%, valid unchanged (`BENCHMARKS.md`).
- `@ndigo/dispatcher`: validation failures carry one stack instead of two:
  the `ZodValidationError` cause is built with
  `Error.stackTraceLimit` scoped to zero and restored in `finally`, leaving
  the thrown `ParameterConversionError`'s stack as the only one. Same-host
  bench: invalid 10.95 → ~7.36 µs (−33%), empty `{}` −33 to −36%,
  `undefined` −38 to −39%, valid unchanged; rejection/valid ratio ~166× →
  ~110× (`BENCHMARKS.md`).
- `@ndigo/factory`: instance values are tracked in a name→value `Map` as well
  as the own property, so `getValue` reads a shape-independent Map entry
  instead of a megamorphic dictionary property. Same-host bench: entry lookups
  19.6 → 8.6–10.1 ns (−49 to −56%), dynamic 1/1,000 values −32 to −36%,
  `hasValue` hit 2.4 → 3.5–3.6 ns (`BENCHMARKS.md`).
- `@ndigo/factory`: a sentinel marks values registered as `undefined`, so
  `getValue` misses take one `Map.get` instead of two probes, and
  `hasInstance` reads a companion `Set` again. Same-host bench: `getValue`
  miss 6.30–6.36 → 4.55–4.57 ns (−28%), `hasValue` present 2.59 → 2.43 ns
  (`BENCHMARKS.md`).
- `@ndigo/orm`: `schemaForEntity` / `insertSchemaForEntity` memoize the
  derived Zod schema per entity class (module-level `WeakMap`s) instead of
  rebuilding it on every `persist`; the returned schema is shared and
  documented as immutable. Same-host bench: insert 15.16 µs → 735 ns (20.6×),
  update 14.64 µs → 441 ns (33.2×) (`BENCHMARKS.md`).
- `@ndigo/orm`: entity metadata is derived once per class (module-level
  `WeakMap`) and lifecycle hooks are iterated instead of filtered per entity.
  The `Symbol.metadata` polyfill read behind each `getEntityMetadata` call
  dominated scans. Same-host bench: `findAll` 10k rows 1.80 ms → 0.45 ms
  (−75%), `find` 367 → 119 ns, `persist(new)` 728 → 309 ns, `remove` 747 →
  304 ns (`BENCHMARKS.md`).
- `apps/07-ndigo-island`: migrated from Web Awesome to the ndigo-ui registry
  items — the form now uses native `<input>`/`<button>` with copy-in CSS and no
  component-library dependency.
- `@ndigo/cli`: the CLI underpinnings moved from `@oclif/core` v5 to
  `@stricli/core` — commands are `buildCommand` declarations, nested `db`
  routes use `buildRouteMap`, and the bin reads the same Stricli application
  the `runCli` embedding entry exposes. Exit-code contract unchanged
  (`0` ok / `2` usage / `1` runtime).
- `create-ndigo-app` is unchanged: it uses a hand-rolled argument parser (no
  OCLIF), so the migration did not apply to it.

- `@ndigo/generators`: the repo-only Nx generator collection moved
  out of `packages/` to `tools/generators/` (`private: true`) — it hard-codes
  this repository's layout and is never published. `packages/` now contains
  consumer packages only; `ndigo new` / `ndigo generate` are unchanged.
- **The project is renamed to ndigo**: packages
  publish under `@ndigo/*`, the CLI is `ndigo`, problem-type URIs are
  `urn:ndigo:*`, env vars are `NDIGO_*`, Redis keys are `ndigo:*`, session
  cookies are `ndigo-session` / `__Host-ndigo-session`, and the durable tables
  are `ndigo_sessions` / `ndigo_jobs` / `ndigo_queue_messages` /
  `_ndigo_migrations`. The repository becomes `github.com/ndigo/ndigo`. Dated
  historical records keep the old name pending the tracked scrub pass.
- `@ndigo/oxlint-plugin` + lint rules: repository-only rules moved
  out of the package into the internal plugin at root `src/oxlint/`, loading
  directly from TypeScript (rule IDs `internal/*`, e.g.
  `internal/no-internal-file-exports`). The package now ships the
  consumer-facing rules only; `pnpm test:internal` runs the internal specs.
- `@ndigo/oxlint-plugin`: `no-raw-console` and
  `no-browser-globals-in-isomorphic` returned to the internal plugin
  (`internal/*`) — both key off this repository's `packages/ndigo-*` layout,
  so they are inert or misleading in consumer projects. The package ships its
  six layout-independent rules until the two are de-hardcoded for app repos.
- `@ndigo/host`: dropped the `private: true` staging flag — the
  package is publishable and the `packages/` surface guard now carries
  no exceptions.
- `ndigo db generate` (2026-10-08 review, REV-002/REV-006): **fails loud**
  instead of emitting what the operator has not reviewed — a delta with
  destructive drops (dropped columns/tables) or changes the projection cannot
  express (type/nullability/PK) exits non-zero with the offending statements
  on stderr until acknowledged via `NDIGO_DB_ACCEPT_DROPS=true` /
  `NDIGO_DB_ACCEPT_UNSUPPORTED=true`. Previously the unsupported subset
  printed a warning, exited 0 and advanced the snapshot anyway, so the CI
  freshness gate could not see the DB/entity divergence.
- `/metrics` (2026-10-08 review, REV-003): the endpoint no longer dead-ends
  when no telemetry pull reader is configured — `ManagementAutoConfiguration`
  registers its feature aggregator as the fallback snapshot source, so
  feature counters (`counted` / `FeatureMetricAggregator`) are served in the
  Prometheus text + JSON views out of the box; a configured telemetry reader
  still wins.
- `@ndigo/telemetry` (2026-10-08 review, REV-004): the Prometheus text
  renderer keeps the first snapshot when two instrument names sanitize to
  the same exposition name (hyphen vs underscore class) and sanitizes
  attribute keys, so a scrape document can no longer carry malformed or
  duplicate metric names.
- `@ndigo/scheduler` (croner 10 → 11): DST handling is realigned with Vixie
  cron. A fixed-time job whose wall time falls in the spring-forward gap now
  runs at the first valid time after the gap (`0 30 2 * * *` in
  `Europe/Paris` fires 03:00, not 03:30), a job scoped to the skipped hour
  does not fire that day, and an interval job runs _through_ the repeated
  fall-back hour on both of its occurrences instead of jumping over it by the
  gap's length. Patterns using `?` in the day-of-month or day-of-week field
  now behave as the documented wildcard alias (`0 0 ? * MON` ran daily on
  10.x, now runs on Mondays). No API change: `@scheduled` specs, expressions
  and time zones are untouched.
- `@ndigo/content-i18next` (i18next 24 → 26): the adapter initializes with
  `initAsync: false` (the deprecated `initImmediate` alias it used was removed
  in i18next 26) and language resolution follows the 25.x matcher — a
  region-qualified code such as `fr-CA` still resolves to the base language, and
  `changeLanguage` requests no longer race. Behavior is unchanged for the
  adapter's surface; consumers that keep their own `i18next` copy alongside
  this package now need ≥26 for a single instance type.
- `@ndigo/orm-drizzle` (`@libsql/client` 0.17.4 → 0.18.0): the libSQL local
  driver now pools connections, so the transaction boundary is a real
  interactive transaction (`client.transaction('write')`, `BEGIN IMMEDIATE`)
  bound to the caller's async context instead of raw `BEGIN`/`COMMIT` on a
  single connection. Statements inside `run(fn)` — the Drizzle database, raw
  client calls, durable stores handed `dataSource.client` — join it as before;
  a statement from another async context now runs on its own connection instead
  of being silently enrolled in (and rolled back with) someone else's
  transaction, and the two cases that cannot be served this way fail loud:
  `TRANSACTION_ACTIVE` while an open transaction holds an in-memory database's
  only connection, `SQLITE_BUSY` on a concurrent write to a file database.
  `TransactionManager.run(fn)`, `@transactional` and the nested/concurrent
  rejection are unchanged.

- **API reference regrouped by source file** (`pnpm doc:api`, guides 12 and
  STYLE_GUIDE §5): each package's generated reference is now one module per
  source file instead of a flat list of kinds. `api/README.md` lists the
  files, each file page lists its own symbols, and symbol pages are namespaced
  by file (`api/<file>/classes/<Symbol>.md`). `_*.ts` internal files stay out;
  the `@module` header tag is retired (TypeDoc derives module names from paths —
  a package-wide tag collapsed multi-entry packages into duplicate modules) and
  the header generator, lint rule and 1,489 file headers were updated with it.
  Cross-file `{@link}` targets must now name their module
  (`{@link <module>.<Symbol> | Symbol}`); the doc-coverage gate was repaired (it
  had been checking the wrong reflection kinds and could never fire) and the 62
  public symbols it flagged are documented.
- `apps/02-ndigo-hello-node`, `apps/05-ndigo-api`, `@ndigo/generators`:
  the Node entrypoints adopt the `createNodeApplication` preset — no
  more `process.env['PORT']` mutation or hand-written start/shutdown
  assembly, and `05-ndigo-api` drops its hand-written config-file reader.
  Generated node apps infer the dev port from `{ port: … }` and no longer
  declare `@ndigo/boot` directly (the platform carries it).
- `apps/08-ndigo-views`, `apps/19-ndigo-hn`, `@ndigo/generators`: the
  browser entrypoints adopt the `createWebApplication` preset — no more
  hand-wired dispatcher/router/view-target assembly or duplicated hash-path
  helper. Generated browser apps ship `<name>-configuration.ts` (replacing
  `<name>-context.ts`) and no longer declare `@ndigo/router` directly.
- `@ndigo/content`, `@ndigo/context`, `@ndigo/dispatcher`: the theme
  registry is renamed `ThemeResolver` → `ThemeSource` (with
  `StaticThemeSource`, `CompositeThemeSource`, and `likeThemeSource`) and
  `setThemeResolver` → `setThemeSource`. `resolveTheme` is now
  `resolveThemeName` and runs per dispatch, not once at startup; the dispatcher
  writes the negotiated name onto `route.attributes.theme`. See the
  [theme-model migration guide](docs/migrations/2026-11-14_THEME_MODEL.md).
- Acronym casing follows STYLE_GUIDE §3.9 in camelCase identifiers: the
  `Ttl` family is now `TTL` (`defaultTTL`, `sessionTTLMs`, `accessTTLMs`,
  `refreshTTLMs`, `lockTTLMs`, `lockTTL`, `requireTTL`, `cacheTTL`,
  `nextTTLMs`, …), matching the constants and types that already used
  `TTL` (`DEFAULT_LOCK_TTL_MS`). Standalone `ttl`/`ttlMs` are unchanged.
  Pre-1.0 breaking rename for public options: `cache`/`redis` managers'
  `defaultTtl`, auth-server `*TtlMs` settings, and the `@scheduled`
  `lockTtl` spec key.

### Removed

- The Ndigo UI design system moved to its own project: `@ndigo/ui`,
  `@ndigo/ui-web`, the copy-in registry, and the `20-ndigo-ui-lab` /
  `22-ndigo-ui-storybook` apps. The framework keeps the UI integration
  contract (`@ndigo/view-webcomponent`, `@ndigo/platform-web`, theme
  negotiation, and the generic `ndigo ui` registry client) and ships no
  components or design system; the agent-lab reference app is renumbered to
  `apps/20-ndigo-agent-lab`. See
  [UI Components & Integration](docs/guides/component-integration.md).
- `@ndigo/proxy` is removed with no alias;
  `@ndigo/advice` replaces it. Selection moves to the rule, weaving defaults to
  shadow weaving, and annotation keys move to the declaring package's namespace
  (`proxy:retry` → `resilience:retry`, `cache:<method>` →
  `cache:cached:<method>`).
- `@ndigo/content`, `@ndigo/context`, `@ndigo/dispatcher`: the deprecated
  `ThemeResolver`, `StaticThemeResolver`, `CompositeThemeResolver`,
  `likeThemeResolver`, `setThemeResolver`, and `resolveTheme` aliases are
  removed ahead of 1.0; use `ThemeSource`, `StaticThemeSource`,
  `CompositeThemeSource`, `likeThemeSource`, `setThemeSource`, and
  `resolveThemeName` instead.

### Fixed

- `@ndigo/openapi`: schema projection failures now identify the route, handler,
  and schema site (`POST /api/echo (APIController.echo) request body schema …`)
  plus Zod's reason, instead of surfacing a bare `Transforms cannot be
  represented in JSON Schema`. The [OpenAPI guide](docs/guides/openapi-and-api-docs.md#schema-projection-rules)
  documents both rules: bound schemas must be JSON-Schema-representable, and
  document-visible bounds use `.min()`/`.max()`/`.regex()` because `.refine()`
  does not project.
- `ndigo verify`: failed app-script checks quote the child's first error line
  instead of the last five stack lines, so `ndigo verify --full` shows the
  failing schema's route/handler error directly.
- `ndigo ui add`: a registry addressed through a symlinked `node_modules`
  install (pnpm's `@ndigo/ui`) now installs without a `realpath` workaround;
  the containment check canonicalizes the candidate's base directory as well
  as the registry root, and still rejects `..`, absolute, and symlink escapes.
- `@ndigo/orm`: batched relation loading keys children by the raw foreign-key
  value, matching the per-entity path and the store's own identity (mixed
  `1`/`'1'` ids no longer match in one path only, and object ids no longer
  collapse to `[object Object]`); identity counters are seeded from manually
  assigned numeric ids so a later generated id cannot overwrite an entity;
  and the snapshot memoizes cloned `Date`/`RegExp`/`ArrayBuffer` values so
  shared references survive a restore.
- `@ndigo/auth-client`: `ClientAuthGuard` enforces `@authorizedScopes` and
  treats a scope requirement as implying authentication, matching the server
  guards; `AuthRouteMetadata` now carries `requiredScopes`.
- `@ndigo/ui`: switching or removing a theme clears custom `--nd-*` tokens
  too (the applied set is tracked; the catalogue alone missed them).
- `@ndigo/view-ejs`: `EJSViewResolver` forwards an inline `template` option
  instead of silently dropping it.
- `@ndigo/content`: the TTL content source coalesces concurrent misses (no
  stampede) and keys the cache unambiguously (a colon in the key no longer
  collides with the language separator); a single-tag `Accept-Language`
  carrying a `q` parameter is parsed; static content reads own keys only.
- `@ndigo/inspect`: configuration origin probes the exact declared key first
  (mirroring presence), and a null route source throws the same typed
  `FrameworkError` a null mapping source does.
- `@ndigo/http`: verb helpers no longer mutate the caller's init object;
  `Retry-After` honors the HTTP-date form; the status interceptor rebuilds
  from a clone so the original response stays readable; if-modified stores
  canonical validator keys and skips error responses.
- `@ndigo/view-webcomponent`: the identical-markup memo verifies the host
  still holds the committed nodes (an external mutation re-commits), and
  islands without a serialized model hydrate with a null model instead of
  being skipped by a selector that made the null branch unreachable.
- `@ndigo/locks`: the in-process driver sweeps expired leases instead of
  accumulating one entry per lock key forever, and fencing tokens are
  process-wide monotonic (a per-key counter could only stay safe by living
  forever, which is the leak).
- `@ndigo/scheduler`: when `maxRunTime` wins the race the lease stays with the
  still-running task and is released on its settlement, so a successor fire
  can no longer run concurrently with it.
- `@ndigo/redis`: `RedisLockDriver.destroy()` settles every release and seals
  the driver even when one fails, and closed-state rejections use
  `IllegalStateError` consistently.
- `@ndigo/jobs`: at most one heartbeat is in flight at a time, so a slow
  backend cannot leave an older beat to land after the terminal transition.
- `@ndigo/telemetry-web`: `shutdown()` disables the OTel globals, so a later
  configure registers fresh providers instead of being silently ignored.
- `@ndigo/management`: the process-global fallback metric snapshot source is
  cleared when the context is destroyed.
- `@ndigo/service`: a CRLF split across chunks no longer dispatches an SSE
  event early, and `finish()` flushes a final lone CR without keeping it in
  the value.
- `@ndigo/telemetry`: a synchronous throw from a patched method ends its span,
  and unchanged counter samples are skipped so polling `resolveAlerts()`
  cannot shorten the rate window and report spikes.
- `@ndigo/advice`: methods added after weaving stay bound to the target, so
  `proxy.newMethod()` no longer breaks `#private` access.
- `@ndigo/cache`: a failed cache-manager lookup warns in dev mode instead of
  silently disabling caching.
- `@ndigo/platform-node`: `HTTPServer` clears a rejected start promise so a
  failed `listen()` is retryable, and `close()` disposes an adapter that never
  started; session-cookie helpers append to `Set-Cookie` instead of replacing
  other queued cookies; matrix parameters use a null-prototype map like query
  parameters; static files take their extension from the basename only, and
  directory listings apply the dotfile policy.
- `@ndigo/platform-web`: the IndexedDB resource loader settles aborted
  transactions (and closes a connection whose blocked open later succeeds);
  retry-on-offline keeps a FIFO of pristine clones per method+url so concurrent
  identical requests no longer overwrite each other; a disposed reconnect
  trigger ignores new subscribers.
- `@ndigo/orm-drizzle`: `DrizzleUnitOfWork.flush()` runs sequentially in
  registration order and, with an optional `TransactionManager`, atomically;
  `DrizzleDataSource.init()` provisions entities added in later calls; the
  schema diff reports PK/UNIQUE/indexed/FK column drops as unsupported instead
  of emitting migrations SQLite rejects; `findPage` converts `COUNT(*)` to a
  number like `count()`.
- `@ndigo/auth-server`: the multi-scheme guard validates the extracted
  credential against the scheme that produced it, not every scheme's adapter;
  JWT refresh re-grants the scopes snapshotted in the refresh token;
  `InMemorySessionStore.rotate` refuses expired entries and keeps the old
  session when the store is at capacity; and an unknown stored password scheme
  yields the generic credentials denial instead of a 500.
- `@ndigo/auth-core`: scrypt hashes enforce minimum salt and key lengths
  (a degenerate stored hash reduced verification to a few bits) and the
  encoder refuses costs its parser would reject; `DelegatingPasswordEncoder`
  rejects prototype keys as scheme ids.
- `@ndigo/auth-client`: refresh-token rotation keeps the original nonce
  binding (the OIDC §12.2 check no longer disappears after the first
  rotation), and an explicit `origins: null` attaches the token everywhere as
  documented.
- `@ndigo/socket`: rejecting `verifyCredentials`/`authorize` seams now fail
  the session closed (ERROR + 1008) instead of escaping with the socket open;
  an async `onMessage` resolving `false` suppresses fan-out; a failed fan-out
  connect can be retried; and the STOMP status watcher is disposed on
  disconnect.
- `@ndigo/dispatcher`: an unregistered mapping no longer keeps dispatching
  (the radix index and candidate bucket are pruned); `/` and `/*` reject a
  second handler instead of silently overwriting; a copied execution chain
  appends the interceptors it is given; `!name=value` negates like
  `name!=value`; and re-registering a mapping replaces its path lookups
  instead of duplicating them.
- `@ndigo/router`: `afterCompletion` unwinds every interceptor whose
  `preHandle` ran, including the one that rejected (its completion is the
  documented redirect/cleanup hook); `RouteDefinition.url()`/`href()` reject
  missing and unknown parameters and URL-encode values, as documented; and
  partition routing prefers the longest matching mount prefix over a root
  mount.
- `@ndigo/view`: `ContentNegotiationManager` consults every structurally
  admitted file-extension resolver, not only `MappingMediaTypeFileExtensionResolver`
  subclasses.
- `@ndigo/view-webcomponent`: delegated events fire inside the shadow root
  (origin resolved from the composed path); `on(type, methodName)` resolves
  the method at registration instead of crashing at dispatch; a render
  resumed after `IframeViewTarget.destroy()` aborts instead of rebuilding the
  target; `SelectorViewTargeter` declines hosts whose target cannot be
  constructed; a same-tag child is reused only when it is model-aware; and
  `@tagMapping` is idempotent per class with a descriptive conflict error.
  Form-associated controls follow native dirty-value semantics: a `value`
  attribute write does not clobber an assigned live value, and form reset
  restores the default and clears that state.
- `@ndigo/core`: `MediaType` comparison and equality now include the
  structured-syntax suffix (`application/problem+json` no longer equals
  `application/problem+xml`); `experimental` is derived from the `x-`
  subtree instead of a condition that could never be true; `withCharset`
  returns the interned instance in canonical parameter order, as documented.
  `AnnotationHandle.has` reports declaration presence, so an annotation
  defined with an `undefined` value is no longer reported absent.
- `@ndigo/collections`: `Trie.delete` reports `true` for a word that is a
  prefix of another and iterates code points like `insert`/`search`, so
  astral keys are deletable; `BloomFilter` rejects non-finite `hashes`
  (NaN made `has()` vacuously true); `CountMinSketch.withTargetError`
  validates its rate and sizes the width for the expected load.
- `@ndigo/http`: one `HTTPAware` contract (`setHttp`, the one the barrel
  exports and `AsHTTPAware` implements) instead of a conflicting
  `setHTTP` declaration.
- `@ndigo/mcp`: the tool registry no longer mutates the dispatcher's shared
  handler methods to install its resolver chain; response entities are
  recognized by class rather than by `{ status, body }` keys; and tool body
  arguments are merged/rebuilt so primitive and multiple body parameters
  all bind.
- `@ndigo/ai-sdk`: provider finish reasons map explicitly onto
  `AIFinishReason` (`abort` → `interrupted`, `toolCall` → `tool-calls`)
  instead of being cast through.
- `@ndigo/http`: response bodies whose `Content-Type` carries parameters
  (`application/json; charset=utf-8`) now use the matching default parser
  instead of falling back to text; parser lookup strips the parameters while
  preserving a structured-syntax suffix (`application/problem+json`).
- `@ndigo/orm` / `@ndigo/orm-drizzle`: a nested transaction on a second data
  source no longer joins the first data source's boundary and executes on its
  connection; the async-context binding is scoped to its owning data source
  (and manager for the in-memory implementation).
- `@ndigo/platform-web`: `BrowserRouter` no longer pushes a duplicate history
  entry on back/forward (`popstate`), so browser history stops ping-ponging.
- `@ndigo/context`: a `@property` field keeps its initializer when the
  property is absent instead of being overwritten with `undefined`.
- Repo tooling: `internal/no-direct-integration-imports` exempts only the
  package that owns an encapsulated library, so cross-integration direct
  imports (`@ndigo/ai-sdk` → TOON, `@ndigo/signals` → `ai`) are reported.
- `@ndigo/orm-drizzle`: the migration projector no longer emits
  `ALTER TABLE … ADD COLUMN … NOT NULL` without a default — SQLite rejects
  it ("NOT NULL requires a default other than NULL"), so the statement class
  moves to the unsupported report and the operator hand-writes the migration
  with the backfill `DEFAULT` of their choosing. Added nullable columns
  still emit; the entry first shipped as part of the predicate-2 constraint
  work.
- `@ndigo/context`: `ApplicationContextAware` now exposes the injected
  `applicationContext` property in the public type, so an
  `AsApplicationContextAware` entry can resolve context values without a cast.
  Implementations that model unset as `null` remain assignable.
- `@ndigo/orm-drizzle`: `DrizzleDataSource.init()` treats the container's
  no-arg `Initializable` lifecycle call as a no-op, so a data source registered
  with `@entry(DATA_SOURCE)` boots; a later `init([Entity])` still creates the
  schema. The ORM wiring example now casts `DATA_SOURCE` to
  `DrizzleDataSource` for `migrateOnBoot` and `DrizzleEntityManager`.
- `@ndigo/orm-drizzle`: a `file:` data source creates its parent directory
  before opening the libSQL client, so a fresh app with
  `file:./data/app.db` boots without a manual `mkdir` ahead of `beforeStart`.
- `@ndigo/boot`: the route registry now includes controllers registered as
  `@entry()` instances. A generated Node app registers its controller that
  way, so its routes were missing from the registry (and from `ndigo inspect`)
  even though the dispatcher served them.
- `ndigo`: usage-class failures (unknown command, bad flag, missing argument)
  now exit `2`, matching the documented exit-code contract; runtime failures
  remain `1`.
- Docs lane: `scripts/check-doc-links.mjs` no longer resolves root-relative
  documentation-site routes (`/reference/…`, `/guides/…`, `/concepts/…`,
  `/ui/…`) as repository paths; it counts and skips them, since the site's
  route table is not in this repository. UI Components & Integration now links the vendored
  ndigo-ui skill instead of the maintainer-only `agent-local/` copy, so
  `pnpm docs:links` passes on a clean checkout (issue #505).
- `ndigo doctor` (2026-11-02 review follow-up): the Node floor was pinned at
  22 while root `engines` requires `>=24` under `engine-strict` — the
  diagnostic users attach to issue reports pronounced an unusable runtime
  healthy. The floor is 24 now, a parity spec fails the lane if it drifts
  from `engines.node` again, and `CONTRIBUTING.md` states the same floor.
- `apps/04-ndigo-api` (2026-10-08 review, REV-001): `migrations.runOnBoot`
  binds with strict boolean parsing — the string `"false"`/`"0"` (env/CLI
  sources) now stays **false**; `z.coerce.boolean()` applied `Boolean("false")`
  → `true` and silently enabled migration-on-boot. A misspelled flag now
  fails boot instead of flipping the default.
- `apps/04-ndigo-api`: the Drizzle controller opens the
  file-backed SQL store lazily inside `ensureInit()` — after `ensureDbDir()`
  — instead of at construction, so the lane boots on a fresh checkout
  (no pre-existing `data/` directory; libSQL CANTOPEN class) and tests can
  pin `NDIGO_DB_URL` before any request touches the store, as documented.
- `ndigo`: space-form nested commands
  (`ndigo db migrate`, `ndigo db new …`) printed topic help instead of running
  — the oclif `topicSeparator` was `:` so only `ndigo db:migrate` worked.
  `topicSeparator` is now a space; colon form keeps working.
- `ndigo`: one-shot commands (`db:*`, `inspect`,
  run-through scripts) received only `PATH` in their environment — config
  knobs like `NDIGO_DB_URL`, OTel endpoints and secret keys never reached the
  app script. The invoking environment now flows through (shell-free
  signal relays unchanged).
- `@ndigo/boot`: the profile resolver no longer reads
  `process.env` directly — `NDIGO_PROFILES_ACTIVE`, `NDIGO_PROFILES_DEFAULT`,
  and `NDIGO_PROFILES_GROUPS` resolve through `getEnv`, so booting through
  `ApplicationBuilder` / `Application` works in browsers and workers where
  `process` is absent instead of failing startup with `process is not
  defined`; profile precedence is unchanged.
- Docs: the CLI guide pointed readers at a mirror that never existed
  (`npx skills add ndigo/skills`) and used the deprecated `add-skill` CLI.
  It now installs the standalone skills repository with
  `npx skills add ndigo/ndigo-skills`.

### Fixed

- `@ndigo/cluster`: the crash-loop guard now tears down **every**
  sibling slot — a tripped cluster settles with `reason: 'crash-loop'`
  instead of hanging with live children; a spawn failure aborts fail-closed
  (no orphaned children); the worst sibling exit code survives a trip (floor
  1); and a `stop()` after an `abort()` is a no-op.
- `ndigo serve`: `--port` is now forwarded as the cluster's
  `basePort`, so `--cluster N --port P` gives every slot a distinct
  `PORT = P + slot` as documented — slots no longer collide on one port.
- `ndigo generate`: forwards each generator's declared flags
  (`--package`, `--file`, `--force`, `--className`, `--summary`, `--author`,
  `--description`, `--module`, `--path`, `--jobs`) — `component` and `header`
  are runnable from the CLI.
- `ndigo doctor`: reports the workspace root by walking up to
  `pnpm-workspace.yaml` (not the `node_modules` dir `pnpm root` answers),
  performs real environment checks, and exits `1` when one fails.
- `ndigo`: one-shot commands install their signal relays before
  spawning (a signal in the spawn window is never dropped), and the
  shell-operator guard also rejects `$()`/backtick scripts.
- `@ndigo/jobs`/`@ndigo/redis/jobs`: the Redis driver's
  `heartbeat` and `retry` are single-Lua-script atomic units — a stale
  heartbeat can no longer re-lease a job a successor reclaimed, and a retry
  can no longer resurrect a completed (terminal) job; the claim script sweeps
  companion hashes of phantom records (no unbounded growth); the runner
  awaits its last in-flight heartbeat before the terminal transition;
  enqueue now fails loud on `undefined` payload members; the LibSQL job store
  gained a `(state, lease_expires_at)` reclaim index.
- `@ndigo/redis/locks`: `close()` now releases the driver's own
  leases (token-checked, in-process parity), and only a successful acquire
  advances the fencing-token counter (consecutive tokens on both drivers).

### Added

- `@ndigo/telemetry-node` + `@ndigo/management`: Prometheus metrics —
  `metricExporter: 'prometheus'` (metric signal only) registers a pull
  `PrometheusMetricReader` over the SDK `MeterProvider`; the management
  `/metrics` endpoint serves the same snapshot two ways — the Prometheus
  text exposition document by default (the scraper contract), and a JSON
  projection on `Accept: application/json`. `HTTPServerInstrumentation`
  records the semconv `http.server.request.duration` histogram (seconds,
  method + status attributes) for every request in every export mode. The
  `/metrics` `{ features }` aggregator document is replaced by the
  meter-derived view (breaking change, documented in guide 26 §2). New
  snapshot model + renderers in `@ndigo/telemetry`; the telemetry lab gains
  `NDIGO_TELEMETRY_METRIC_EXPORTER=prometheus`.

- `@ndigo/management`: actuator parity — `/loggers` (level index,
  per-logger reads, and live `POST` level changes backed by a per-name
  registry in `@ndigo/log`), `/env` (property sources with origins,
  redacted values by default, `showValues` opt-in that never serves
  decrypted plaintext, `?toMatch=` filtering), `/configprops` (declared
  `@configurationProperties` keys and types only — never values), and
  health groups + single-component reads under `/health/<name>`. The new
  endpoints are **opt-in** via `management.endpoints.exposure.include`
  (a real config-file read path — the HI-5 annotation flips for the
  `management.*` read keys), with the access-guard model extended to
  every management path. New guide 26.

- `ndigo generate package --jobs` — wire the `@ndigo/jobs` dependency into a
  new package at generation time.

- `@ndigo/jobs`: durable job queues and the transactional outbox — the
  `JobDriver` SPI (lease-based at-least-once claims, attempts incremented at
  claim, expired leases reclaimed by the next `claim`, terminal `fail` with
  outcome telemetry/logs), the `JobQueue` producer facade, the `JobRunner`
  engine (concurrency slots, abort-on-timeout, lease heartbeat, exponential
  backoff, one `jobs.job.<type>` span and `@ndigo/log` outcome per execution),
  `@jobHandler` discovery mirroring `@scheduled` (registry scans at refresh,
  phase 0), and the outbox (`OutboxStore`, `OutboxRelay`,
  `JobOutboxPublisher`). Backends: `InProcessJobDriver` (the non-durable
  default), `LibSQLJobStore` + `LibSQLOutboxStore` in `@ndigo/orm-drizzle` (the
  outbox store borrows the data-source client, so `append()` inside
  `@transactional` commits or rolls back with the business data), and
  `RedisJobDriver` in the new `@ndigo/redis/jobs` subpath (atomic claim via one
  Lua script). `NodeAutoConfiguration` provides `jobDriver`, `jobQueue`,
  `jobHandlerRegistry`, and `jobRunner`; the runner starts explicitly — an
  unstarted runner arms no timer (worker processes call `start()`; see
  [guide 22](docs/guides/jobs-and-outbox.md)).
- `@ndigo/inspect` — programmatic inspection manifest (`inspectApplication`):
  a versioned, deterministic JSON view of routes, dispatcher mappings
  (pattern, HTTP methods/socket, handler class + method, parameters) and
  declared config keys (type, origin, presence — values are never read) for
  tooling, CI and docs. Seams: `MappingRegistry.entries()` /
  `getMappingEntries()` in `@ndigo/dispatcher`, and
  `declaredConfigurationProperties()` in `@ndigo/boot`; `apps/ndigo-api` gains
  an `inspect` script.
- Config JSON Schema (`@ndigo/boot/schema/application.schema.json`) for
  `config/application.json` and profile variants, including the `{cipher:…}`
  at-rest secret marker, wired into `.vscode/settings.json`; the environment
  guide documents the `$schema` reference.
- `@ndigo/oxlint-plugin`: `no-unsafe-view-name-literal` (the view-name
  traversal guard) and `no-duplicate-mapping-path` (method-level duplicate
  registrations), both enabled as errors; the duplicate rule is off in specs,
  where duplicate-registration fixtures are deliberate.
- Component integration contract: islands can paint server content
  before any script runs — `IslandView({ shadowHtml })` emits
  `<template shadowrootmode="open">`, `hydrateIslands` adopts the
  browser-parsed shadow root and upgrades the element in place, and
  `AbstractWebComponent.ensureShadowRoot()` accepts a pre-existing root — plus
  `AsFormAssociated(Base)` in `@ndigo/view-webcomponent` for form-associated
  custom elements whose values submit as standard form data through the
  existing binding/Zod path. No UI library is bundled; the adoption
  checklist and the no-wrappers discipline are documented in the
  component-integration guide.
- Component library selection: Web Awesome is the adopted library for
  the single reference integration — a dependency of `apps/ndigo-island` only
  (framework packages stay library-free). The island's add-item form uses its
  form-associated controls end-to-end: native `FormData` →
  `application/x-www-form-urlencoded` → `POST /items` → `dataBinderValue` +
  Zod → SSE push. Theming is the library's token stylesheet plus `--wa-*`
  overrides; first paint stays the DSD fallback pattern. Persistence & Shared Stores documents
  the workflow, and the vetting checklist carries recorded results
  (Spectrum and Material Web ship no form-associated controls; FAST has no
  maintained component set).
- `@ndigo/log` — dependency-light logging core (Logger contract,
  `getLogger`/`LoggerFactory`, console + OpenTelemetry appenders, severity
  mappings) extracted so framework internals can log without the telemetry
  stack.
- `delay(ms)` — shared async delay helper in `@ndigo/util`, re-exported from
  `@ndigo/test` (replaces copy-pasted test helpers across packages) (HG-6).
- Environment accessors `getEnv(name, fallback?)` / `isDevMode()` in
  `@ndigo/util`, re-exported from `@ndigo/context` — centralized env reads for
  framework and app code (replaces scattered `process.env` lookups).
- `@ndigo/dispatcher`: `registerArgumentResolvers()` and
  `passthroughArgumentValue()` exports (consolidated platform resolver
  utilities).
- TOON support: `MediaTypes.TEXT_TOON` media token and opt-in
  `application.toon` config files — `StandardConfigFileLoader` probes JSON
  first, then TOON (`format: 'auto' | 'json' | 'toon'`); the
  `@toon-format/toon` decoder is an optional peer, loaded lazily only when a
  `.toon` file is actually found. A restricted `format` also applies to
  `NDIGO_CONFIG_IMPORT` paths (extension mismatch errors), and JSON-looking
  `.toon` documents error with a rename hint instead of decoding to
  garbage. JSON stays the default everywhere.
- Framework core: application contexts, DI/factory with scopes and entry
  processors, profiles and typed configuration binding
  (`@configurationProperties`), placeholder resolution, CLI args, live
  refresh and at-rest secret encryption.
- HTTP client: interceptor pipeline (retry, cache, error normalization,
  status, app-reset, trace headers, timeouts) and the composable body
  transform pipeline with subpath exports.
- Dispatcher/routing: radix metadata handler mapping, per-source argument
  resolvers (query/path/header/body/cookie/session), whole-source data
  binding (`dataBinderValue`), `@requestPart` multipart JSON, matrix
  parameter parity.
- Validation: Zod as the single runtime-schema primitive — `validatedBy`
  / `validatedBody` / `validatedQuery`, entity-derived schemas
  (`insertSchemaForEntity`), structured validation issues.
- Node platform: `HTTPServer` + `NodeDispatcher`, view targets, static
  files (ETag/conditional GET, range, precompressed variants, SPA
  fallback), multipart streaming uploads, security headers, rate limiting,
  trusted-proxy client IP.
- Auth & sessions: credentials auth with password encoders, OIDC
  authorization-code + PKCE, JWTs, role guards, HttpOnly cookie sessions,
  durable LibSQL sessions.
- Persistence: decorator entity ORM with Drizzle adapter, relation fetch,
  journaled migrations, durable queue message store; opt-in Redis shared
  cache and live cross-node WebSocket/STOMP fan-out.
- Caching: awaitable `Cache`/`CacheManager` (`@ndigo/cache`), `@cached`
  decorator, `memoize`, Redis backend.
- Scheduling: `@scheduled` decorator with single-flight engine;
  distributed scheduling explicitly deferred.
- Content/i18n: `MessageSource` contract, i18next adapter, Intl formatters,
  locale negotiation.
- WebSockets & STOMP: session registry with rooms/heartbeat, isomorphic
  client with reconnect, STOMP 1.2 broker/client.
- Server push: SSE-first island reactivity.
- Signals: `@ndigo/signals` reactive state on `@preact/signals-core`.
- Micro-frontends: host runtime, feature contexts with event-gateway
  isolation, route partitioning, shared-dependency contract.
- Resilience: `@ndigo/proxy` method interception with retry + circuit
  breaker (`@ndigo/resilience`).
- Observability: OpenTelemetry tracing/metrics/logging with Node and web
  instrumentations.
- API docs: OpenAPI 3.0.3 generation from dispatch metadata + Swagger UI,
  DTO/schema-target conversion.
- Tooling: `@ndigo/test` integration harness (bootNodeApp/MockHTTP), oxlint
  plugin architectural rules.
- Example applications `08`–`19`: `08-ndigo-httpbin` (HTTP semantics
  playground), `09-ndigo-todobackend` (Todo-Backend REST spec + CORS/HEAD/
  OPTIONS), `10-ndigo-conduit-api` (RealWorld API, JWT + spec-exact error
  envelope), `11-ndigo-conduit-web` (RealWorld frontend), `12-ndigo-petclinic`
  (server-rendered forms, i18n, JSON negotiation), `13-ndigo-chat` (rooms,
  presence, history; STOMP interop with `@stomp/stompjs`), `14-ndigo-kanban`
  (versioned cards, 409 conflicts, optimistic UI), `15-ndigo-resilience-lab`
  (`@retry`/`@circuitBreaker` breaker cycle), `16-ndigo-redis-fanout`
  (cross-node cache + socket fan-out), `17-ndigo-telemetry-lab` (browser→server
  trace continuation, sampling, OTLP), `18-ndigo-auth-playground` (cookie/JWT/
  role/session-durability matrix + embedded OIDC PKCE issuer), `19-ndigo-hn`
  (cached/offline HN reader) — each with tests and a boot-smoke probe.
- Root `pnpm apps:smoke` — boots every Node example app on a dedicated probe
  port, asserts its documented route (plus the hello-node WebSocket echo),
  requires a clean SIGTERM exit and a released port; wired into the CI quality
  lane.

- `@ndigo/locks`: distributed locks with **fencing tokens** — the
  `LockDriver` SPI (non-blocking `acquire` with lease TTLs, monotonic per-key
  tokens where only the current token can `renew`/`release`/`isHeld`), the
  process-wide `InProcessLockDriver` (single-node truth — every driver in the
  process coordinates, zero config), and the `LOCK_DRIVER` context token.
- `@ndigo/redis/locks`: `RedisLockDriver` — Lua `SET NX PX` acquire +
  compare-and-delete release, one namespace per environment, borrowed
  connection. Cross-process single-executor for multi-node deployments.
- `@ndigo/cli`: the `ndigo` binary — `serve` (with the
  `--cluster <n>` surface and `--port` derivation), `dev`, `generate`
  (fronting `@ndigo/generators`), `db:migrate`, `inspect` (the manifest
  entry), and `doctor` (environment diagnostics). Built on `@oclif/core`
  ^5 as an embedded library; scripts run shell-free so SIGTERM/SIGINT
  reach the actual application process.
- `@ndigo/cluster`: the process supervisor — `ClusterRunner` spawns N
  replicated worker slots (`NDIGO_CLUSTER_SLOT`/`SIZE`, `PORT = base + slot`
  derivation), relays `SIGINT`/`SIGTERM` into each child's own graceful
  shutdown (shared deadline, `SIGKILL` stragglers), respawns crashed slots
  with exponential backoff, trips fail-closed past `maxRestartsPerWindow`
  per slot, and aborts on a second signal; `runCluster()` runs one cluster
  to completion. The `node:child_process` spawner and `process` signal host
  are injectable seams for embeddings and tests.
- `@scheduled({ lock })`: one node executes each fire of a locked
  schedule — the runner acquires before the run and releases in the `finally`
  (contended fires skip with a logged warning; `lockWait`/`lockWaitStep`/
  `lockTtl` tune the waiting, polling, and lease duration). `lockDriver` entry
  wired through `NodeAutoConfiguration` (in-process default, Redis override).
- Spec-typecheck lane (TST-A): `pnpm typecheck` now runs
  `tsc -p tsconfig.spec.json` after the per-project build checks, typechecking
  every package/app `src` **and** `test` file (strict, vitest globals, live
  `src/` resolution mirroring `vitest.aliases.ts`). Specs that never
  typechecked before are now green and gated red on an intentional error.
- `pnpm test:tooling`: durable `node --test` lane (SEC-B/WC-I) pinning the
  decorator-lowering plugin's extension scope (`.cts` included), vendored-vs-
  workspace resolution, and the `@`-pre-check — the /tmp probes now live in
  CI.
- `@ndigo/telemetry-web` (TEL-08): `countSocketClientBytes()` wires exact
  outbound-wire-byte telemetry through the socket client's `onSend` seam;
  `@ndigo/socket` exposes `SocketClient.onSendWired` so the instrumentation's
  `send` wrap skips its own payload estimation for seamed clients — bytes
  count exactly once, per write (buffered flushes and retried writes
  included).

### Changed

- `@ndigo/inspect` config introspection (REU-9): `declaredConfigurationProperties`
  and `relaxedKeyCandidates` moved to `@ndigo/context` (re-exported from
  `@ndigo/boot` unchanged) — the tooling package no longer pulls the boot layer
  into its runtime closure.

- OXC tooling updated to the 2026-10-05 releases: `oxlint` and
  `@oxlint/plugins` `^1.87.0`, `oxfmt` `^0.72.0` (`oxlint-tsgolint` was
  already current). oxfmt 0.72's native Markdown formatter (upstream breaking
  change) reformatted 31 docs — wrapped-prose indentation only. The tools
  left unadopted were re-assessed at oxc 0.153: standard-decorator
  lowering is still absent (and `legacy` mode mis-invokes TC39 decorators), so
  `tsc -b` and the esbuild decorator pre-transform stand; oxc-parser is mature
  but unnecessary, oxc-minify/oxc-resolver have no consumer.
- Example-app directories are numbered in reading order
  (`apps/01-ndigo-hello` … `apps/07-ndigo-views`, new apps `08`–`19`); package
  names stay unnumbered (`@ndigo/hello` …) except the two unscoped demos, now
  `@ndigo/island` and `@ndigo/views`. `ndigo-todo`'s Vite dev port moves
  3000 → 3003 and `ndigo-hello-node`'s default 3000 → 3010; the port registry
  lives in `apps/README.md`. Lockfile importers, CI artifact paths, lint
  ignores and all doc links were swept with the rename.
- Example-app practice sweep (guides): every app imports `getLogger`
  from the `@ndigo/log` leaf instead of `@ndigo/telemetry`, and the twelve apps
  that only log dropped their `@ndigo/telemetry` dependency; `03-ndigo-todo`
  boots `MetadataConfigApplicationContext` instead of the Node-oriented
  `ApplicationBuilder` (−98 kB in the client bundle; guide 01's minimal-app
  snippet now matches `02-ndigo-hello-node` again); `01-ndigo-hello`'s smoke spec
  uses the `@ndigo/test` browser harness.

- The `internal/requires-doc-header` oxlint rule now rejects stray `* * @…`
  header lines; a repo-wide sweep repaired 115 files (the artifact rendered as
  a literal `*` in generated module docs).
- Framework diagnostics (`@ndigo/factory`, `@ndigo/platform-node`, `@ndigo/test`)
  now import the logger from `@ndigo/log`; `@ndigo/telemetry` re-exports the
  logging surface, and the `@ndigo/telemetry/logger` subpath is gone — import
  `getLogger` from `@ndigo/log` (or the `@ndigo/telemetry` root).
- OpenTelemetry `ContextInstrumentation`/`DispatcherInstrumentation` are
  single implementations in `@ndigo/telemetry` (the node/web packages
  re-export them; the core dispatcher instrumentation gains the
  `_resolveViewName` span). The forked copies and the unused node
  `CountedInstrumentation` duplicate are removed.
- Decorators migrated from legacy experimental to TC39 Stage 3 standard.
- Conditional auto-configuration decorators renamed `@conditionalOn*` →
  `@when*`: `@whenBrowser`, `@whenNode`, `@whenProperty`,
  `@whenProfile`, `@whenMissingEntry`; options interface now
  `WhenPropertyOptions`. The runtime `Symbol.metadata` keys follow the
  rename (`boot:whenPlatform`, `boot:whenProperty`, `boot:whenProfile`,
  `boot:whenMissingEntry`) — code reading the old `boot:conditionalOn*`
  keys must be updated.
- Cache API became fully awaitable, including `size()`.
- `@ndigo/reactive` modernized into `@ndigo/signals`.
- Toolchain migrated from ESLint/Prettier to oxlint/oxfmt; `tsc -b` build
  retained.
- Single-`Application` boot model; JSON-config loading and conditional
  browser/node boots.

### Removed

- `@ndigo/telemetry`'s `./logger` subpath — use `@ndigo/log`.
- Legacy validation: `@ndigo/validate` constraint system and
  `@ndigo/model`/objectmodel, replaced by Zod.
- `@ndigo/domain` MVVM layer, archived.
- `@ndigo/parser` (dissolved into `@ndigo/core`) and the Ramda/Arcsecond
  dependencies.
- `SiteBuilder` stub and the legacy Site/Page model remnants.

### Fixed

- `@ndigo/generators:package` emits the current package tsconfigs (strict +
  `@ndigo/*` build paths; the stale `baseUrl` made every generated package fail
  `tsc -b` under TypeScript 7) and registers the new alias in the shared
  `vitest.aliases.ts` table instead of the obsolete `vitest.config.ts`
  insertion (a generated package previously missed manifest-gate rule 11).
- `@ndigo/auth-core` no longer exports the Node-only `ScryptPasswordEncoder`
  from its package root: the module imports `node:crypto` at evaluation time,
  and `@ndigo/auth-client` re-exported the whole root — so any browser app
  importing the auth client dragged a Node built-in into its module graph and
  crashed under `vite dev` (the production build masked it by compiling
  `process.env` reads away). The encoder now lives at
  `@ndigo/auth-core/scrypt`; the root stays isomorphic. Consumers updated
  (`apps/04`, `apps/10`, `apps/18`, the auth-server and orm-drizzle specs,
  guides 11 and 16, the package README) — verified by loading `ndigo-todo`'s
  dev server in a real browser (zero console errors, app renders).

- `ndigo-hello-node`'s `/echo` WebSocket handler now declares its session
  argument (`@parameters({ session: socketSessionValue('session') })`) — the
  previous form ran the handler with `undefined` and every connection closed
  with 1011 before echoing; locked with
  `apps/02-ndigo-hello-node/test/hello-socket.spec.ts`.
- App default ports are seeded into `process.env.PORT` before boot in
  `02-ndigo-hello-node`, `08-ndigo-httpbin` and `13-ndigo-chat`: the managed
  `HTTPServer` reads `process.env.PORT` (falling back to 3000), so the
  documented defaults were logged but not bound.

- App client bundles are valid JavaScript again: Vite 8's oxc transform passes
  TC39 decorators through unchanged (oxc 0.151 offers no lowering option), so
  decorator-using bundles — `@service`/`@getCall` in `ndigo-island`,
  `@signal`/`@effect` in `ndigo-todo` — shipped as syntax errors while Vitest
  suites stayed green (Vitest transforms through esbuild). A shared
  `scripts/vite-plugin-lower-decorators.mjs` esbuild pre-transform lowers them
  for app builds; the built bundles are syntax-checked in CI-adjacent tests.
- `ndigo-todo` renders its starter items on every todo route (`/`, `/active`,
  `/completed`, `/index`): the root/route models previously omitted `items`,
  so a fresh load or deep link showed an empty list. The Playwright e2e lane
  passes end-to-end again (build order, bundle syntax, and seeding were all
  broken).
- JWT verification now requires the `exp` and `sub` claims (exp-less tokens
  are rejected instead of authenticating indefinitely; a missing/empty `sub`
  no longer maps to the shared `'unknown'` id), with an optional
  `clockToleranceSeconds`; HMAC configs now reject secrets shorter than
  32 bytes at construction (SE-1, SE-2).
- Refresh-scoped entries with `destroy()`/`close()` now tear down when the
  refresh scope clears on environment refresh (`config:refresh`): the
  container registers the destruction callback at creation time, exactly once
  per instance.
- Conditional sources are now gated consistently: an inactive
  `@whenBrowser`/`@whenNode`/`@whenProperty`/… `@configurationProperties`
  class no longer binds, no longer rebinds on refresh, and no longer
  contributes `@environment` schemas (CF-1).
- Boot bind errors no longer interpolate the property value, so a decrypted
  secret can no longer leak into the failure message (CF-2).
- `@ndigo/test` `MockHTTP` finalizes interceptor denials exactly like the live
  Node adapter (`401`/`403` problem documents, `302` redirects), so guards are
  testable without writing the response themselves (IN-1).
- `@ndigo/util` `toRegExp` treats plain patterns that merely contain flag
  letters (`my-pattern`, `greedy`) as literals instead of throwing a
  `SyntaxError` (IN-2).
- `CacheInterceptor` no longer stores or serves responses whose credentials
  were attached by a request-time interceptor — the cache gates on the
  request that was actually sent (HT-1).
- `HashRouter` public navigation now mirrors the route into `location.hash`
  (suppressing the self-caused `hashchange` echo) and restores it on rejected
  navigations (PL-1).
- Multipart `fileThreshold: 0` now really forces every part to disk, and
  negative/non-finite `MultipartLimits` throw a descriptive `RangeError`
  instead of silently falling back to defaults (PL-2).
- `FetchCredentialsInterceptor` clones the outgoing request, preserving
  signal/mode/redirect/cache/integrity and no longer throwing on bodied
  requests in Node (PL-3).
- `Cookies.getJSON`/`Cookies.get` return `undefined` for a missing key
  instead of throwing (PL-4).
- Drizzle DDL derives SQLite storage types from the declared column metadata
  (varchar/boolean/json → TEXT, real/float → REAL, blob → BLOB) and string
  primary keys round-trip (`NUMERIC` affinity for caller-assigned keys; only
  generated INTEGER keys auto-increment) — matching `drizzle-zod`'s mapping
  (DA-1).
- `@counted` counters resolve lazily on first call, so instrumentations
  constructed before the global meter provider no longer bind to the
  NoopMeter and drop datapoints (OP-1).
- The scheduler's `maxRunTime` cap timer is cleared when a run settles, so a
  completed run no longer pins the event loop for the rest of the cap (OP-2).
- `WebSocketClient.send` copies binary payloads (Buffer/subarray views) to the
  exact byte window instead of shipping the whole ArrayBuffer pool slab
  (PR-1).
- OpenAPI documents convert Zod schemas with the `openapi-3.0` target
  (`nullable`/`enum`/`items` instead of draft-2020-12 `type` arrays,
  `const`, `prefixItems`) (PR-2).
- `/health` and `/metrics` responses now carry the default security-header
  set (`SecurityHeadersInterceptor` prepended to the management mapping,
  matching the API-docs mapping) (SE-4).
- Boot: nested `@defaultValue` converts like top-level defaults (numbers and
  booleans bind typed), and a failure after context creation closes the
  context instead of leaking listeners/entries (CF-4, CF-6).
- `@ndigo/factory`: `init()` failures now propagate as `FrameworkError`
  instead of warning and serving the half-initialized instance (CF-5).
- HTTP client: `TimeoutInterceptor` releases its timer when a request settles
  and composes a caller-supplied `AbortSignal` with its own (caller cancels
  propagate as cancels; only real timeouts yield 408) (HT-2, HT-5);
  `TransformInterceptor` leaves bodyless/empty bodies untouched (HEAD/204,
  empty POSTs) and routes `preRequest` failures through the documented
  error/completion hooks (HT-3).
- Dispatcher: base-class-declared `@routeMapping`/`@errorMapping` members are
  discovered on subclasses (no more 404s), and an unmapped handler error is
  rethrown instead of being replaced by `TypeError('view name is undefined')`
  (HT-4, HT-6).
- `BrowserRouter` runs the full preHandle → postHandle → afterCompletion
  chain with mapped-interceptor param binding; the offline retry replays the
  original request (method/headers/body) instead of a bare GET (PL-5, PL-7);
  the node adapter's socket-probe memo no longer retains an entry per
  distinct parameterized path (PL-8).
- Web components: delegated events keep working after
  disconnect → reconnect (PL-6).
- ORM: Drizzle reads decode declared `boolean`/`json` columns (load → modify
  → save round-trips), and in-memory transactions snapshot/restore
  deep-cloned stores so rollback reverts in-place mutations (DA-2, DA-3).
- Telemetry: router spans cover the async navigation and flag failures;
  inbound HTTP spans carry `http.response.status_code` and ERROR on 5xx; a
  configured `logExporter` switches `LoggerFactory` to the OpenTelemetry
  appender; `fatal`/`critical` map to FATAL severities; instrumentations get
  a base-class enable latch (no double-wrap on re-enable); `sdk.shutdown()`
  is documented and wired into the ndigo-api graceful shutdown
  (OP-3, OP-5, OP-6, OP-8, OP-9, OP-10). `/metrics` returns duration
  summaries again (OP-4).
- Resilience: invalid circuit-breaker specs fail loud at weave/invoke time
  instead of silently inverting the policy (OP-7).
- Signals: subclass reactivation limitation documented; the activation error
  names both possible causes (IN-3).
- Demos: ndigo-todo's signals counter renders; ndigo-host nav uses real hash
  links; ndigo-views `/report` loads from a production bundle; ndigo-island's
  documented `dev` flow works (AP-1..AP-4).
- Tooling: `@ndigo/generators` gains `build:lib`; nx legacy project blocks
  removed and `build:todomvc` rewired; scaffold manifests pass the docs
  gate; generated headers use `@module ndigo-<name>`; the dead JSDoc
  migration script is gone (TO-2..TO-7, HG-5).
- STOMP/SSE/service: `maxUnacked: 0` accepts the spec-mandated id-only ACK as
  a receipted no-op; duplicate caller receipt ids reject instead of stranding
  a send; in-memory queue capacity no longer shrinks to the byte budget;
  SSE parsers stop emitting phantom `message` events for `retry:`/id-only
  blocks; the service proxy delegates `Object.prototype` members; stream
  spans flag request-level failures (PR-3..PR-8, PR-10).
- OpenAPI: recursive schemas hoist into `components.schemas` with resolvable
  pointers, and path template variables without a declared extractor get
  synthesized parameters (PR-9, PR-11).
- Auth client: OIDC pending state is a pluggable store — a callback can be
  completed by another adapter instance (or process) sharing it (SE-5).
- Reuse: `getErrorMessage` is promoted to `@ndigo/util` and used at all inline
  sites (HG-3).
- Platform/dispatcher: streamed renders honor response backpressure;
  formatting services fail loud without a locale; `HTTPResponseViewTarget`
  delegates entity serialization (problem+json parity); `OfflineInterceptor`
  gains `dispose()`; content negotiation threads the request per call instead
  of a process global; empty-value and repeated-key route conditions behave
  as documented; mapping-name lookups are live; duplicate feature prefixes
  and sparse parameter maps fail loud (PL-9..PL-12, HT-7..HT-11, A-4).
- Test harness: MockHTTP mirrors query fidelity (repeated params,
  null-prototype data), socket-only 404s, OPTIONS dispatch, and 405 + Allow
  (IN-4, IN-5).
- Context/factory: `@property` binds without `@propertySource` and follows
  environment changes; exported contracts documented; dead code removed;
  `getInstance` returns registered non-constructor values as-is (CF-9..CF-12).
- Data: set-based `count`/`existsById`/`deleteById`; Redis fanout reports the
  most recent error (decode errors never masked); one shared
  `resolveCacheName`; `@cached` tolerates a detached receiver (DA-7..DA-9,
  DA-11).
- Tooling/hygiene: root `lint` builds the oxlint plugin first; benchmarks
  resolve hashed bundles and reap their preview server; dead root devDeps and
  `vite.config.lib.ts` removed; a root `typecheck` script covers every
  package and app (CI widened); the docs-link gate now checks package/app
  READMEs; `.DS_Store` untracked; audit moderates cleared (TO-8..TO-13,
  HG-12, SE-9). Every package README now meets the enforced section standard
  (docs gate widened with it).
- Docs: plans/migrations indexes completed; CSP docs aligned with SEC-4;
  root README inventories refreshed; new Internationalization & Content (static files) and Forms End-to-End
  (signals & islands); removed-tooling references swept (DO-3..DO-9).
- Demos: app READMEs corrected; unused app deps pruned; dead auth helpers
  removed; ndigo-api route list + matrix tests (AP-5..AP-9).

### Security

- Transitive `minimatch` is pinned to `>=11.0.7` (GHSA-cf2h-pxjq-68xw),
  closing the quadratic `mergeRows` compile-time regression.
- Transitive `cross-spawn` is pinned to `8.0.0` (GHSA-ghv9-86vm-4v8m),
  closing a Windows command-injection path in the MCP SDK chain used by
  `@ndigo/cli` and `@ndigo/mcp`. The pin adds the default export the SDK's
  ESM and CJS builds expect, via a patch in `patches/`.
- `@ndigo/ui` A2UI surfaces sanitize rendered attributes/props. `nd-a2ui-surface`
  writes to the DOM only through an allow-list of keys; dangerous attributes,
  event handlers, and any prop that escapes the registry surface are dropped.
  Focus is restored to the focused element when the surface re-renders, and the
  surface container carries `role="region"` + `aria-live="polite"` by default.
- `@ndigo/mcp` MCP Apps hardening: the default body is escaped
  (`display: trustedMarkup: true` renders author-owned markup), the renderer
  validates the barrier URI, `scriptType` matches a narrow set, and CSP
  domains are validated before the document is written.
- `@ndigo/boot` fromConfig hardens against SSRF and unsafe dynamic imports:
  relative helpers avoid `import()` on remote specifiers, absolute URLs must be
  `https`, and `sourceCatalog` is a required allowlist of configuration
  factories.
- `@ndigo/cli` remote UI documentation: local path sources have a local registry
  root; remote content must include registries and `_remote` is only for fetched
  chunks with a 10-s timeout and a cap on response size.
- `@ndigo/cli`: `ndigo ai` mirrors the A2UI component map generation for both the
  registry and the lab, so the lab's copy-in `nd-a2ui-surface` cannot drift from
  the registry.
- `@ndigo/ai` agent correctness: intermediate text accumulates in a single-run
  result, unknown finish reasons map to a known value, and the lab agent refresh
  config when the application context refreshes.
- `@ndigo/dispatcher` prevents tool names with odd casing from entering the MCP
  tool namespace; generated names must follow the same snake-case rule as
  declared names.
- JWT `validate` accepts only access tokens: framework refresh tokens
  (`token_use: 'refresh'`, 7-day TTL) can no longer authenticate an API
  request; a present claim that is not `'access'` fails closed (SE-7).
- ndigo-todo's `todo-item.checked` getter now reflects the value assigned to
  the property (it previously read a host attribute nothing ever set) (AP-11).
- Dependency override `source-map-js >= 1.2.2` (GHSA-68fv-2mgg-jv7q):
  `pnpm audit --prod` reports zero known vulnerabilities again.
- The CSRF double-submit cookie is hardened to the `__Host-` prefix with a
  spoofed-cookie rejection spec (SE-8).
- Remote config sources gain a fetch timeout (10 s) and a response-size cap
  (1 MiB) with the existing keep-last-good policy (SE-10).
- Cookie attribute writing truncates values at the first `;` and rejects
  `;`/CR/LF in attribute names (SE-11).
- Security headers default-on in `NodeAutoConfiguration` (CSP, HSTS,
  X-Frame-Options, nosniff, …).
- Rate limiting with fixed-window limiter and real client IP behind
  trusted proxies.
- At-rest secret encryption via `{cipher:...}` markers, AES-256-GCM.
