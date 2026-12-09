# AD-128: migration lifecycle — targeted forward apply, checksums, a SQLite-native lease, and a declared-statement preview; no `down()`

**Date:** 2026-12-09
**Status:** Accepted
**See also:** AD-30 (the journaled forward-only runner this extends — D-1 fixed forward-only as v1 posture), AD-73 (distributed locks — the general-purpose `LockDriver` stays for jobs, not boot), AD-78 (generation + run-on-boot)
**Refs:** #74

---

## Context

The runner is production-grade for the happy path (journaled, idempotent,
fail-closed at boot) but carries four lifecycle gaps once it runs against a
real database:

- **No rollback story beyond convention.** AD-30 D-1 decided forward-only and
  omitted `down()` (YAGNI), but the contract lived in prose; an operator who
  wants to undo an applied migration finds no documented refusal and no
  tooling.
- **No targeted apply.** `migrate()` takes no bound: staging a rollout
  (apply part of the history, verify, continue) or resuming past a blocked
  version means hand-editing the migration list.
- **No drift detection.** A migration file edited after it applied is
  invisible: the journal matches by version, so a re-run happily skips the
  changed body and the applied schema diverges from the source silently.
- **No concurrency guard.** Two replicas booting against the same store both
  run `migrate()`; the only protection is the journal primary key failing
  _after both bodies ran_ — fine for idempotent DDL, a real race otherwise.

The issue frames the fork exactly: rollback semantics are the contentious
part, and the alternative to `down()` is explicit forward-fix guidance plus a
preview.

## Decision

### D-1 — Forward-fix stays the contract: no `down()`, no runner-executed rollback

A migration body is author-owned SQL; its reverse is usually wrong (which
rows would a `DROP COLUMN` restore?) and, being rarely executed, rarely
tested — a `down()` requirement manufactures false safety while doubling the
authoring cost. The refusal is now the documented contract: the runner has no
rollback, downgrade is **restore from backup** (the journal's version rows
tell the operator exactly which state to restore to), and recovery from a
failed migration stays "author idempotent DDL or restore" (AD-30 D-2). The
optional `NdigoDatabaseAdapter.rollback?` hook and the `db rollback` CLI
front remain app-owned seams for apps that want to wire their own
backup-restore script; the runner gains no rollback path.

What _replaces_ the safety a `down()` pretends to give: the preview (D-5)
shows exactly what will run before it does, the checksum (D-3) prevents
silent post-apply edits, and the targeted apply (D-2) stops a rollout before
the damage instead of undoing it.

### D-2 — `to` is targeted forward apply, never a rollback target

`migrate(migrations, { to })` applies pending versions `≤ to` in order and
skips applied ones. The bound is validated (positive integer, fail loud) and
composes with the lease and checksum verification. The CLI passes it through
as argv (`ndigo db migrate --to 7` → the app script receives `--to 7`).
`--to` is **not** a rollback: the runner never deletes journal rows, and
applying "back to" a version would need reverse SQL that D-1 refuses.
Staged/canary rollouts and resuming past a blocked version are the use cases;
downgrade is restore-from-backup.

### D-3 — Checksums are the migration body's semantic identity; drift fails loud before any SQL

`Migration.checksum?: string` — the generator embeds
`sha256(statements.join('\n'))` in every generated file (the statement text,
not the file bytes, so reformatting never fakes drift); a hand-written
migration may declare its own, and omitting it skips verification (so a
migration applied before checksums existed stays unverified rather than
falsely failing).

The journal gains a nullable `checksum` column; journals created before
checksums self-migrate with an `ALTER TABLE` (a nullable added column needs
no default). At apply time the checksum is recorded with the version. On
every later run — before any pending SQL executes — a migration whose
declared checksum differs from the journal's recorded value fails the run
with both values and the resolution path (restore from backup, or resolve
the journal row by hand when the change is intentional). There is no
environment-flag escape hatch: drift means the applied schema may no longer
match the source, and the operator's backfill decision (the same posture as
the generator's NOT NULL report) is not automatable.

### D-4 — The concurrency guard is a SQLite-native lease, not the `LockDriver`

`migrate()` holds a lease for its duration: `_ndigo_migration_locks` is one
row (`id = 1`, holder, expiry), acquired by a conditional `DELETE` of the
expired lease followed by an `ON CONFLICT DO NOTHING` insert — atomic under
SQLite's single-writer, so exactly one contender wins and the loser fails
loud with the holder id and expiry. The lease is renewed after every applied
migration (so a long hand-written migration cannot be stolen while its
holder lives), and released in a `finally` on success, failure, or abort. A
crashed holder's lease simply expires — the next acquirer's expiry compare
takes over, and pending migrations re-run idempotently. Losing the lease
mid-run (renew returns 0 rows) aborts the run fail-closed.

Chosen over the alternatives on this stack: a Postgres advisory lock has no
SQLite equivalent; AD-73's `LockDriver` would force a Redis (or external)
dependency onto a boot-time guarantee that the database itself can provide;
and an `BEGIN IMMEDIATE` mutex cannot wrap migration bodies (the `batch()`
constraint, AD-30 D-2). The lease is always-on — no option to disable —
because the failure mode it prevents (two runners racing the same
migration) is never wanted; single-process and multi-replica boots get the
same guarantee for free.

### D-5 — Preview is the declared-statement dry run

`Migration.statements?: readonly string[]` — generated files embed their
statement list (the same literals `up` batches), and
`migrator.plan(migrations, { to? })` previews a run without executing:
pending migrations in order with their declared statements, plus the applied
versions that would be skipped. A migration without declared statements is
listed as pending with a "code body — not previewable" note: the runner
cannot honestly preview arbitrary code, and inventing an execution sandbox
for it would be the wrong trade. `ndigo db migrate --dry-run` fronts the app
script with the flag; the app script prints the plan.

## Consequences

- **+** A rollout can be staged and resumed (`--to`), a post-apply edit
  cannot slip past the journal (checksums), two replicas cannot race the
  same migration (lease), and an operator can see what will run before it
  runs (preview) — the four lifecycle expectations the gap register named.
- **+** The forward-fix contract is now documented _and_ tooled: preview +
  checksum + targeted apply make "no down()" an honest position instead of a
  missing feature.
- **−** Generated migration files gain `checksum` and `statements` fields —
  a file-format change. Existing files without them keep working (checksum
  omitted = unverified); regeneration adopts the format the next time a
  migration is generated. The reference app's committed migration is
  regenerated in this change.
- **−** The lease fails a boot loudly when another replica is migrating; the
  supervisor retries. A wait-with-timeout mode was considered and deferred —
  fail-loud is predictable and the boot is already fail-closed.
- **−** `plan()` creates the journal tables (idempotent) so it reads real
  state; a preview against a fresh database reports "would create the
  journal" implicitly rather than erroring.

## Revisit trigger

A real multi-dialect backend (Postgres) — at that point the lease
reconsideration is an advisory lock, and the checksum recipe stays as is
(statement text is dialect-independent).
