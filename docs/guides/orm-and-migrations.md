# ORM & Migrations

Your database schema changes over time, and each change needs to be versioned, reviewed, and applied safely. Ndigo uses decorator entities as the single schema source, generates versioned migrations from them, and applies them through a journaled runner that tracks what has run.

**Use for:** evolving a database schema with versioned, reviewable migrations.

**Not for:** ad-hoc schema changes in production; always generate and commit migrations. For runtime data changes, use the ORM directly.

Decorator entities are the single schema source; `ndigo db generate` renders migrations, `ndigo db migrate` applies them, and `ndigo db status` reports the journal.

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Declare entities with decorators.
- Use repositories, relations, paging, and the unit of work.
- Keep ordering and limits in SQL instead of sorting in JavaScript.
- Generate and commit a migration snapshot.
- Run, inspect, preview, and boot-apply migrations.
- Know the fidelity ceiling that stays hand-written.
- Add a required column with the two-step recipe and keep entity fixtures stable with a factory helper.

## The lifecycle

```text
@ndigo/orm entities ──► db/schema.json (committed projection)
        │                        │
        │        ndigo db generate (diff vs committed snapshot)
        ▼                        ▼
db/migrations/NNNN-slug.ts ──► ndigo db migrate / migrateOnBoot
                                   │
                                   ▼
                        _ndigo_migrations (journal, forward-only)
```

## 1. The runner (`DrizzleMigrator`)

Migrations are versioned modules, one per file under `db/migrations`:
`<NNNN>-<slug>.ts`, each exporting a `Migration` as its default export.
Versions are positive integers and **unique across all files**; the runner
applies pending ones in ascending order and records each application in the
`_ndigo_migrations` journal. The runner is **forward-fix** — there is no
`down` and no rollback execution: a migration body is author-owned SQL whose
reverse is usually wrong (irreversible data loss) and rarely tested, so
downgrades mean restoring a backup and re-applying. What keeps forward fixes
deliberate instead of blind: a **preview** before anything runs, a
**checksum** that catches a file edited after it applied, and **targeted
apply** that stops a rollout early. `migrate` is idempotent across restarts;
a version that fails is never journaled and retries cleanly.

- **Targeted apply** — `ndigo db migrate --to <version>` (or
  `migrate(migrations, { to })`) applies only pending versions up to the
  target: stage a rollout, verify, continue with an unbounded run. It is
  never a rollback — the runner never deletes journal rows.
- **Checksums** — generated migrations embed
  `sha256(statements.join('\n'))`; a hand-written migration may declare a
  `checksum` (or omit it and stay unverified). The journal records the
  checksum at apply time, and a later run whose declared checksum differs
  **fails before executing anything**: the applied schema may no longer
  match the source. Restore from backup, or resolve the journal row by hand
  when the change is intentional — there is no escape flag.
- **Preview** — `ndigo db migrate --dry-run` (or `migrator.plan()`) lists
  the pending migrations with their declared statements and the applied
  versions it would skip, without executing anything. A migration without a
  declared statement list is shown as "code body — not previewable".
- **The lease** — a run that has pending migrations holds
  `_ndigo_migration_locks`, a single-row lease with an expiry (an already
  up-to-date database skips the lease entirely). A crashed holder's lease
  simply expires and the next acquirer takes over; the lease is renewed after
  every applied migration so a long migration cannot be stolen mid-run. On
  contention with a live holder:
    - `migrate()` fails loud with the holder id by default;
    - `lockWaitMs` waits for the sibling to release (or its lease to expire)
      before claiming the lease — use it for concurrent boots;
    - `skipIfLocked: true` resolves without applying anything (the holder is
      applying the same pending migrations).
      The release retries transient `SQLITE_BUSY` with an event-loop-yielding
      pause, so a busy release does not strand the lease for its full TTL and a
      release error never hides the migration failure. `migrator.lockStatus()`
      inspects the current row (`{ holder, expiresAt, expired }`, or `null`), and
      `migrator.releaseStaleLock()` clears an expired row through a supported API
      (never a live lease) instead of direct `_ndigo_migration_locks` SQL.

