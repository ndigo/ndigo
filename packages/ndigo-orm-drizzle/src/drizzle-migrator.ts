/**
 * Versioned schema migrations for Drizzle data sources: applies
 * code-composed `Migration[]` in ascending version order, journaled in
 * `_ndigo_migrations`, guarded by a SQLite-native lease lock, and verified
 * against declared checksums. Applied outside any explicit transaction (see
 * {@link Migration.up} for the `batch()` constraint).
 */
import type { InValue } from '@libsql/client';
import { compareBy, numberComparator, IllegalStateError } from '@ndigo/core';
import { delay } from '@ndigo/util';
import {
    DEFAULT_LOCK_TTL_MS,
    LOCK_DDL,
    MIGRATION_LOCK_TABLE,
    MigrationLease,
    validateLockTTL,
    validateLockWaitMs,
} from './_migration-lease';
import { withSqliteBusyRetry } from './sqlite-busy';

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
    /**
     * Wait budget in milliseconds for a contended lease before failing
     * (default `0` — fail immediately with the holder id). While waiting, the
     * runner polls until the sibling releases or its lease expires, then
     * claims the lease and re-reads the journal under it (an already-applied
     * set is a no-op). For concurrent boots: one migrates, the other waits.
     */
    lockWaitMs?: number;
    /**
     * When another runner holds the lease, skip the run instead of waiting or
     * failing: `migrate()` resolves without applying anything. The holder is
     * applying the same pending migrations. Takes precedence over
     * `lockWaitMs`. Default `false`.
     */
    skipIfLocked?: boolean;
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

/**
 * A snapshot of the migration lease row (see
 * {@link DrizzleMigrator.lockStatus}).
 *
 * @example
 * ```ts
 * const status: MigrationLeaseStatus = {
 *     holder: '4242:uuid',
 *     expiresAt: '2026-12-30T00:01:00.000Z',
 *     expired: false,
 * };
 * ```
 */
export interface MigrationLeaseStatus {
    /** The holder id (`pid:uuid`) that owns the lease row. */
    readonly holder: string;
    /** The holder's ISO-8601 lease expiry. */
    readonly expiresAt: string;
    /** Whether the lease expiry is in the past (a stale row safe to clear). */
    readonly expired: boolean;
}

const JOURNAL_TABLE = '_ndigo_migrations';

