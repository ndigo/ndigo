# AD-125: capability postures — testcontainers, multitenancy, and RTL are deferred with named triggers

**Date:** 2026-12-03
**Status:** Accepted
**See also:** AD-41 (defer on evidence, with a trigger — the precedent), AD-19 (content/i18n completion), AD-88 D5 (this gated work sits outside the 1.0 freeze)
**Refs:** #76, #926

---

## Context

Three capability postures were neither implemented nor decided, so each kept
re-reading as ambiguous "planned" work:

- **Testcontainers / database isolation.** There is no `testcontainers`
  dependency anywhere in the workspace. Live backend lanes are env-gated and
  skip locally (`NDIGO_REDIS_TEST_URL` gates the `@ndigo/redis` cache, lock,
  and pub/sub suites), CI provides Redis 7 as a GitHub Actions service
  container (`redis:7-alpine`), and the default database is embedded LibSQL —
  no external database driver ships.
- **Multitenancy primitives.** Absent: no tenant context token, no resolver,
  no scope hook. The tree's only "tenant" occurrences are prose — a
  route-attribute example (`route.attributes.tenant = 'acme'` in the
  dispatcher's `AttributeValueMethodArgumentResolver` docs), a flag
  targeting-key comment, and an auto-configuration note about apps overriding
  address-derived attributes. No consumer has ever asked for tenancy.
- **i18n / RTL.** Partial: `MessageSource`, the i18next adapter, `Intl`
  formatters, and locale flow all shipped (AD-19); RTL was never adopted and
  never recorded — no `dir` flow, no logical-property guidance. The i18n
  surface reads as complete, which makes the missing piece invisible.

## Decision

### D-1 — Testcontainers / DB isolation: deferred

The container story is adequate for the backends that exist: embedded LibSQL
needs no container, and the one external backend (Redis) runs as a CI service
container with env-gated local lanes. Container glue written today would
serve zero drivers.

**Trigger:** the first real external-database consumer — a Postgres or MySQL
driver entering the workspace. At that point `@ndigo/test-containers` glue
(connection properties + migrate + rollback per test) earns its keep, and
this record is superseded by the driver's test-infrastructure ADR.

### D-2 — Multitenancy primitives: deferred, with the seam sketched

The designed seam, recorded so it does not get redesigned from scratch: a
`TENANT` context token (like every resource token) plus per-request tenant
resolution through the **existing route-attribute channel** — the dispatcher
already binds `route.attributes.tenant` scalars, and an application-level
resolver entry populates the attribute from its own identity source (subdomain,
header, token claim). No framework subsystem, no tenant-aware storage, no
cross-cutting scope object — the seam is one token and one attribute
convention, mirroring how flag evaluation reads its context.

Deferred because no multi-tenant consumer exists; building the seam now
would pin naming and semantics with zero usage evidence.

**Trigger:** the first multi-tenant consumer (an application or driver that
must partition data or configuration per tenant). The sketch above is the
starting shape; the implementing ADR owns the final contract.

### D-3 — i18n / RTL: deferred, with the designed shape sketched

The designed shape, recorded so the gap is visible and bounded: the locale
chain gains a **direction** half — the resolved locale maps to `ltr`/`rtl`
(a small locale table for the RTL script set: `ar`, `he`, `fa`, `ur`, and
friends; there is no standard JS API for script direction), the browser view
layers set `document.documentElement.dir` from it, and the UI registry's
styling guidance moves to logical CSS properties (`margin-inline`,
`padding-inline-start`, …) so components flip without per-locale overrides.

Deferred — not rejected — because the i18n surface advertises completeness,
and a silent rejection would make that advertising false. RTL is a real gap
for RTL-script users; it is simply unbuilt, and building it now would mean
designing `dir` flow and auditing every registry item's CSS with no
RTL-locale consumer to validate against.

**Trigger:** the first RTL-locale consumer — an application shipping an
Arabic/Hebrew/Farsi/Urdu locale, or an RTL demo request against the registry.
At that point the direction mapping and the logical-property audit are the
implementation plan, and this record is superseded.

### D-4 — Posture bookkeeping

All three postures are **deferred with named triggers**, not rejections: the
capability register stops listing them as planned work, the GAP rows in the
local review plan link this record, and none of the three re-enters a roadmap
without its trigger having fired.

## Consequences

- **+** The three capabilities stop being re-litigated: each has a recorded
  posture, a designed shape where design was the missing piece, and a
  concrete trigger.
- **+** The i18n surface's completeness claim becomes honest — RTL is
  explicitly out of scope with a reason, not silently missing.
- **−** The deferred seams are sketches, not contracts: the implementing
  ADRs own the final shapes, and the sketches may not survive contact with a
  real consumer.

## Revisit trigger

Any of the three named triggers firing (external database driver, multi-tenant
consumer, RTL-locale consumer). Absent a trigger, these stay deferred
indefinitely — that is the posture.