```ts
// db/migrations/0001-create-table-notes.ts — scaffold with `ndigo db new`
import type { Migration } from '@ndigo/orm-drizzle';

const migration: Migration = {
    version: 1,
    description: 'create table "notes"',
    up: (ctx) =>
        ctx.batch([
            `CREATE TABLE IF NOT EXISTS "notes" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "title" TEXT NOT NULL
)`,
        ]),
};

export default migration;
```

The CLI runs the app's **own** `db:migrate` script (`"db:migrate": "tsx
src/migrate.ts"`) — the runner assembly (data source + migrations dir)
belongs to the application. Hand-written SQL migrations stay first-class:
the same directory holds generated and authored files, versions unique
across both.

## 2. Generation (`ndigo db generate`)

`ndigo db generate` renders the next migration from your entities — the
**committed snapshot** is the diff base, so:

- a clean tree generates nothing (`no schema changes`);
- renaming/adding/dropping **columns or tables** emits the matching
  `ALTER`/`CREATE`/`DROP` statements as a new versioned file;
- declared constraints emit their DDL too: `@column({ unique: true })`
  rides the column fragment, `@index()` renders `CREATE INDEX` (and a
  removal `DROP INDEX`), and a new owning relation whose join column is
  itself new rides one composed `ADD COLUMN … REFERENCES …` statement;
- the snapshot (`db/schema.json`) is rewritten on every run — regeneration
  is byte-identical, which is what the root `pnpm db:schema:check` gate
  asserts in CI.

The generator lives in the app (entities and snapshot path are app-owned):

```jsonc
// package.json
{
    "scripts": {
        "db:generate": "tsx src/db-generate.ts", // runs `ndigo db generate`
    },
}
```

```ts
// src/db-generate.ts — the reference shape
const projection = projectEntities(ENTITIES); // your @entity classes
const delta = diffProjections(await loadSnapshot(), projection);
// 1. gate drops/unsupported changes (throw before any write)
// 2. write db/migrations/<NNNN>-<slug>.ts when statements exist
// 3. rewrite db/schema.json — only after the gates pass
```

### The fidelity ceiling

The projection models what the metadata expresses and SQLite can build
inline or evolve in place — column name, SQLite storage type, primary
key/generated, nullability, `@column({ unique: true })`, the foreign key an
owning relation implies (`FOREIGN KEY ("join") REFERENCES "target" ("pk")`,
emitted when the target entity is in the same projection run), and
single-column `@index` definitions (default name `<table>_<column>_idx`).
Everything else stays **hand-written migration SQL**:

- defaults, CHECK constraints, and composite indexes are not expressed by
  `@ndigo/orm` metadata today;
- a column **type/nullability/PK/generated/UNIQUE change** is unsupported
  (it needs a table rebuild) — write it by hand;
- foreign keys **added on an existing column, removed, or retargeted** are
  unsupported — SQLite cannot `ALTER` a constraint, so the rebuild is
  hand-written;
- an added **NOT NULL** or **UNIQUE** column is unsupported: SQLite forbids
  `ADD COLUMN … NOT NULL` without a `DEFAULT` (the backfill value is an
  operator decision) and forbids `UNIQUE` on an added column. The error names
  the column and table and points at the two-step recipe below. A new nullable
  column of a new relation rides one composed
  `ADD COLUMN … REFERENCES …` statement instead;
- index drops are emitted as `DROP INDEX` but never enter the destructive
  gate — an index holds no data;
- the snapshot format carries a `predicate` version; growing the metadata
  later bumps it so committed snapshots fail the freshness check instead of
  silently diverging. Older committed snapshots (predicate 1) upgrade in
  place, so a predicate bump only generates what actually appeared.

`db generate` **fails loud instead of emitting what the operator has not
reviewed**; the patterns below exit non-zero with the offending statements
on stderr until acknowledged (REV-002/REV-006):

- **destructive drops** (dropped columns, dropped tables) — an entity
  rename would otherwise render `DROP TABLE IF EXISTS` into a migration
  unseen; re-run with `NDIGO_DB_ACCEPT_DROPS=true` after reviewing;
- **unexpressible changes** — reported as unsupported; the snapshot still
  advances (the entities are the source of truth), so without the
  acknowledgment a hand-written migration could be forgotten while the
  freshness gate stays silent; re-run with `NDIGO_DB_ACCEPT_UNSUPPORTED=true`.

Both flags follow the repo's env-flag convention (`present`/`true`/`1`
enables, `false`/`0`/`''` does not) and are read from the environment.

