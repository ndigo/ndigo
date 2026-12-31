# Security Policy

The Ndigo framework prioritizes fail-closed authentication, bounded transport
handling, safe package boundaries, and explicit trust boundaries for
agent-facing surfaces. This policy defines how vulnerabilities are reported,
triaged, and fixed.

## Supported versions

| Version              | Supported                              |
| -------------------- | -------------------------------------- |
| `main` (development) | ✅ active remediation                  |
| Released tags        | ✅ security fixes for the latest minor |

> **Pre-1.0:** the packages are not published yet; `main` is the supported
> line. Once releases begin, the latest minor receives security fixes.

## Reporting a vulnerability

**Do not open a public GitHub issue for a security vulnerability.**

- Preferred: open a private security advisory on GitHub (Security →
  Advisories → “Report a vulnerability”).
- Or email the maintainer: `jeff_rose@outlook.com`
- Include:
    - the affected package(s) and version(s)
    - a minimal reproduction (code or request trace)
    - impact assessment (remote? auth bypass? data exposure? DoS?)

You will receive an acknowledgment within 72 hours and a fix timeline within
7 days. We ask that you coordinate disclosure until a patched version ships.

## Security model (what we guarantee)

The guarantees below describe the framework packages. The demo applications
under `apps/` are reference implementations, not production-hardened templates.

### Authentication and authorization

- **OIDC is fail-closed.** `@ndigo/auth-client` has no claim-only mode:
  construction without `jwksUrl`, `discovery`, or an explicit `tokenValidator`
  throws. ID tokens are signature-, issuer-, audience-, expiration-, and
  (during the code flow) nonce-verified; PKCE S256 and `state` are mandatory.
- **Authorization is explicit.** `AuthRouteGuard` validates against exactly one
  explicit authentication adapter; denials finalize as 401/403 and never leave
  requests open. Interceptor denials use the `InterceptorDenial` contract
  (`@ndigo/dispatcher`).
- **Session cookies** use the `__Host-` prefix (`Secure`, `Path=/`, no
  `Domain`), plus `HttpOnly` and `SameSite=Lax`. A `__Host-` cookie configured
  with `secure: false` fails at construction.

### Web hardening

- **Transport bounds.** Node request bodies/headers/timeouts are bounded
  (`@ndigo/platform-node` limits) with deterministic 400/408/413/431/500
  responses; malformed JSON is rejected, never reshaped; `listen()` rejects on
  bind errors.
- **Security headers** are default-on in the Node handler mapping (helmet +
  CSP). **CORS** is fail-closed by default: no origin is permitted until the
  application sets `cors.allowedOrigins`, and wildcard + credentials is
  rejected at construction. `@ndigo/platform-web`'s
  `FetchCredentialsHTTPInterceptor` is a browser helper, not a security boundary.
- **Rate limiting** is default-on for routes that declare `@rateLimit`; feature
  gates run before rate limiting.
- **CSRF** is opt-in via `CSRFRouteHandlerInterceptor`. When enabled, unsafe methods require
  `X-CSRF-Token` (or `csrf_token`) matching the `__Host-ndigo-csrf` cookie in
  constant time; safe requests mint the cookie.
- **Trusted proxies** are opt-in; deployments behind a proxy must configure the
  trusted hops explicitly.
- **Static files** use the shared `StaticResourceResolver` (canonical base +
  prefix-with-separator containment, symlink resolution, MIME allowlist,
  `nosniff`) — no path escape.

### Secrets and management

- **At-rest secrets.** `{cipher:…}` values decrypt at lookup time when the
  application registers a cipher (AES-GCM, `NDIGO_SECRET_KEY`). Decrypted
  plaintext never appears in management output.
- **`/env` is redacted** (`<redacted>`) unless
  `management.endpoints.env.showValues: true`, and even then only the raw
  stored text is emitted — never decrypted plaintext. `/configprops` reports
  declared keys, never values. `/info` serves contributor metadata only (runtime,
  framework, and an optional `build-info.json` projected to known keys) — it
  never dumps environment or configuration values.
