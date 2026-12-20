---
title: "oxlint and @oxlint/plugins must move in lockstep"
author: Jeff
date: 2026-12-20
branch: fix/1132-oxlint-alignment
id: l-8fdc8f72
scope: repo
status: active
src: agent
touches:
  - pnpm-workspace.yaml
  - packages/ndigo-cli/src/commands/lint/_versions.ts
---

## Decided

The `oxlint` binary and the `@oxlint/plugins` type package stay on the same minor version. `oxlint` bundles its own copy of the plugin dev types (`dist/plugins-dev.d.ts`, what `oxlint/plugins-dev` `RuleTester` exposes), so a split version makes `RuleTester.run(rule, ...)` reject every rule in `pnpm typecheck` even though the code is correct.

## Tried and ruled out

Bumping only `@oxlint/plugins` (dependabot did): `pnpm typecheck` fails in all rule specs under both TypeScript 7 and 6, reproducing on unmodified main.

## Watch out

The CLI's `OXLINT_VERSION_RANGE` in `packages/ndigo-cli/src/commands/lint/_versions.ts` mirrors the catalog and `lint-init.spec.ts` asserts it; bump all three together. oxlint 1.98's TypeScript-aware `no-unused-private-class-members` flags members that `bindEvents` binds by name string, so they need a reasoned disable comment.
