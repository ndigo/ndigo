# AD-126: actuator extension — `/info` and wildcard health groups, `/sessions` and `/shutdown` declined

**Date:** 2026-12-08
**Status:** Accepted
**See also:** AD-76 (actuator parity — the base surface), AD-36 (management hardening — the redaction precedent), AD-74 (graceful shutdown via signals)
**Refs:** #75

---

## Context

AD-76 closed actuator parity for `/loggers`, `/env`, `/configprops`, health
groups, and the exposure model. Four surfaces remained absent, and they are
not equivalent:

- **`/info`** — build/version/git metadata. The facts already exist (the CLI
  `doctor` collects the same set), the payload is static metadata, and issue
  reports need it.
- **Wildcard health groups** — `include` was exact-match only, so
  `include: ['*']` and prefix patterns silently expanded to nothing. The
  exposure model supports `'*'`, so the asymmetry reads as an oversight.
- **`/sessions`** — session listing/eviction. A live-credential surface: any
  listing exposes session identifiers and any eviction is a denial of service
  against a real user.
- **`/shutdown`** — remote shutdown. A remote kill switch; graceful shutdown
  already exists through signals.

## Decision

### D-1 — `/info` ships, opt-in, metadata-only

`/info` joins the exposure model as the `info` endpoint id. Like `/loggers`,
`/env`, and `/configprops`, it is **not** served by default (`health` +
`metrics` stays the default posture) and is reachable only through
`management.endpoints.exposure.include` or the programmatic `exposure`
override. The existing access guard covers it automatically because its path
joins the management route set.

The document is assembled by an **`InfoRegistry`** of `InfoContributor`s:

- Contributors own top-level keys and run concurrently; fragments merge at the
  root in registration order, later contributors winning on collision. A
  throwing contributor is omitted and logged — one broken metadata source
  cannot take the endpoint down.
- Built-in contributors serve `framework` (this package's name and version)
  and `runtime` (`node`, `platform`, `arch` — process constants only).
- An optional `build-info.json`, resolved against the working directory and
  overridable with `buildInfoPath`, adds `app.{name,version}`,
  `git.{commit,branch,tag,dirty}`, and `builtAt`. The file is projected
  through a schema that **strips every unknown key**, so a build file cannot
  accidentally publish its full environment. A missing, malformed, or empty
  file omits the groups. `buildInfoPath: false` disables the contributor.
- The payload contains no environment values, configuration values, paths, or
  credentials. Contributors are explicit about what they publish; that is the
  AD-36 redaction posture applied to metadata rather than health.

### D-2 — Health group includes are wildcard patterns

`health.groups.<name>.include` entries are evaluated as wildcard patterns
(`*` matches any sequence, anywhere in the name) against the registered
indicator names **at request time**, in registration order, without
duplicates. `'*'` selects every registered indicator, `'db*'` selects a
prefix, and exact names keep working unchanged. Patterns are not compiled at
configuration-read time, so indicators registered later are included. A group
that matches nothing answers `404`, same as before. A group still shadows a
same-named component.

The matching lives in `resolveHealthGroupMembers`, shared by the controller
so the semantics have one implementation.

### D-3 — `/sessions` is declined

Not for lack of effort: a session inventory is a credential-adjacent surface.
It needs an authorization model (who may list, who may evict), a session
registry the context does not have, and an eviction path that does not race
the session store. The management plane has an access guard but no notion of
per-endpoint authorization or caller identity, so shipping `/sessions` behind
the binary guard would let every guarded caller enumerate and evict every
session. That is the wrong default for a pre-1.0 framework.

**Trigger to revisit:** a real session-store contract with an identity model
in the dispatcher (an authenticated principal the guard can key on). The
endpoint design then follows the existing session subsystem rather than
inventing a parallel one under management.

### D-4 — `/shutdown` is declined

Graceful shutdown already has a contract: lifecycle teardown on signals
(AD-74). A remote kill switch adds a network-reachable trigger for the same
operation with none of the signal semantics — no supervisor awareness, no
drain coordination with the load balancer, and a blast radius that includes
every caller who can reach the port. The management plane's guard is binary,
so "shutdown" would mean "anyone who can read `/health` can kill the
process" unless a separate authorization layer exists.

**Trigger to revisit:** an authenticated management plane (D-3's identity
model) plus an orchestration story where the platform expects an HTTP
shutdown verb (for example, a sidecar that cannot send signals). At that
point the endpoint is a thin adapter over the lifecycle it already has, not a
new shutdown implementation.

## Consequences

- **+** The actuator surface is complete for the metadata that is safe to
  serve, and `/info` gives issue reports the same facts as `doctor`.
- **+** Wildcard groups remove a real configuration trap; the exposure model
  and group includes now agree on `'*'` semantics.
- **+** The declined endpoints are recorded with reasons and triggers, so they
  stop reading as planned work and do not get re-proposed without the
  authorization prerequisite.
- **−** `/info` is only as useful as the build file: without
  `build-info.json`, git metadata is absent. That is deliberate — the
  framework does not shell out to git at request time.
- **−** Wildcard evaluation is per request; a pathological include list
  (`n` patterns × `m` indicators) costs `n·m` matches. Groups are small and
  manager-controlled, so this is acceptable; the alternative (caching
  expansion) would hide late registrations.

## Revisit trigger

- `/sessions`: an authenticated principal in the dispatcher that the access
  guard can key on.
- `/shutdown`: an authenticated management plane plus an environment that
  cannot deliver signals.

Absent those triggers, both stay declined.
