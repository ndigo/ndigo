# AD-129: micro frontend postures — the Page model, island catalog, and runtime self-registration are deferred with recorded sketches

**Date:** 2026-12-09
**Status:** Accepted
**See also:** AD-125 (the posture pattern this record follows), AD-18 (host runtime — the centralized orchestration this sits on), AD-88 D5 (deferred work sits outside the 1.0 freeze)
**Refs:** #786

---

## Context

The published Micro Frontends page used to carry a "Known Gaps" section
listing three deferred items; PR #787 moved that detail off the published
page into `docs/architecture/micro-frontends-design-notes.md` and left #786 to
track the decisions. The notes record the implementation status honestly, but
frame each item as an open question — which keeps re-reading as planned work.
This record decides each one's posture, the way AD-125 decided
testcontainers, multitenancy, and RTL.

What exists today (verified at HEAD): `HostManager.registerFeature` wires a
feature into the routing registry and the mount manager (route-prefix
partitioning, lazy `loader` mounting, dependency validation at mount,
unmount policy); `IslandView` serializes a model into an inert marker with a
declarative shadow root, and `hydrateIslands()` upgrades it in place; pushed
updates ride a typed stream validated by the declared `responseSchema`.

## Decision

### D-1 — The Page model and its TTFB-vs-TTI contract: deferred, with the sketch recorded

A first-class **Page** — a unit binding a URL to a composition and stating
the boot order between server-rendered markup, island hydration, and lazy
feature mounts — does not exist, and no consumer needs it yet: both demo
hosts run one mechanism per route, so there is nothing to arbitrate. Defining
the Page now would pin composition and budget semantics with zero usage
evidence, in the 1.0 freeze window.

The sketch, recorded so it is not redesigned from scratch: a Page is a
registration entry that binds a route to its composition (which islands
render it, which features mount on it) and declares its boot order — server
markup streams first (TTFB stays the server's job), islands hydrate on
`hydrateIslands()` (first paint is already served by the declarative shadow
roots), features mount when their route activates (TTI — interactivity
arrives with the feature context). The contract sentence: **islands own
content, features own interactivity; a route with both paints from markup and
islands and becomes interactive when its features mount.** The budget itself
is declared per page and measured on the existing telemetry span surface, not
invented as a new framework metric.

**Trigger:** the first route that mixes server-rendered islands with lazy
feature mounts and must state (or be measured against) a boot budget. The
implementing ADR owns the final contract.

### D-2 — The island name–tag–schema catalog: deferred, with the sketch recorded

The triple is a working convention: `IslandView` writes the model and tag,
`hydrateIslands()` restores them, and pushed updates are validated against
the stream's `responseSchema`. A tag with no client definition stays inert by
design — a deliberate tolerance, not a gap in enforcement. What is missing is
a cross-application catalog: a host and islands from different builds cannot
agree on the triple ahead of time or fail a mismatch at build time.

The sketch: a **build-time island manifest** — each app declares its islands
(name, tag, zod schema) in one registry the shell build and island builds
both emit, hydration validates a marker's tag against the manifest, and a
mismatch fails the build (same-app) or degrades to the inert marker with a
loud warning (cross-app, where the shell cannot rebuild the island).
Enforcement at the build, not at hydration, because hydration's inert-tolerance
is what keeps a partial deployment rendering.

**Trigger:** a second island implementation ships to the same client, or an
island is consumed by an application that does not own its server view.

### D-3 — Runtime self-registration: rejected for v1, deferred with the sketch recorded

Features are compile-time modules: `registerFeature` is a runtime API, but
every `loader` resolves through the bundler, so the deployment model is
static. That is a **deliberate** posture, not an accident — the published
comparison with single-SPA positions it as the simplification — and moving to
runtime discovery is a platform, not a feature: a served manifest, an
import-map story, version negotiation, and a trust boundary for fetched code
(a fetched feature is untrusted content by the security model).

The sketch: a manifest document (import-map-shaped) naming feature URLs and
versions, fetched and validated before activation, with the shell refusing
cross-origin or unversioned entries. The `registerFeature` seam survives
unchanged — discovery would only replace _who calls it_.

**Trigger:** a feature must actually deploy independently of its shell — a
multi-team deployment where the shell build cannot include the feature
module. Absent that consumer, the static model stays.

### D-4 — Posture bookkeeping

All three postures are **deferred with named triggers** (D-3 rejected for
v1): the design notes stop framing them as open questions, none of the three
re-enters a roadmap without its trigger having fired, and the implementing
ADRs own the final contracts.

## Consequences

- **+** The three items stop re-reading as planned work; each has a posture,
  a sketch, and a concrete trigger — the same closure AD-125 gave its three.
- **+** The design notes and the published page now agree: the page states
  shapes and rules, the notes state implementation status, the ADR states
  the decisions.
- **−** The sketches are not contracts; the implementing ADRs may diverge
  from them once a real consumer exists.

## Revisit trigger

Any of the three named triggers firing (a mixed route needing a stated boot
budget; a second island implementation or cross-app island consumer; a
feature deploying independently of its shell).
