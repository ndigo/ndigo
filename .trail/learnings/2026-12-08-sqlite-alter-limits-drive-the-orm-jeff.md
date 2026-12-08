---
title: "SQLite ALTER limits drive the ORM migration diff's unsupported channel"
author: Jeff
date: 2026-12-08
branch: main
id: l-5c3960b2
scope: repo
status: active
src: agent
---

## Decided

The ORM schema-snapshot diff (predicate 2) routes every constraint change through what SQLite can actually do in place: `ALTER TABLE ADD COLUMN` may carry only nullability and a `REFERENCES` clause — so a NEW foreign key whose join column is itself new rides one composed `ADD COLUMN ... REFERENCES` statement, while added NOT NULL, added UNIQUE, and any FK add/remove/retarget on existing columns report unsupported (rebuild). Index drops are plain statements, not destructive-gate entries — an index holds no data.

## Tried and ruled out

- Emitting `ADD COLUMN ... NOT NULL` without a default: SQLite rejects it ("NOT NULL requires a default other than NULL") — predicate 1 emitted exactly that, unexercised until #73. The backfill DEFAULT is an operator decision, so it reports unsupported instead.
- Keeping two DDL emitters (createTableStatements + the projection renderer) under a parity spec: they would drift the moment constraints grew; #73 made createTableStatements delegate to the projector instead.

## Watch out

- Predicate-1 committed snapshots upgrade in place: `readSnapshot` normalizes them up, so a predicate bump only generates what actually appeared. Hand-built test snapshots must use the current predicate and full shape (`unique`, `foreignKeys`, `indexes`) — the TS type is stricter than the runtime reader.
- The trail tool (graft 0.30.5) renamed its cache dir `graft/` → `.trail/`; `.oxfmtrc.json`'s ignore list needed `**/.trail/` next to `**/graft/` or the generated `wiring.json` fails `pnpm format:check`. If the tool moves its cache again, check the oxfmt ignore list first.