A refused `ndigo db generate` exits non-zero **before any write**: neither a
migration file nor `db/schema.json` is touched, so the committed snapshot
stays byte-identical and the run can be retried after resolving or
acknowledging the delta. Never hand-edit the snapshot to get past a refusal.

### Adding a required column (two-step recipe)

SQLite cannot add a `NOT NULL` column without a `DEFAULT` and cannot tighten
nullability in place; the generator refuses instead of inventing a backfill
value. Add a required column as three committed migrations:

1. **Add it nullable.** Declare the field with `nullable: true`, then run
   `ndigo db generate` and `ndigo db migrate`:

    ```ts
    @column({ name: 'summary', type: 'text', nullable: true })
    summary!: string | null;
    ```

2. **Backfill existing rows.** Run `ndigo db new backfill-note-summary`, fill
   the column in the migration body (e.g.
   `UPDATE "notes" SET "summary" = '' WHERE "summary" IS NULL`), then apply
   with `ndigo db migrate`.

3. **Rebuild the table as `NOT NULL`.** Remove `nullable: true` from the
   entity: `ndigo db generate` refuses, names the column and the two-step
   option, and writes nothing. Run `ndigo db new rebuild-note-summary-not-null`,
   hand-write the table rebuild (new table with `NOT NULL`, copy rows, drop
   old, rename, recreate indexes), apply with `ndigo db migrate`, then advance
   the snapshot with `NDIGO_DB_ACCEPT_UNSUPPORTED=true ndigo db generate`.

### Foreign-key enforcement

`FOREIGN KEY … REFERENCES …` in the DDL is not enforcement by itself: SQLite
(and libSQL) checks foreign keys only when `PRAGMA foreign_keys = ON` is set
**per connection**. The pinned driver, `@libsql/client` 0.18.0 (used by
`DrizzleDataSource`), enables it on every connection it opens, so with the
default data source:

- an insert whose foreign-key column names a missing row fails with
  `SQLITE_CONSTRAINT: FOREIGN KEY constraint failed`;
- deleting a row another table still references fails the same way, unless
  the constraint declares `ON DELETE` behavior.

A custom driver, a pooled connection that does not inherit the pragma, or an
explicit `PRAGMA foreign_keys = OFF` silently accepts orphans again. Check the
live connection with `PRAGMA foreign_keys` (expect `1`); keep it enabled
outside a transaction, since the pragma is a no-op inside one. For a
hand-written table rebuild, follow SQLite's recipe: turn it off around the
rebuild, then re-enable it and run `PRAGMA foreign_key_check` before trusting
the result.

### Connection options and the connection pool

`DrizzleDataSource` and every libSQL store/driver (`LibSQLJobStore`,
`LibSQLOutboxStore`, `LibSQLQueueMessageStore`, `LibSQLSessionStore`,
`LibSQLLockDriver`, `LibSQLRateLimiter`, `LibSQLPendingAuthorizationStore`,
`LibSQLRefreshTokenStore`, `LibSQLOIDCRefreshTokenVault`) accept the shared
`LibSQLConnectionOptions`:

| Option                  | Meaning                                                                                                                                                                                                              |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url` / `authToken`     | libSQL URL (`file:`, `:memory:`, remote) and auth token.                                                                                                                                                             |
| `timeout`               | Native busy timeout (ms) for local `file:` databases. libSQL applies it to **every** connection in its pool, including connections opened later for transactions. Default `0` (fail immediately with `SQLITE_BUSY`). |
| `concurrency`           | Connection-pool cap (libSQL default `20`; `0` disables the cap). Also the concurrent-request limit. Lower it for embedded deployments sharing one file.                                                              |
| `client` / `ownsClient` | (`DrizzleDataSource` and stores) hand in a pre-built `@libsql/client` instead of creating one; borrowed by default, `ownsClient: true` transfers ownership so teardown closes it.                                    |

libSQL opens a pool of up to 20 connections for a `file:` URL and evaluates
`PRAGMA` statements **per connection** — a pragma issued on one connection is
not seen by connections opened later. The native `timeout` option is the
supported per-pool way to configure the busy timeout; there is no need to open
20 parallel connections and run `PRAGMA busy_timeout` on each. Keep `timeout`
small (0–100 ms): the native wait is synchronous and blocks the Node event
loop. The stores retry `SQLITE_BUSY` in JavaScript with an event-loop-yielding
pause (`busyRetry`).

```ts
// One option applies the busy timeout to every pooled connection, and caps the pool.
const dataSource = new DrizzleDataSource({
    url: 'file:./data/app.db',
    timeout: 100,
    concurrency: 4,
});

