/**
 * Versioned schema migrations for Drizzle data sources: applies
 * code-composed `Migration[]` in ascending version order, journaled in
 * `_ndigo_migrations`, guarded by a SQLite-native lease lock, and verified
 * against declared checksums. Applied outside any explicit transaction (see
 * {@link Migration.up} for the `batch()` constraint).
 */
import { randomUUID } from 'node:crypto';
import type { InValue } from '@libsql/client';
import { compareBy, numberComparator, IllegalStateError } from '@ndigo/core';

import { DrizzleDataSource } from './drizzle-data-source';

/**
 * A single versioned schema change. Versions are unique positive integers;
 * the runner applies them in ascending order regardless of input order.
 * `up` runs outside any explicit transaction. SQLite itself supports
 * transactional DDL, but a migration body may use `ctx.batch(...)`, and
 * libSQL runs a batch in its own implicit transaction: with an explicit
 * transaction open, that nested batch fails ("cannot start a transaction
 * within a transaction") and takes the outer transaction down with it.
 * Statements are therefore atomic individually — a single `execute`
 * autocommits, a `batch` is atomic as a group. A failing `up` leaves no
 * journal row, so the migration is retried on the next run; author
 * idempotent DDL (`IF NOT EXISTS` style) or restore from backup when a
 * migration fails partway. There is no `down`: the runner is forward-fix
 * only — reverse SQL for an author-owned body is usually wrong (irreversible
 * data loss) and rarely tested, so downgrade is restore-from-backup and the
 * checksum + preview below are what keep forward fixes deliberate.
 *
 * @example
 * ```ts
 * const value = {} as Migration;
 * ```
 */
export interface Migration {
    /** Unique positive version. */
    version: number;
    /** Human-readable summary recorded in the journal. */
    description: string;
    /**
     * The migration body's semantic identity — a hex SHA-256 over the
     * statement text (generated migrations embed exactly
     * `sha256(statements.join('\n'))`; a hand-written migration may declare
     * its own). Recorded in the journal at apply time and verified on every
     * later run: a checksum that changed after the migration applied is
     * drift, and the runner fails before executing anything. Omitting the
     * checksum skips verification for that migration.
     */
    checksum?: string;
    /**
     * The declared statement list, for preview. Generated migrations embed
     * theirs; a code-composed body may list what it will run. A migration
     * without one is listed as not previewable by
     * {@link DrizzleMigrator.plan}.
     */
    statements?: readonly string[];
    /** Applies the change; throw to roll it back. Return value is ignored. */
    up: (context: MigrationContext) => void | Promise<unknown>;
}

/**
 * The SQL surface available to a migration, backed by the data source's
 * libSQL client.
 *
 * @example
 * ```ts
 * const value = {} as MigrationContext;
 * ```
 */
export interface MigrationContext {
    /** Executes a single statement (DDL or DML) with optional positional args. @param sql - The SQL. @param args - Positional arguments. */
    execute(sql: string, args?: unknown[]): Promise<unknown>;
    /** Executes multiple statements in one round trip (schema DDL batches). @param statements - The statements. */
    batch(statements: string[]): Promise<unknown>;
}

/**
 * Whether a migration version is recorded in the journal as `applied` or still
 * `pending`.
 *
 * @example
 * ```ts
 * type _Alias = MigrationState;
 * ```
 */
export type MigrationState = 'applied' | 'pending';

/**
 * One row of migration state as reported by the migrator: the version, its
 * description, whether the journal records it as applied, and — when it is —
 * the ISO-8601 timestamp recorded at apply time.
 *
 * @example
 * ```ts
 * const value = {} as MigrationStatus;
 * ```
 */
export interface MigrationStatus {
    /** The migration version. */
    version: number;
    /** The migration description. */
    description: string;
    /** Whether the journal records this version as applied. */
    state: MigrationState;
    /** ISO-8601 timestamp recorded at apply time; present when `applied`. */
    appliedAt?: string;
}

/**
 * Options for {@link DrizzleMigrator.migrate} and
 * {@link DrizzleMigrator.plan}.
 *
 * @example
 * ```ts
 * const options: MigrateOptions = { to: 7 };
 * ```
 */
