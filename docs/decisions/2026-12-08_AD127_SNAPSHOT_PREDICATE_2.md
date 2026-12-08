# AD-127: snapshot predicate 2 — foreign keys, column UNIQUE, and single-column indexes; CHECK stays hand-written

**Date:** 2026-12-08
**Status:** Accepted
**See also:** AD-78 (migration generation — D-3 named the predicate bump as the growth decision point), AD-30 (the migration runner the generated files feed)
**Refs:** #73

---

## Context

AD-78 D-3 fixed the generator's fidelity ceiling at the columns predicate:
`db/schema.json` (predicate 1) models column name/type/nullability/PK only, so
generated migrations could not reproduce a schema the entities actually
describe the moment a developer used a relation — relation metadata implies a
foreign key (`manyToOne`/`oneToOne` own a `joinColumn` naming a declared
`@column`), and no index/UNIQUE/CHECK metadata existed at all. Every FK,
index, and uniqueness rule was hand-written migration SQL invisible to the
freshness gate.

The issue's own scoping note anticipated exactly this fork: _confirm the
relation surface carries enough metadata before committing to the full set;
scoping to FKs + indexes first is acceptable if CHECK cannot be expressed
faithfully._ It cannot: a CHECK is an arbitrary SQL expression, and putting
raw SQL into decorators is a different (and larger) safety design — the ORM
deliberately validates every identifier it interpolates, so an unvalidated
expression channel would need its own grammar/allowlist decision first.

## Decision

### D-1 — Predicate 2 models what SQLite can build inline or evolve in place

The projection grows three constraint kinds, all derived from metadata that
now exists:

- **Foreign keys** — an owning relation (`many-to-one`, `one-to-one`) with a
  declared `joinColumn` emits `FOREIGN KEY ("join") REFERENCES "target"
  ("pk")`. The FK is emitted only when the target table is part of the same
  projection run (an FK to a table the run does not project would not
  reproduce), when the join column is a declared `@column` (a misconfigured
  relation already fails loud at use time), and when the target has a
  primary key. Inverse relations carry no FK on this table; many-to-many has
  no join-table implementation in either backend.
- **Column UNIQUE** — `@column({ unique: true })`, the exact growth AD-78
  D-3 named. Inline `UNIQUE` on the column fragment; never on primary keys
  (implicitly unique).
- **Single-column indexes** — a new `@index(name?)` field decorator;
  `EntityMetadata.indexes` resolves the default `<table>_<column>_idx` name
  and validates it with the same SQL-identifier gate as table and column
  names. Rendered as `CREATE INDEX IF NOT EXISTS "name" ON "table"
  ("column")` — a separate statement, not inline. Composite indexes stay
  hand-written (the snapshot stores `columns: string[]`, so growing the
  decorator later needs no shape change).

CHECK constraints, defaults, and composite indexes remain hand-written
migration SQL and stay in the guide's fidelity section.

### D-2 — One DDL emitter, not two mirrors

`createTableStatements` (fresh-DB auto-init, baseline migrations) now
**delegates to the projection renderer**
(`diffProjections(null, projectEntities(entities)).statements`). Predicate 1
kept a byte-parity spec between two parallel implementations; growing
constraints twice that way is how the mirrors drift. Delegation makes a
fresh database and the first migration build the same schema by
construction. `DrizzleDataSource.init` additionally executes the
`CREATE INDEX IF NOT EXISTS` statements, so a fresh DB gets indexes too.

### D-3 — SQLite's `ALTER TABLE` limits route through the existing unsupported channel

`diffProjections` keeps one shape (statements / description / unsupported /
drops) and applies SQLite's actual rules:

- **`ADD COLUMN` can carry nothing but nullability and a `REFERENCES`
  clause.** A new nullable join column of a _new_ FK renders one composed
  `ADD COLUMN … REFERENCES` statement; a new UNIQUE column, an added PK, and
  — newly, because the old emitter produced SQL SQLite rejects — an added
  NOT NULL column report unsupported. SQLite forbids `ADD COLUMN … NOT
  NULL` without a `DEFAULT`, and the default value is an operator's backfill
  decision, not something the generator may invent. (Predicate 1 emitted
  `ADD COLUMN "b" TEXT NOT NULL`, which fails at apply time; the statement
  was never exercised because the reference app had not added a column.)
- **Existing-column constraint changes report unsupported.** UNIQUE flag
  flips, FK additions on an existing column, FK removals, and FK retargets
  all require a table rebuild — SQLite cannot `ALTER` a constraint. The
  messages name the operation and the rebuild, keeping the
  "hand-written SQL required" contract.
- **Index changes are plain statements.** Added indexes render `CREATE
  INDEX`, removed ones `DROP INDEX`, same-name-different-columns drop and
  recreate. An index holds no data, so index drops are **not** added to the
  destructive `drops` gate — recreating one from metadata is trivial.

### D-4 — Older snapshots upgrade in place; newer ones fail loud

`readSnapshot` accepts predicates `1..SNAPSHOT_PREDICATE` and normalizes an
older document up (columns gain `unique: false`; tables gain empty
`foreignKeys`/`indexes`), so the bump does not force consumers to hand-edit
committed snapshots: the next `db:generate` diffs the upgraded snapshot,
emits a migration for whatever constraints actually appeared, and rewrites
the snapshot to predicate 2. A predicate **above** the current one (or a
non-integer) still fails loud with the regenerate message — the freshness
gate's premise survives. The reference app's committed snapshot regenerates
to predicate 2 with no migration (it declares no constraints).

## Consequences

- **+** Generated migrations now reproduce FKs, UNIQUE, and single-column
  indexes; a fresh database and the first migration are identical by
  construction; `@ndigo/orm` entities are the single schema source for
  everything but CHECK/defaults/composite indexes.
- **+** The predicate bump is non-breaking in practice: committed
  predicate-1 snapshots upgrade in place and the diff carries only real
  growth.
- **−** New public surface on `@ndigo/orm` (`@index`, `ColumnOptions.unique`)
  — DDL-only facts; queries and persistence are untouched, and the in-memory
  backend ignores both (constraints are a SQL concern).
- **−** The added-NOT-NULL and added-UNIQUE routes moving from "emits broken
  SQL" to "reports unsupported" is a behavior change for anyone who had
  accepted those warnings; the acknowledgment flag path is unchanged.
- **−** FK filtering by projection run means an entity list that omits a
  related entity silently drops the FK. Documented; the operator's list is
  the schema scope.

## Revisit trigger

A real need for CHECK constraints (or composite indexes/defaults) — that
growth designs a validated expression channel (grammar, allowlist, and the
metadata shape) and bumps the predicate again, per AD-78 D-3.