const jobs = new LibSQLJobStore({ url: 'file:./data/app.db', timeout: 100, concurrency: 4 });
```

## 3. Running migrations at boot (`migrations.runOnBoot`)

`@ndigo/orm-drizzle` exports `migrateOnBoot({ dataSource, dir })`: loads the
file migrations and applies pending ones through the journaled runner,
**throwing on failure** — a boot that would serve against a stale schema
stops instead.

The reference app opts in via its config file (dotted config keys ride
config files — env names must be identifier-safe, since package-manager
runners drop dotted variables):

```jsonc
// [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)/config/application.json
{
    "migrations": {
        "runOnBoot": true,
    },
}
```

```ts
// src/index.ts — before the server starts
const migrationsConfig = context.getValue(MIGRATIONS_CONFIG);
if (migrationsConfig.runOnBoot) {
    await migrateOnBoot({
        dataSource: getDrizzleDataSource(),
        dir: fileURLToPath(new URL(`../${migrationsConfig.dir}`, import.meta.url)),
    });
}
```

One runner at a time is now **enforced, not convention**: every run with
pending migrations holds the SQLite-native lease (§1), and already-current
databases skip the lease. Concurrent boots both succeed — the first caller
migrates, the sibling waits out the lease (default wait:
`lockTTLMs + 15 s`, e.g. 75 s) and re-reads the journal for a no-op. Pass
`lockWaitMs: 0` to fail fast on contention, `skipIfLocked: true` to resolve
without migrating while a sibling holds the lease, or raise `lockWaitMs` for
long migration runs:

```ts
await migrateOnBoot({
    dataSource: getDrizzleDataSource(),
    dir: fileURLToPath(new URL(`../${migrationsConfig.dir}`, import.meta.url)),
    lockWaitMs: 120_000, // raise for long migration runs; 0 = fail fast
});
```

## 4. The `ndigo db` surface

| Command                            | Runs                                             | Owner                       |
| :--------------------------------- | :----------------------------------------------- | :-------------------------- |
| `ndigo db new [dir] [slug]`        | scaffolds `<NNNN>-<slug>.ts` at the next version | CLI (`db/migrations` probe) |
| `ndigo db generate [dir]`          | the app's `scripts.db:generate`                  | app (entities + snapshot)   |
| `ndigo db migrate [dir]`           | the app's `scripts.db:migrate` (journaled apply) | app (data source + dir)     |
| `ndigo db migrate --dry-run [dir]` | the app's script in preview mode (nothing runs)  | app (data source + dir)     |
| `ndigo db migrate --to N [dir]`    | the app's script, targeted forward apply         | app (data source + dir)     |
| `ndigo db status [dir]`            | the app's `scripts.db:status` (journal readback) | app (data source + dir)     |

## 5. Repositories, ordering, and pages

Repositories are the data-access boundary: `DrizzleRepository<Incident, number>`
wraps one entity class over the Drizzle entity manager, and the persistence
capability wires one per aggregate. `findById`, `save`, and `findAll` cover
single-row access and small tables.

Ordering belongs in SQL. `findAll()` returns rows in an unspecified order, and
sorting its result in application code loads the whole table into memory before
every list response. `findPage` pushes `ORDER BY` and `LIMIT` into the query
and returns the totals:

```ts
import type { Incident } from './incident';
import type { DrizzleRepository } from '@ndigo/orm-drizzle';