export interface MigrateOptions {
    /**
     * Targeted **forward** apply: only pending versions ≤ `to` run. The
     * journal is never rolled back — `to` stages a rollout (apply part of the
     * history, verify, continue), it does not downgrade; downgrade is
     * restore-from-backup.
     */
    to?: number;
    /**
     * The migration lock's lease duration in milliseconds (default 60 000,
     * positive integer). The lease is renewed around every applied migration;
     * a crashed holder's lease simply expires and the next acquirer takes
     * over. Set it above the longest single migration, or a migration that
     * outlives the lease can be retried by a second runner.
     */
    lockTTLMs?: number;
}

/**
 * One pending migration as preview reports it: the version, description, and
 * the declared statement list when the migration carries one.
 *
 * @example
 * ```ts
 * const value = {} as MigrationPlanEntry;
 * ```
 */
export interface MigrationPlanEntry {
    /** The migration version. */
    version: number;
    /** The migration description. */
    description: string;
    /** The declared statements; `undefined` when the body is code without a declared list. */
    statements?: readonly string[];
}

/**
 * What a following `migrate()` would do — the dry-run result for operator
 * review before anything executes.
 *
 * @example
 * ```ts
 * const value = {} as MigrationPlan;
 * ```
 */
export interface MigrationPlan {
    /** The migrations that would apply, in version order, filtered by `to` when given. */
    pending: MigrationPlanEntry[];
    /** The versions (of the given history) that would be skipped as applied. */
    applied: number[];
}

const JOURNAL_TABLE = '_ndigo_migrations';

const JOURNAL_DDL = `CREATE TABLE IF NOT EXISTS "${JOURNAL_TABLE}" (
  version INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  checksum TEXT
)`;

const LOCK_TABLE = '_ndigo_migration_locks';

const LOCK_DDL = `CREATE TABLE IF NOT EXISTS "${LOCK_TABLE}" (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  holder TEXT NOT NULL,
  expires_at TEXT NOT NULL
)`;

/** The default lease duration for the migration lock. */
const DEFAULT_LOCK_TTL_MS = 60_000;

/**
 * Journaled, forward-only schema migration runner.
 *
 * `migrate()` applies every pending migration in ascending version order
 * (optionally only up to `to`) and journals each application in
 * `_ndigo_migrations`; `status()` reports applied/pending over a migration
 * list; `plan()` previews a run without executing anything. Runs are
 * idempotent: versions already present in the journal are skipped, and a
 * migration whose declared checksum no longer matches the recorded one fails
 * the run before any SQL executes.
 *
 * Runs hold a SQLite-native lease (`_ndigo_migration_locks`, one row,
 * expiry-compared — atomic under SQLite's single-writer): a second concurrent
 * migrator fails loud with the holder id instead of racing the same
 * migration, and a crashed holder's lease simply expires, so the next acquirer
 * takes over. The lease is renewed around every applied migration, so it
 * stays held while a run makes progress; a single migration that outlives the
 * lease TTL can still be retaken, so `lockTTLMs` must exceed the longest one.
 *
 * @example
 * ```ts
 * import { DrizzleDataSource, DrizzleMigrator, type Migration } from '@ndigo/orm-drizzle';
 *
 * const migrations: Migration[] = [
 *     { version: 1, description: 'create users', up: (ctx) => ctx.execute('CREATE TABLE "users" ("id" INTEGER PRIMARY KEY)') },
 * ];
 * const migrator = new DrizzleMigrator(new DrizzleDataSource());
 * await migrator.migrate(migrations);
 * console.log((await migrator.status(migrations))[0].state); // 'applied'
 * ```
 */