- **Management endpoints carry no built-in authentication.** Exposure defaults
  to `/health` and `/metrics`; `/env`, `/loggers`, and `/configprops` are
  opt-in and must sit behind the application's own guard before they are
  enabled on a reachable interface (endpoint routes carry metadata, so a
  metadata-driven guard can protect them). `/loggers` mutates log levels.
- Never place provider keys or other secrets in client-bound files or prompts.

### Agent-facing surfaces

Tool surfaces are attack surfaces. Remote MCP surfaces run through the normal
route interceptor chain; stdio is a local trust boundary. The framework never
treats a model or a tool result as trusted.

- **MCP tools.** `@toolMapping` opts a handler in; arguments bind through the
  same resolvers and validators as the HTTP route. A read-only registry omits
  mutating tools from `tools/list` **and** rejects them on call. `@whenFeature`
  removes gated tools entirely (fail closed without an evaluator). Bearer
  validation, `@authorized` role checks, and `@authorizedScopes` scope checks
  run in the route interceptor chain before the transport;
  `protectedResourceMetadata` publishes
  [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html) metadata. Each call emits one
  `execute_tool` span.
- **MCP Apps.** `createUiResource` escapes `body` by default;
  `trustedMarkup: true` is reserved for markup the application authored.
  CSS/script breakout sequences are rejected, CSP domains must be
  `http(s)`/`ws(s)` URLs without spaces, `;`, or control characters, and
  wildcard origins are not supported. The host renders the document in a
  sandboxed iframe and enforces the declared CSP.
- **A2UI.** The surface renders only components the application installed
  (`ndigo.ui.json` + `ui.lock.json`); unknown components are rejected with
  `data-error` and `nd-a2ui-error`. Props are allowlisted: `on*` keys,
  `__proto__`/`constructor`/`prototype`, `style`, and `srcdoc` are refused, and
  URL-valued attributes accept only `http(s)` URLs. The installed catalog is
  the security model.
- **WebMCP.** Tool arguments are validated against the same Zod schema the HTTP
  route binds before the handler runs; invalid arguments reject with a
  `TypeError`. `exposedTo` limits cross-origin callers, and registration is a
  no-op without `document.modelContext`. The browser's WebMCP implementation
  remains the boundary.
- **Model calls.** Provider keys travel through configuration (`{cipher:…}`),
  never client-bound files. Tool results and model output are untrusted data,
  not instructions: applications must not place secrets in prompts and must
  treat model-proposed tool calls as untrusted until the registry policy allows
  them. Per-model rate limits throw `AIRateLimitError`; the rollout flag is
  fail-closed (`AIModelDisabledError`). Only `@ndigo/ai-sdk` imports the Vercel
  AI SDK.

### Local tooling

- **`ndigo mcp`** runs with the invoking developer's privileges. Its static
  profile exposes the application manifest, routes, configuration keys
  (presence only — never values), doctor output, and logs. `run_target` and
  `record_rule` are mutating and are omitted with `--readOnly`; use that flag
  when the client is not fully trusted.
- **`ndigo ai init`** writes `AGENTS.md`, `.agents/skills/`, and (with `--mcp`)
  merges `.mcp.json`. Generated content is version-matched, not a security
  boundary.
- **Remote registry and config URLs are untrusted input.** The CLI contains
  paths, validates schemes/hosts, and bounds fetch sizes and timeouts.

## Dependency advisories

- Every PR runs `pnpm audit --prod`; the production dependency set must have
  zero known advisories.
- A fix is due:
    - **High/critical**: within 14 days of the advisory's publication.
    - **Moderate/low**: with the next dependency-update cycle (≤ 60 days).
