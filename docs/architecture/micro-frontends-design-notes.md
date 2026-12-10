# Micro Frontends — Design Notes

Internal notes for maintainers. The published
[Micro Frontends](./micro-frontends.md) page states the two shapes and their
rules; this file keeps the implementation status. The three deferred items'
**decisions live in the
[micro frontend postures record](../decisions/2026-12-09_AD129_MICRO_FRONTEND_POSTURES.md)** —
each is a recorded posture with a sketch and a named trigger, not an open
question. This file is not published as a concept page.

## What exists today

- **Hosted features.** `HostManager` registers a feature, claims its route
  partition, validates required shared dependencies at mount, and applies the
  unmount policy. `apps/06-ndigo-host-demo` exercises the lazy path end to end;
  `apps/03-ndigo-todo-web` runs the same pattern with static feature contexts.
- **Islands.** `IslandView` serializes a model into an inert marker;
  `hydrateIslands()` restores the locale and model, upgrades the tag, and
  leaves tags without a client definition inert. Declarative shadow roots are
  adopted in place, so hydration upgrades the element instead of re-creating
  it.
- **Streamed updates.** The client's typed service stream validates each SSE
  frame against its response schema before the value reaches a signal.

## The three postures

| Item                           | Posture                          | Trigger fires when…                                                       |
| :----------------------------- | :------------------------------- | :------------------------------------------------------------------------ |
| Page model + TTFB/TTI budget   | Deferred, sketch recorded        | A route mixes islands with lazy feature mounts and needs a stated budget. |
| Island name–tag–schema catalog | Deferred, sketch recorded        | A second island implementation ships, or an island crosses apps.          |
| Runtime self-registration      | Rejected for v1, sketch recorded | A feature must deploy independently of its shell.                         |

## Page concept and the TTFB-vs-TTI contract

Registration and route partitioning exist, but a first-class **Page** — a unit
that binds a URL to a composition and states the boot order between
server-rendered markup, island hydration, and lazy feature mounts — does not.
The postures record's first decision defers it with the sketch: islands own
content, features own interactivity; a route with both paints from markup and
islands and becomes interactive when its features mount, with the budget
declared per page and measured on the telemetry span surface.

## Island name–tag–schema triple

The triple is a convention between a server view and its client component, not
a registry:

- `IslandView` writes the model and tag; `hydrateIslands()` restores them.
- The schema is enforced on pushed updates, not on the initial hydration — a
  marker whose tag has no client definition stays inert by design.
- No cross-application catalog lets a host and its islands agree on the triple
  ahead of time or fail a mismatch at build time.

The postures record's second decision defers the catalog with the sketch: a
build-time island manifest (name, tag, zod schema) that hydration validates
against — failing the build for same-app mismatches, degrading to the inert
marker with a loud warning cross-app, so a partial deployment still renders.

## Runtime self-registration

Features are compile-time modules: `registerFeature` is runtime, but every
`loader` resolves through the bundler, so the deployment model stays static.
That is the decided posture (the record's third decision, rejected for v1):
runtime discovery is a platform — a served import-map-shaped manifest, version
negotiation, and a trust boundary for fetched code — and the sketch stays on
record for the day a feature must deploy independently of its shell.