export class DrizzleMigrator {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>] "` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DrizzleMigrator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DrizzleMigrator]"
     */
    get [Symbol.toStringTag](): string {
        return 'DrizzleMigrator';
    }

    readonly #dataSource: DrizzleDataSource;

    /**
     * @param dataSource - The data source whose connection the migrations
     *   and journal use. Targets local/file/memory SQLite. Do not call
     *   `migrate` from inside an open transaction on the same connection.
     */
    constructor(dataSource: DrizzleDataSource) {
        this.#dataSource = dataSource;
    }

    /**
     * Applies the pending migrations in ascending version order.
     *
     * The run holds the migration lease for its duration; concurrent runners
     * on the same data source fail loud instead of racing. Declared
     * checksums are verified against the journal before anything executes.
     *
     * @param migrations - The full migration history; input order is
     *   irrelevant. Duplicate or invalid versions fail loud before any SQL
     *   runs.
     * @param options - Targeted apply (`to`) and the lock lease duration.
     * @returns A promise that resolves once the selected pending migrations
     *   apply.
     */
    async migrate(migrations: Migration[], options: MigrateOptions = {}): Promise<void> {
        const ordered = orderedMigrations(migrations);
        const target = validateTo(options.to);
        await this.#dataSource.client.execute(LOCK_DDL);

        const holder = `${process.pid}:${randomUUID()}`;
        const ttlMs = validateLockTTL(options.lockTTLMs) ?? DEFAULT_LOCK_TTL_MS;
        await this.#acquireLease(holder, ttlMs);
        try {
            // The journal upgrade writes (ALTER TABLE on an old journal) and
            // the applied-set read happen under the lease, so two first
            // runners cannot race the checksum column or the version set.
            await this.#ensureJournal();
            await this.#verifyChecksums(ordered);
            const applied = await this.#appliedVersions();
            for (const migration of ordered) {
                if (target !== undefined && migration.version > target) {
                    break; // ascending order: nothing later can be ≤ target
                }
                if (applied.has(migration.version)) {
                    continue;
                }
                // The lease is renewed before and after each migration: the
                // renewal before extends it over the migration about to run,
                // and the one after reports a takeover that happened during.
                // oxlint-disable-next-line no-await-in-loop -- the lease renews around the migration it covers; ordering is the point.
                await this.#renewLease(holder, ttlMs);
                // oxlint-disable-next-line no-await-in-loop -- migrations apply in ascending order and share schema state; parallel application would race.
                await this.#apply(migration);
                // oxlint-disable-next-line no-await-in-loop -- the lease renews around the migration it covers; ordering is the point.
                await this.#renewLease(holder, ttlMs);
            }
        } finally {
            await this.#releaseLease(holder);
        }
    }

    /**
     * Previews a run without executing anything: the pending migrations a
     * following `migrate(options)` would apply (in order, with their declared
     * statements when available) and the versions it would skip. Journal
     * tables are ensured (idempotent), so the preview reads real state.
     *
     * @param migrations - The full migration history.
     * @param options - The same targeting `migrate` takes.
     * @returns The preview.
     */
    async plan(migrations: Migration[], options: MigrateOptions = {}): Promise<MigrationPlan> {
        const ordered = orderedMigrations(migrations);
        const target = validateTo(options.to);
        await this.#ensureJournal();
        // A preview must surface the failure the real run would hit: a
        // drifted checksum rejects here exactly as it would in migrate().
        await this.#verifyChecksums(ordered);

        const appliedVersions = await this.#appliedVersions();
        const pending = ordered
            .filter((migration) => !appliedVersions.has(migration.version))
            .filter((migration) => target === undefined || migration.version <= target)
            .map((migration) => ({
                version: migration.version,
                description: migration.description,
                statements: migration.statements,
            }));
        const applied = ordered
            .filter((migration) => appliedVersions.has(migration.version))
            .map((migration) => migration.version);
        return { pending, applied };
    }

    /**
     * Reports the applied/pending state of each migration, with the apply
     * timestamp when recorded. Ensures the journal exists.
     *
     * @param migrations - The full migration history.
     * @returns The status of every migration.
     */
    async status(migrations: Migration[]): Promise<MigrationStatus[]> {
        const ordered = orderedMigrations(migrations);
        await this.#ensureJournal();

        const rows = await this.#dataSource.client.execute(
            `SELECT version, applied_at FROM "${JOURNAL_TABLE}" ORDER BY version`
        );
        const appliedAtByVersion = new Map<number, string>();
        for (const row of rows.rows as Record<string, unknown>[]) {
            appliedAtByVersion.set(row.version as number, row.applied_at as string);
        }

        return ordered.map((migration) => {
            const appliedAt = appliedAtByVersion.get(migration.version);
            return {
                version: migration.version,
                description: migration.description,
                state: appliedAt === undefined ? 'pending' : 'applied',
                appliedAt,
            };
        });
    }

    /**
     * Ensures the journal table exists and carries the `checksum` column —
     * journals created before checksums self-migrate with an `ALTER TABLE`,
     * so an existing deployment upgrades in place.
     */
    async #ensureJournal(): Promise<void> {
        await this.#dataSource.client.execute(JOURNAL_DDL);
        const columns = await this.#dataSource.client.execute(`PRAGMA table_info("${JOURNAL_TABLE}")`);
        const names = new Set((columns.rows as Record<string, unknown>[]).map((row) => row.name as string));
        if (names.has('checksum')) {
            return;
        }
        try {
            // A nullable added column needs no default — the recorded rows
            // simply predate checksums and stay unverified.
            await this.#dataSource.client.execute(`ALTER TABLE "${JOURNAL_TABLE}" ADD COLUMN checksum TEXT`);
        } catch (error) {
            // Two runners upgrading one old journal can race this ALTER: the
            // loser sees a duplicate-column error, which is the end state it
            // wanted. Rethrow only when the column is genuinely still absent.
            const after = await this.#dataSource.client.execute(`PRAGMA table_info("${JOURNAL_TABLE}")`);
            const afterNames = new Set((after.rows as Record<string, unknown>[]).map((row) => row.name as string));
            if (!afterNames.has('checksum')) {
                throw error;
            }
        }
    }

    async #appliedVersions(): Promise<Set<number>> {
        const rows = await this.#dataSource.client.execute(`SELECT version FROM "${JOURNAL_TABLE}"`);
        return new Set((rows.rows as Record<string, unknown>[]).map((row) => row.version as number));
    }

    /**
     * Fails loud when an applied migration's declared checksum no longer
     * matches the recorded one. Runs before any pending SQL: the applied
     * schema may not match the migration source, so applying more on top
     * would compound the drift.
     *
     * @param ordered - The migrations, in apply order.
     */
    async #verifyChecksums(ordered: Migration[]): Promise<void> {
        const rows = await this.#dataSource.client.execute(
            `SELECT version, checksum FROM "${JOURNAL_TABLE}" WHERE checksum IS NOT NULL`
        );
        const recorded = new Map<number, string>();
        for (const row of rows.rows as Record<string, unknown>[]) {
            recorded.set(row.version as number, row.checksum as string);
        }
        for (const migration of ordered) {
            const appliedChecksum = recorded.get(migration.version);
            if (
                appliedChecksum !== undefined &&
                migration.checksum !== undefined &&
                migration.checksum !== appliedChecksum
            ) {
                throw new IllegalStateError(
                    `DrizzleMigrator: checksum drift on migration ${migration.version} — the journal recorded ` +
                        `${appliedChecksum}, the current source declares ${migration.checksum}. The applied schema ` +
                        'may no longer match the migration body: restore from backup, or resolve the journal row ' +
                        'by hand if the change is intentional, then run again.'
                );
            }
        }
    }

    async #apply(migration: Migration): Promise<void> {
        const context: MigrationContext = {
            execute: (sql, args) => this.#dataSource.client.execute(sql, args as InValue[]),
            batch: (statements) => this.#dataSource.client.batch(statements.map((sql) => ({ sql }))),
        };

        await migration.up(context);

        // Migration bodies cannot be wrapped in an explicit transaction: a
        // body using `ctx.batch(...)` would nest libSQL's implicit batch
        // transaction and fail ("cannot start a transaction within a
        // transaction"), which rolls the outer transaction back. Atomicity
        // is per statement (`execute` autocommit) or per batch. The journal
        // insert is therefore standalone (single-statement autocommit) and
        // lands only after `up` returns: a failed migration leaves no
        // journal row and is retried.
        await this.#dataSource.client.execute(
            `INSERT INTO "${JOURNAL_TABLE}" (version, description, applied_at, checksum) VALUES (?, ?, ?, ?)`,
            [
                migration.version,
                migration.description,
                new Date().toISOString(),
                migration.checksum ?? null,
            ] as InValue[]
        );
    }

    /**
     * Takes the migration lease, or fails loud when another holder owns it.
     * The expired-lease clear and the insert are separate autocommit
     * statements, but the insert itself is atomic (SQLite single-writer), so
     * exactly one contender wins.
     *
     * @param holder - The lease holder id (pid + random uuid).
     * @param ttlMs - The lease duration.
     */
    async #acquireLease(holder: string, ttlMs: number): Promise<void> {
        const now = new Date().toISOString();
        await this.#dataSource.client.execute(`DELETE FROM "${LOCK_TABLE}" WHERE id = 1 AND expires_at <= ?`, [
            now,
        ] as InValue[]);
        await this.#dataSource.client.execute(
            `INSERT INTO "${LOCK_TABLE}" (id, holder, expires_at) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING`,
            [holder, new Date(Date.now() + ttlMs).toISOString()] as InValue[]
        );
        const rows = await this.#dataSource.client.execute(
            `SELECT holder, expires_at FROM "${LOCK_TABLE}" WHERE id = 1`
        );
        const row = (rows.rows as Record<string, unknown>[])[0];
        if (row === undefined || row.holder !== holder) {
            throw new IllegalStateError(
                `DrizzleMigrator: another migration run holds the lease ` +
                    `(holder ${String(row?.holder ?? '<none>')}, expires ${String(row?.expires_at ?? '<unknown>')}). ` +
                    'Only one migrator runs at a time; wait for the holder to finish or for its lease to expire.'
            );
        }
    }

    /**
     * Extends the lease after each applied migration. Losing the lease
     * (expiry + takeover by another acquirer) aborts the run — the successor
     * will re-run pending migrations idempotently.
     *
     * @param holder - The lease holder id.
     * @param ttlMs - The new lease duration.
     */
    async #renewLease(holder: string, ttlMs: number): Promise<void> {
        const result = await this.#dataSource.client.execute(
            `UPDATE "${LOCK_TABLE}" SET expires_at = ? WHERE id = 1 AND holder = ?`,
            [new Date(Date.now() + ttlMs).toISOString(), holder] as InValue[]
        );
        if (result.rowsAffected === 0) {
            throw new IllegalStateError(
                `DrizzleMigrator: lost the migration lease (holder ${holder}) — another run took over after expiry. ` +
                    'Pending migrations are idempotent to re-run; fix the lease contention and start again.'
            );
        }
    }

    /**
     * Releases the lease when the run ends (success, failure, or abort) —
     * only if this holder still owns it.
     *
     * @param holder - The lease holder id.
     */
    async #releaseLease(holder: string): Promise<void> {
        await this.#dataSource.client.execute(`DELETE FROM "${LOCK_TABLE}" WHERE id = 1 AND holder = ?`, [
            holder,
        ] as InValue[]);
    }
}