- Unavoidable exceptions (e.g. an advisory with no patched release) must be
  documented here with a reachability analysis and an expiry date. The current
  exceptions, also listed in `auditConfig.ignoreGhsas` in
  `pnpm-workspace.yaml`:
    - **GHSA-mrhx-c7xc-m3w5** (zod, memory-exhaustion DoS while validating
      oversized constrained collections; high). **Pending re-review.** The
      affected zod 3 copy came only from `@a2ui/web_core` in the former
      `@ndigo/ui` / `ui-lab` surface, which moved to the ndigo-ui project. The
      current tree resolves no zod 3 and has no `@a2ui/web_core` runtime
      dependency: `@ndigo/view`'s `a2uiViewResolver` emits the
      `application/a2ui+json` envelope directly with no UI runtime, and
      `apps/20-ndigo-agent-lab` serves that dependency-free view. Re-review
      should remove this exception and its `ignoreGhsas` entry unless a
      consumer app reintroduces `@a2ui/web_core`. Re-review by **2027-06-30**.
    - **GHSA-g3hv-75wg-m249** (minimatch, globparts amplification DoS; low).
      Dev-only: TypeDoc 0.28 requires the 10.x `matchOne` API, and the pinned
      copy sits in the documentation toolchain, outside the production audit.
      Re-review when TypeDoc moves to the patched line.

## CI security controls

CI runs on every PR (see `.github/workflows/ci.yml`):

- zero-warning lint (Oxlint), zero-diff formatting on maintained files
- production dependency audit (no un-reviewed advisories; the documented
  exceptions above are the only ignored entries)
- strict type-check per package
- manifest conformance
- unit/integration suites + browser E2E (Chromium, todo app)

Workflow permissions are minimal (`contents: read`); third-party actions are
pinned to commit SHAs.

## Coordinated disclosure

We prefer Coordinated Disclosure (CVD): reporters get advance notice of the
fix, and details are published a reasonable window after the patch ships.
Credit is given in the advisory unless anonymity is requested.

## Appendix: MCP and CLI tool threat model

The agent-facing surfaces above state the invariants; this appendix models the
`ndigo mcp` tool server and the `@ndigo/mcp` registry surface by transport,
resource, and default. It is maintained with the code: a tool that changes its
bounds changes this table in the same PR.

### Trust boundaries

- **stdio (`ndigo mcp`, the framework stdio servers)** — local, same-user: the
  server runs with the developer's privileges, so the boundary is the model,
  not the network. `--readOnly` omits every mutating tool for semi-trusted
  clients; the default profile assumes a trusted local client.
- **HTTP (`MCPHTTPEndpoint`)** — untrusted remote: the endpoint is an ordinary
  dispatcher route, so bearer validation, role/scope checks, rate limiting,
  CSRF, and feature gates run at the transport before any tool executes.
- **`--live` delegation** hands stdio to the application's own `scripts.mcp`;
  the application owns that server's policy entirely.

### File writes

| Surface                      | Guarantee                                                                                                                                                                                                                                          | Caveat                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `record_rule`                | slug reduced to `[a-z0-9-]` (no traversal); overwrite refused without `replace: true`; writes confined to `<dir>/.ndigo/rules/`                                                                                                                    | writes follow symlinks (Node default); the app directory is developer-owned |
| `apply_capability`, `ui add` | catalog paths re-validated by `isSafeRelativePath` (no absolute, `..`, or backslash segments) at plan time; differing files refuse without `--force`/`force: true`; the apply is transactional and rolls back every written file and manifest edit | installs only catalog-declared package specs                                |
| remote registries            | untrusted input: scheme/host validation and fetch bounds (see Local tooling)                                                                                                                                                                       | content of a remote item is trusted once the operator opts in               |

### File reads

- `get_logs` — the path override is realpath-contained inside the application
  directory on both sides: traversal and a symlink planted under `logs/`
  pointing outside both refuse; the tail reads at most 64 KiB. The
  operator-facing `ndigo logs --file` stays uncontained by design (the
  operator holds full privileges).
- `get_manifest` / `get_routes` / `get_config_keys` — derived from the
  application's `scripts.inspect` output; configuration values never leave the
  application (keys report presence, not values).
