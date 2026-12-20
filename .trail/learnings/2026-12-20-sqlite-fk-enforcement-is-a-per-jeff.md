---
title: "SQLite FK enforcement is a per-connection pragma, not the DDL"
author: Jeff
date: 2026-12-20
branch: docs/1117-sqlite-foreign-keys
id: l-027740d9
scope: repo
status: active
src: agent
touches:
  - docs/guides/orm-and-migrations.md
  - packages/ndigo-orm-drizzle/README.md
---

## Decided

`FOREIGN KEY … REFERENCES …` only declares the constraint. Enforcement needs `PRAGMA foreign_keys = ON` on each connection. The pinned `@libsql/client` 0.18.0 (used by `DrizzleDataSource`) sets it on every connection it opens, so orphan inserts and referenced-parent deletes fail with `SQLITE_CONSTRAINT: FOREIGN KEY constraint failed` by default.

## Tried and ruled out

Assuming the DDL alone enforces: probing with the pragma off accepted an orphan insert immediately. A custom driver or pool that does not inherit the pragma has the same silent behavior.

## Watch out

The pragma is per connection and a no-op inside a transaction. Table rebuilds in hand-written migrations should turn it off around the rebuild, then re-enable and run `PRAGMA foreign_key_check`.
