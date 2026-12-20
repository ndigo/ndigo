---
title: db generate refusal is atomic and the NOT NULL recipe advances the snapshot explicitly
author: Jeff
date: 2026-12-18
branch: fix/1098-not-null-column
id: l-26d8028a
scope: repo
status: active
src: agent
touches:
  - apps/05-ndigo-api/src/db-generate-plan.ts
  - packages/ndigo-orm-drizzle/src/_schema-diff.ts
  - docs/guides/orm-and-migrations.md
---

## Decided

`ndigo db generate` refusal writes neither a migration nor `db/schema.json`: the reference app's `runDBGenerate` plans and gates the whole delta before `mkdir` or any write (locked by `apps/05-ndigo-api/test/db-generate-runner.spec.ts`). The documented two-step recipe for an added NOT NULL column is: add nullable + generate/apply, backfill via `ndigo db new` + apply, then hand-write the table rebuild and run `NDIGO_DB_ACCEPT_UNSUPPORTED=true ndigo db generate` to advance the snapshot without emitting another migration.

## Tried and ruled out

- Hand-editing `db/schema.json` to get past the NOT NULL refusal: the snapshot is generator-owned and hand edits hide drift from the freshness gate.
- Inventing a DEFAULT for the added column in the diff: the backfill value is an operator decision, so the diff routes added NOT NULL and NULL→NOT NULL tightening to unsupported with the column/table and two-step recipe named.

## Watch out

The final recipe step hits the existing-column nullability-change branch, not the added-column branch; both messages must name the two-step option. Reference generator tests use temp paths because running generate against the committed `db/` would rewrite `schema.json`.