/**
 * Validates the targeted-apply bound: a positive integer, or `undefined`.
 *
 * @param to - The requested bound.
 * @returns The validated bound.
 */
function validateTo(to: number | undefined): number | undefined {
    if (to === undefined) {
        return undefined;
    }
    if (!Number.isInteger(to) || to <= 0) {
        throw new IllegalStateError(
            `DrizzleMigrator: migrate target "to" must be a positive integer, got ${JSON.stringify(to)}`
        );
    }
    return to;
}

/**
 * Validates the lease duration: a positive integer, or `undefined` for the
 * default. A zero, negative, fractional, or non-finite TTL would make the
 * lease expire immediately and defeat the one-runner-at-a-time guarantee.
 *
 * @param ttlMs - The requested lease duration in milliseconds.
 * @returns The validated duration, or `undefined`.
 */
function validateLockTTL(ttlMs: number | undefined): number | undefined {
    if (ttlMs === undefined) {
        return undefined;
    }
    if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
        throw new IllegalStateError(
            `DrizzleMigrator: lockTTLMs must be a positive integer, got ${JSON.stringify(ttlMs)}`
        );
    }
    return ttlMs;
}

function orderedMigrations(migrations: Migration[]): Migration[] {
    const seen = new Set<number>();

    for (const migration of migrations) {
        if (!Number.isInteger(migration.version) || migration.version <= 0) {
            throw new IllegalStateError(
                `DrizzleMigrator: migration version must be a positive integer, got ${JSON.stringify(
                    migration.version
                )}`
            );
        }
        if (seen.has(migration.version)) {
            throw new IllegalStateError(`DrizzleMigrator: duplicate migration version ${migration.version}`);
        }
        seen.add(migration.version);
    }

    return [...migrations].sort(compareBy((migration) => migration.version, numberComparator.compare));
}
