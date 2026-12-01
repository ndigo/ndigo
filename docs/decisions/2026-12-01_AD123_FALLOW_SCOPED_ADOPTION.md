# AD-123: fallow — scoped adoption for cycle detection, advisory complexity health

**Date:** 2026-12-01
**Status:** Accepted
**See also:** AD-58 (Oxc toolchain — same parser family), AD-45 (architectural lint rules — the boundary doctrine fallow must not replace)
**Refs:** #907, #905

---

## Context

The repository gates lint (oxlint, type-aware), formatting (oxfmt), dead code
(knip), TSDoc, manifests, stories, and migration schema. It had **no import-cycle
check**: `STYLE_GUIDE.md` claimed `pnpm build` fails on circular dependencies,
but `tsc -b` only fails on type-level circularity and project-reference cycles,
not on ESM runtime import cycles.

A read-only spike of fallow 3.52.0 (Rust, Oxc parser, MIT, deterministic,
JSON output with a published schema) on the full workspace produced:

- **Two runtime cycles**, both barrel → module → barrel, both importing values
  rather than types: `@ndigo/dispatcher` (`route-handler-mapping` ↔
  `radix-metadata-handler-mapping`) and `@ndigo/http` (`http-client` →
  `transform-interceptor` → `http` → `http-client`). Fixed in #905; fallow then
  reported 0 cycles.
- **Dead-code parity with knip**: fallow 0 issues, knip 0 issues (after its
  tuned config). No migration pressure.
- **Complexity**: 351 of 23,221 functions above fallow's defaults (cyclomatic
  20 / cognitive 15), 53 critical; 103 `packages/*/src` files over 300 lines,
  including constant collections the style guide explicitly exempts.
- **Duplication**: 71 clone groups entirely inside `packages/*/src`, mostly
  intentional parallel implementations (browser vs hash router, console vs
  OTel logger), plus a few genuine repeats (the five `db` CLI commands).
- Fallow's generic boundary presets found nothing; Ndigo's `internal/*` rules
  are stricter and encode the actual doctrine.

## Decision

### D-1 — One dependency, one gate

`fallow` is a root devDependency pinned exactly (`3.51.0`; the lockfile is
authoritative). CI and `pnpm preflight` run one new lane, `pnpm audit:cycles`
(`fallow architecture --cycles --quiet`), which reports import cycles,
re-export cycles, and package cycles only. The spike used 3.52.0; the manifest
pins 3.51.0 because 3.52.0 was published inside pnpm's 24-hour
`minimumReleaseAge` quarantine, and adopting outside that window would have
recorded a supply-chain exception for a brand-new tool.

### D-2 — The cycle lane is the only fallow gate

`--cycles` is deliberate: `fallow architecture` without it also re-runs dead
code, boundaries, and policy, duplicating knip and suggesting generic boundary
presets the repo does not use. Every other fallow analysis stays outside CI so
the repository never carries two disagreeing opinions about dead code.

### D-3 — knip remains the dead-code gate

Parity was proven (both 0). `fallow migrate` converts knip config and its
`--type-aware` pass targets the interface/base-class false positives behind
knip's per-file `ignoreIssues`, but replacing a tuned v6 tool with a v3 tool is
a separate decision with its own evidence. Not now.

### D-4 — Complexity and duplication are advisory

`fallow health` and `fallow dupes` are local refactor/cleanup tools, not gates.
The 300-line rule needs an exclusion list for legitimate constant collections
before it can gate; duplication findings mix intentional parallel
implementations with real repeats, so they need human triage.

### D-5 — No agent wiring, no paid layer, no boundary presets

- `fallow agent install` is forbidden here: it writes `AGENTS.md`, installs
  skills, and adds commit/push hooks, colliding with `agents:sync`,
  `agent-content:*`, and the tracked `.githooks/pre-commit` guard.
- Fallow Cloud / Runtime (the paid coverage layer) is not adopted; the free
  static layer covers the analyses this AD relies on.
- `boundaries` presets are not configured; `internal/no-direct-integration-imports`
  and `no-upward-layer-imports` remain the boundary enforcement.

## Evidence

- Spike: `fallow architecture`, `fallow health --complexity --max-file-lines 300`,
  `fallow dupes` over 2,222 files / 23,221 functions.
- Cycle fix: PR #905 (import paths only, no API change), verified with
  `fallow architecture --cycles` → 0, `pnpm build`, package tests, `pnpm lint`.
- Dead-code parity: `fallow architecture` 0 issues; `pnpm audit:dead` 0 issues.
- Health: score 81.2 / B; largest deductions `unit_size` (10.0) and
  `duplication` (4.2).

## Consequences

- One more pinned third-party binary in CI, ~1 s per run; the lane costs less
  than the cycle bug it prevents.
- `STYLE_GUIDE.md`'s "build fails on cycles" claim is corrected to name the
  real command.
- `docs/guides/quality-guardrails.md` lists the new lane alongside knip.
- A failed cycle gate is actionable by construction: fallow reports the exact
  file/line edges and a fingerprint.

## Revisit triggers

- **knip false-positive pain** — evaluate `fallow migrate` and a dead-code
  cutover in its own AD.
- **Complexity gate** — after a concrete exclusion list (constant collections,
  framework integration modules) proves the signal-to-noise ratio.
- **Duplication gate** — after intentional parallel implementations are
  suppressed or baselined.
- **fallow major version** — output schema and rule defaults are
  version-sensitive; re-run the spike before bumping across a major.