- `get_best_practices` — reads only `STYLE_GUIDE.md`/`ARCHITECTURE.md` from
  the workspace (env override `NDIGO_DOCS_DIR`).
- `get_capability` / `list_capabilities` — the shipped, version-matched
  catalog; no application data.

### Spawned commands

- **No shell.** Every spawn is an argv array (`spawn(argv[0], argv.slice(1))`);
  an app script that contains shell operators fails loud, so a crafted
  `package.json` cannot interpolate through a shell.
- **Environment.** Spawned app scripts inherit the invoking environment
  (deliberate — configuration must flow through); an MCP-triggered run
  therefore sees the server's secrets. Run servers under a reduced
  environment when that matters.
- **Capture bounds.** Piped tool output clips at 1 MiB (backpressure drops the
  excess); diagnostics probes bound at 1.5 s; the MCP stdio probe bounds by
  `PROBE_TIMEOUT_MS`.
- **Deadline.** Captured runs and package installs default to a 10-minute
  deadline that escalates SIGTERM → SIGKILL after a 5 s grace; a
  deadline-exceeded captured run reports exit 124. `--live` delegation and
  `serve`/`dev` are long-lived by design and carry no deadline.

### Tool authorization defaults

- The CLI's static server has **no per-call policy**; `--readOnly` is the only
  gate, applied at registration (mutating tools are omitted, not refused).
- The framework registry is fail-closed by construction: read-only omits
  mutating tools from `tools/list` and rejects them on call; `@whenFeature`
  tools stay hidden without an evaluator; a `confirm` policy without an
  `authorize` refuses the call (`Needs a person: …`).
- **Route guards do not run for tool calls.** The registry invokes the handler
  method directly, so `@authenticated`/`@authorized`/`@authorizedScopes` on a
  tool handler would not apply; projecting a guarded handler into a registry
  without an `authorize` policy fails at construction. Gate the surface with
  an `authorize` policy, or keep the guarded handler HTTP-only.
- Tool results are untrusted data: declared `secret: [...]` fields redact with
  the shared `<redacted>` sentinel, and per-call spans (`execute_tool`) record
  denials as attributes, not faults.

### Per-tool contract (`ndigo mcp` static profile)

| Tool                                                  | Mutates | Guarantee                                                                             | Caveat                                             |
| ----------------------------------------------------- | ------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `get_manifest`, `get_routes`, `get_config_keys`       | no      | runs `scripts.inspect` argv-array, no shell; config presence only                     | the inspect script runs with inherited env         |
| `get_commands`, `list_capabilities`, `get_capability` | no      | static CLI index and shipped catalog                                                  | —                                                  |
| `get_best_practices`                                  | no      | reads only the workspace style/architecture docs                                      | —                                                  |
| `run_doctor`                                          | no      | bounded diagnostic probes (1.5 s)                                                     | —                                                  |
| `get_logs`                                            | no      | contained override, 64 KiB tail                                                       | reads any file inside the app directory            |
| `plan_capability`                                     | no      | plans without writing                                                                 | —                                                  |
| `apply_capability`                                    | yes     | contained catalog paths, conflict abort, transactional rollback, install deadline     | writes catalog content into the app                |
| `run_verify`                                          | yes     | spawns bounded app probes                                                             | `full` runs the app's typecheck/test/lint lanes    |
| `run_target`                                          | yes     | only the app's own `build`/`test`/`lint` scripts; argv-array; 1 MiB capture; deadline | runs developer-authored scripts with inherited env |
| `record_rule`                                         | yes     | slug whitelist, `replace` overwrite guard                                             | symlink-following write inside `.ndigo/rules/`     |

## See also

- [Security Hardening](docs/guides/security-hardening.md)
- [Live Configuration & Secrets](docs/guides/live-configuration-and-secrets.md)
- [Management Endpoints](docs/guides/management-endpoints.md)
- [AI Agents & Streaming](docs/guides/ai-agents.md)
- [Agent-Facing Surfaces](docs/guides/agent-facing-surfaces.md)
- Management redaction and agent integration hardening
