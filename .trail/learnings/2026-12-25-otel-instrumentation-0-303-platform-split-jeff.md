---
title: OTel instrumentation 0.303 platform split; a pre-existing readme-snippet failure traps platform-web test runs
author: Jeff
date: 2026-12-25
branch: main
id: l-eee2b167
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-platform-web/test/readme-snippet.spec.ts
  - README.md
---

## Decided
AbstractBaseInstrumentation now owns the enable cycle: the OTel 0.303 platform constructor self-enables during `super()` (so instance-level `_wrap` overrides can never intercept the construction-time wrap), so the base passes `{ enabled: false }`, seals the per-instance latch plus a process-wide `_wrap`/`_unwrap` registry, and runs the construction-time enable itself. The node platform's `_wrap` self-heals a wrapped slot; the browser one nests — that asymmetry made double-wrapping invisible on node test lanes.

## Watch out
- `packages/ndigo-platform-web/test/readme-snippet.spec.ts` fails on main (pre-existing): `README_PATH = join(process.cwd(), 'README.md')` resolves the REPO ROOT readme under the root vitest lane, so the platform-web snippet regex matches null. Unrelated to any telemetry change — don't chase it when running platform-web suites.