/** Lists the newest incidents, ordered and limited in SQL. */
async function newest(repository: DrizzleRepository<Incident, number>, limit: number): Promise<Incident[]> {
    const page = await repository.findPage({
        page: 1,
        size: limit,
        sort: [
            { property: 'startedAt', direction: 'desc' },
            { property: 'id', direction: 'desc' },
        ],
    });
    return page.content;
}
```

- `sort` names declared entity fields (`@column`/`@primaryColumn`); unknown
  properties fail before any SQL runs and directions are validated, so a
  request can never inject SQL through them.
- The returned `Page` carries `totalElements` and `totalPages`; a bounded list
  endpoint is `findPage` with `page: 1` and the limit as `size`.
- `where` filters before ordering, slicing, and totals. JSON columns use
  `jsonArrayContains`; every non-JSON column supports scalar operators
  (`eq`, `ne`, `isNull`, `isNotNull`, `in`, `notIn`, `contains`, `like`), so
  `{ property: 'archivedAt', operator: 'isNull' }` keeps archived rows out of
  the page in SQL (see below). Nested `{ operator: 'or' | 'and', predicates:
  [...] }` groups combine predicates beyond the top-level AND.

Scalar filters with SQL ordering can also use a **derived query**: declare the method
on a `DrizzleDerivedQueryRepository` subclass and delegate the parsed name.
The grammar covers `findBy<Property>`, `…And<Property>`,
`OrderBy<Property>[Asc|Desc]`, and a trailing `First`/`Top<N>` limit:

```ts
import type { Comment } from './comment';
import type { Incident } from './incident';
import { DrizzleDerivedQueryRepository } from '@ndigo/orm-drizzle';

class IncidentRepository extends DrizzleDerivedQueryRepository<Incident, number> {
    findByStatusOrderByStartedAtDesc(status: string): Promise<Incident[]> {
        return this.derive('findByStatusOrderByStartedAtDesc', [status]);
    }
}

class CommentRepository extends DrizzleDerivedQueryRepository<Comment, number> {
    // Scalar FK filter + ordering in one SQL statement.
    byIncident(incidentId: number): Promise<Comment[]> {
        return this.derive('findByIncidentIdOrderByIdAsc', [incidentId]);
    }
}
```

Every property named in the method is a declared entity column and every value
is bound, so the SQL is allowlisted and parameterized; `derive` returns all
matches, so add `Top<N>` when the result needs a bound.

Choose by what the read needs:

| Read needs                                                                | Use                        |
| :------------------------------------------------------------------------ | :------------------------- |
| Paging (`totalElements`/`totalPages`), sorting, or a JSON-array predicate | `findPage`                 |
| Scalar equality (FK, status, …) with `ORDER BY`/`LIMIT`                   | a derived query (`derive`) |

- JSON array columns filter in SQL through `where` on `findPage`. Declare the
  column with `type: 'json'` and use a `jsonArrayContains` predicate; the
  predicate runs before ordering, slicing, and totals, so a matching row
  anywhere in the table is returned even beyond the first page. Target fields
  must be declared `json` columns and operands must be JSON scalars (string,
  finite number, boolean, or `null`); unknown fields, other column families,
  and non-scalar values fail loud before any SQL runs.
- Scalar columns filter in the same `where` with `eq`, `ne`, `isNull`,
  `isNotNull`, `in`, `notIn`, `contains`, and `like` (`eq`/`ne` with `null`
  mean `IS NULL`/`IS NOT NULL`; `in`/`notIn` need a non-empty list of
  non-null scalars). This is how an optional `archivedAt` column is excluded
  **in SQL** before paging:

```ts
import type { Incident } from './incident';
import type { DrizzleRepository } from '@ndigo/orm-drizzle';

