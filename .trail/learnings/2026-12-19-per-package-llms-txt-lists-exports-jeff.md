---
title: "Per-package llms.txt lists exports, not methods"
author: Jeff
date: 2026-12-19
branch: docs/1112-orm-derived-query-docs
id: l-33e0b15d
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-orm-drizzle/README.md
  - docs/guides/orm-and-migrations.md
---

## Decided

A package's `docs/llms.txt` is generated from the public exports of `src/index.ts`, so `DrizzleDerivedQueryRepository` is listed but its `derive` method cannot be a separate entry. Document methods in the class TSDoc and the package README instead; the index line already carries the class description.

## Tried and ruled out

Hand-editing `llms.txt` to add `derive`: the file is a generated artifact (`pnpm agent-content:build` rewrites it), so the edit would be lost and `agent-content:check` would fail.

## Watch out

`PageRequest.where` is deliberately JSON-array-only (`jsonArrayContains`). Scalar equality filters belong to a derived query (`derive('findByIncidentIdOrderByIdAsc', ...)`), which keeps filter, order, and limit in SQL.