const JOURNAL_DDL = `CREATE TABLE IF NOT EXISTS "${JOURNAL_TABLE}" (
  version INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  checksum TEXT
)`;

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
 * migration, or waits (`lockWaitMs`) / skips (`skipIfLocked`) on contention,
 * and a crashed holder's lease simply expires, so the next acquirer takes
 * over. The lease is acquired only when there is pending work (an already
 * up-to-date database skips the lease entirely), renewed around every applied
 * migration, and released with a busy-resilient retry. `lockStatus()` and
 * `releaseStaleLock()` inspect/clear a stale row through a supported API; a
 * single migration that outlives the lease TTL can still be retaken, so
 * `lockTTLMs` must exceed the longest one.
 *
 * Size note: the lease itself lives in `_migration-lease.ts`; what remains
 * here is the public runner surface (types, migrate/plan/status, journal IO),
 * kept in one file as the package's migration contract.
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
     * The run holds the migration lease for its duration — but only when
     * there is pending work: an already up-to-date database returns without
     * touching the lease. Declared checksums are verified against the journal
     * before anything executes. On lease contention, the default fails loud;
     * `lockWaitMs` waits for the sibling to release/expire and `skipIfLocked`
     * resolves without applying anything.
     *
     * @param migrations - The full migration history; input order is
     *   irrelevant. Duplicate or invalid versions fail loud before any SQL
     *   runs.
     * @param options - Targeted apply (`to`), the lock lease duration, and
     *   lease contention handling (`lockWaitMs`, `skipIfLocked`).
     * @returns A promise that resolves once the selected pending migrations
     *   apply.
     */
    async migrate(migrations: Migration[], options: MigrateOptions = {}): Promise<void> {
        const ordered = orderedMigrations(migrations);
        const target = validateTo(options.to);
        const ttlMs = validateLockTTL(options.lockTTLMs) ?? DEFAULT_LOCK_TTL_MS;
        const waitMs = validateLockWaitMs(options.lockWaitMs);
        // Up-to-date databases skip the lease entirely: no lock DDL write and
        // no contention on a normal boot. Checksum drift still fails loud.
        if (await this.#isUpToDate(ordered, target)) {
            return;
        }
        await withSqliteBusyRetry(() => this.#dataSource.client.execute(LOCK_DDL));

        const lease = new MigrationLease(this.#dataSource, ttlMs);
        const acquired = await this.#claimLease(lease, waitMs, options.skipIfLocked === true);
        if (!acquired) {
            return; // skipIfLocked: the sibling holder is applying the same migrations
        }
        let failure: { error: unknown } | null = null;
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
                await lease.renew();
                // oxlint-disable-next-line no-await-in-loop -- migrations apply in ascending order and share schema state; parallel application would race.
                await this.#apply(migration);
                // oxlint-disable-next-line no-await-in-loop -- the lease renews around the migration it covers; ordering is the point.
                await lease.renew();
            }
        } catch (error) {
            failure = { error };
        }
        let releaseFailed = false;
        let releaseFailure: unknown;
        try {
            await lease.release();
        } catch (error) {
            releaseFailed = true;
            releaseFailure = error;
        }
        // Never replace the migration failure with a release error; the stale
        // lease row expires by TTL as the fallback.
        if (failure !== null) {
            throw failure.error;
        }
        if (releaseFailed) {
            throw releaseFailure;
        }
    }

    /**
     * Reports the current migration lease row, or `null` when the lease table
     * is missing or has no row. Expired rows are reported with
     * `expired: true`; clear one with
     * {@link DrizzleMigrator.releaseStaleLock}.
     *
     * @returns The lease snapshot, or `null` when no lease row exists.
     */
    async lockStatus(): Promise<MigrationLeaseStatus | null> {
        const table = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, [
                MIGRATION_LOCK_TABLE,
            ])
        );
        if (table.rows.length === 0) {
            return null;
        }
        const result = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`SELECT holder, expires_at FROM "${MIGRATION_LOCK_TABLE}" WHERE id = 1`)
        );
        const row = (result.rows as Record<string, unknown>[])[0];
        if (row === undefined) {
            return null;
        }
        const expiresAt = String(row.expires_at);
        const expiryMs = Date.parse(expiresAt);
        return {
            holder: String(row.holder),
            expiresAt,
            expired: !Number.isFinite(expiryMs) || expiryMs <= Date.now(),
        };
    }

    /**
     * Clears a **stale** (expired) migration lease row through a supported
     * API — the recovery path after a crashed holder, without direct
     * `_ndigo_migration_locks` SQL. A live lease is never touched:
     * `releaseStaleLock()` returns `false` while the holder's expiry is in the
     * future.
     *
     * @returns `true` when an expired lease row was removed.
     */
    async releaseStaleLock(): Promise<boolean> {
        const table = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, [
                MIGRATION_LOCK_TABLE,
            ])
        );
        if (table.rows.length === 0) {
            return false;
        }
        const result = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`DELETE FROM "${MIGRATION_LOCK_TABLE}" WHERE id = 1 AND expires_at <= ?`, [
                new Date().toISOString(),
            ])
        );
        return result.rowsAffected > 0;
    }

    /**
     * Claims the lease: fail-fast, wait up to `waitMs` for a sibling to
     * release/expire, or skip. Returns `false` only when `skipIfLocked`
     * yields a contended lease.
     */
    async #claimLease(lease: MigrationLease, waitMs: number, skipIfLocked: boolean): Promise<boolean> {
        if (skipIfLocked) {
            return lease.tryAcquire();
        }
        if (waitMs <= 0) {
            await lease.acquire();
            return true;
        }
        const deadline = Date.now() + waitMs;
        for (;;) {
            // oxlint-disable-next-line no-await-in-loop -- the wait loop polls the lease until acquired or the deadline
            if (await lease.tryAcquire()) {
                return true;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                throw lease.contendedError();
            }
            // oxlint-disable-next-line no-await-in-loop -- the polling pause yields the event loop so the sibling can finish/release
            await delay(Math.min(100, remaining));
        }
    }

    /**
     * Whether the journal already records every selected migration as applied
     * (and checksums still match). Read-only, lock-free fast path.
     */
    async #isUpToDate(ordered: Migration[], target: number | undefined): Promise<boolean> {
        const table = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, [
                JOURNAL_TABLE,
            ])
        );
        if (table.rows.length === 0) {
            return false; // fresh database: journal + migrations need the lease
        }
        const columns = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`PRAGMA table_info("${JOURNAL_TABLE}")`)
        );
        const hasChecksum = (columns.rows as Record<string, unknown>[]).some((row) => row.name === 'checksum');
        const applied = await this.#appliedVersions();
        const hasPending = ordered.some(
            (migration) => !applied.has(migration.version) && (target === undefined || migration.version <= target)
        );
        if (hasPending) {
            return false;
        }
        if (hasChecksum) {
            await this.#verifyChecksums(ordered);
        }
        return true;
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
        const rows = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(`SELECT version FROM "${JOURNAL_TABLE}"`)
        );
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
        const rows = await withSqliteBusyRetry(() =>
            this.#dataSource.client.execute(
                `SELECT version, checksum FROM "${JOURNAL_TABLE}" WHERE checksum IS NOT NULL`
            )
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