async function activeIncidents(repository: DrizzleRepository<Incident, number>) {
    return repository.findPage({
        page: 1,
        size: 20,
        sort: [{ property: 'id', direction: 'desc' }],
        where: [
            { property: 'archivedAt', operator: 'isNull' },
            { property: 'status', operator: 'in', value: ['open', 'triaged'] },
        ],
    });
}
```

- **Text search**: `contains` matches a literal substring anywhere in the column
  (`%` and `_` in the operand are escaped); `like` takes an SQL LIKE pattern
  (`%` any sequence, `_` one character, `\` escapes the next character). Both
  follow SQLite's default `LIKE`: **case-insensitive for ASCII letters only**,
  and `NULL` never matches. Combine several columns with an `or` group:

```ts
async function searchIncidents(repository: DrizzleRepository<Incident, number>, term: string) {
    return repository.findPage({
        page: 1,
        size: 20,
        sort: [{ property: 'id', direction: 'desc' }],
        where: [
            { property: 'archivedAt', operator: 'isNull' },
            {
                operator: 'or',
                predicates: [
                    { property: 'title', operator: 'contains', value: term },
                    { property: 'service', operator: 'contains', value: term },
                    { property: 'owner', operator: 'contains', value: term },
                    { property: 'tags', operator: 'jsonArrayContains', value: term },
                ],
            },
        ],
    });
}
```

The whole tree is validated before SQL runs (unknown properties, wrong column
family, unsupported operator, invalid operand), and totals are computed over the
matching rows.

- **Raw SQL seam**: `repository.query(sql, params)` executes parameterized SQL
  and maps each row onto the entity class through the same column codecs
  (dates to `Date`, `json` columns parsed). Use it for things the predicate
  model cannot express; it returns rows only — no totals or limit wrapping:

```ts
const rows = await repository.query('SELECT * FROM "incidents" WHERE "owner" = ? ORDER BY "id" LIMIT ?', ['ada', 10]);
```

- A derived query with a `null` argument compiles to `IS NULL`:
  `findByArchivedAt(null)`.

### Derived fields in JSON responses

A computed getter marked `@derived()` appears in `JSONView` output without a
hand-written `toJSON()` (the decorator defines it as an own enumerable getter
on every instance, which `JSON.stringify` serializes). It is never persisted
and never listed as a column; `getEntityMetadata(Entity).derivedFields` names
them.

```ts
import { column, derived, entity } from '@ndigo/orm';

@entity('incidents')
class Incident {
    @column({ type: 'datetime', nullable: true })
    archivedAt: Date | null = null;

    @derived()
    get archived(): boolean {
        return this.archivedAt !== null;
    }
}
```

A nullable column needs an explicit value on new entities and in typed fixtures
(`archivedAt: Date | null = null`); `insertSchemaForEntity` already makes it
optional for request bodies.

Anti-pattern: `const rows = await repository.findAll(); rows.sort(…)`. It
works in development and then scans the table on every request — reach for
`findPage` (or a derived query) the first time ordering is needed. The same
applies to `findAll().filter(…)` for a scalar filter: the derived query keeps
both the filter and the order in SQL.

## 6. Reference consumer

[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) is the working example: `db/migrations/0001-…ts` and
`db/schema.json` are committed, `ndigo db generate` at HEAD is a no-op (and
`pnpm db:schema:check` in CI says so), `db migrate` applies to the same
`file:`-backed store the Drizzle routes read (`NDIGO_DB_URL` override), and
boot applies pending migrations before serving when `migrations.runOnBoot`
is enabled.

The data source's parent directory is created on demand
(`ensureDbDir` — libSQL fails CANTOPEN when it is missing); the store itself
(`apps/*/data/`) is gitignored.

## 7. Seeding and fixtures

Seed data is application code, not a framework feature. Use the same Drizzle
client the app and migrations use, and keep seeds idempotent:

```ts
import { getDrizzleDataSource } from './data-source';

export async function seed(): Promise<void> {
    const db = getDrizzleDataSource();
    await db.insert(users).values({ email: 'admin@example.com' }).onConflictDoNothing();
}
```

- Run seeds only in dev/test profiles (`NDIGO_PROFILES_ACTIVE=dev`); guard
  production with an explicit `--seed` flag or a separate script.
- Reset a dev database by deleting the `file:` store and re-running
  `ndigo db migrate` followed by the seed script.
- Do not seed through migrations; migrations own schema, seeds own data.

### Entity fixture factories

Entities are plain classes, so adding a column breaks every test that builds
one by hand with a full `Object.assign(new Note(), { ... })` literal. Keep a
factory per entity in test code with safe defaults, and let each test override
only the fields it asserts:

```ts
import { Note } from '../src/note.entity';

function buildNote(overrides: Partial<Note> = {}): Note {
    return Object.assign(
        new Note(),
        { id: 1, title: 'Test note', body: '', createdAt: '2026-01-01T00:00:00.000Z' },
        overrides
    );
}
```

Adding a column updates the factory once instead of every fixture, and tests
stay stable (`buildNote({ title: 'Draft' })`) as unrelated fields appear.

## See also

runner contract (versions, journal, D-2 atomicity, D-3 DDL sharing).
migrations, the committed snapshot, generation, `migrateOnBoot`.
surface.

- [Environment & Configuration](environment-configuration.md) — property sources and config
  files (the dotted-key carrier for `migrations.*`).
