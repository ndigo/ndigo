---
title: "Migration runner guards: SQLite lease + declared checksums; stricli kebab-case flag trap"
author: Jeff
date: 2026-12-09
branch: main
id: l-4cd43e3f
scope: repo
status: active
src: agent
---

## Decided

The migration runner's lifecycle guards are database-native, not external: a single-row lease table (`_ndigo_migration_locks`, expiry-compared — atomic under SQLite's single writer via delete-expired + INSERT ON CONFLICT DO NOTHING) guards concurrent runs, and migration checksums are semantic identity (`sha256(statements.join('\n'))`, embedded by the generator) verified against the journal before any SQL. `--to` is targeted forward apply only; the runner never deletes journal rows.

## Tried and ruled out

- AD-73's LockDriver for the boot lock: would force a Redis/external backend onto a boot-time guarantee the database itself provides.
- A BEGIN IMMEDIATE mutex around migrations: bodies cannot run inside an explicit transaction (the ctx.batch() nesting constraint, AD-30 D-2).
- Hashing migration FILE bytes: oxfmt reformats committed files and would fake drift; hashing the statement text is formatting-proof.
- down() execution: reverse SQL for author-owned bodies is usually wrong and rarely tested; forward-fix + preview + checksums + targeted apply is the tooling that replaces it.

## Watch out

- Stricli CLI flags: `--dry-run` requires the flag KEY to be quoted ('dry-run'); a camelCase `dryRun` key only accepts `--dryRun` and rejects the kebab form with exit 2 ("No flag registered for --dry-run"). Mirror ai/init.ts's quoted form.
- Old journals (no checksum column) self-migrate via PRAGMA table_info + ALTER TABLE ADD COLUMN on first use; pre-checksum rows stay unverified by design.
- The coverage lane (pnpm coverage) has shown a transient EADDRINUSE 127.0.0.1:3000 flake in http-boundaries.spec.ts under parallel workers; re-run before diagnosing.
