/**
 */
import '@tsmetadata/polyfill';
import { describe, test, expect, vi } from 'vitest';
import type { InArgs, InStatement, ResultSet } from '@libsql/client';
import { entity as entityDecorator, generatedColumn, primaryColumn, column } from '@ndigo/orm';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
import { DrizzleDataSource, createTableStatements } from '../src/drizzle-data-source';
import { DrizzleMigrator, type Migration } from '../src/drizzle-migrator';
import { DrizzleEntityManager } from '../src/drizzle-entity-manager';

@entity('migrated_users')
class MigratedUser {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    name: string;

    @column()
    nickname: string = '';

    constructor(name: string = '') {
        this.name = name;
    }
}

@entity('migrated_users')
class MigratedUserV1 {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    name: string;

    constructor(name: string = '') {
        this.name = name;
    }
}

/** A fresh in-memory data source per call, so tests never share state. */
function freshMigrator(): { ds: DrizzleDataSource; migrator: DrizzleMigrator } {
    const ds = new DrizzleDataSource({ url: ':memory:' });
    return { ds, migrator: new DrizzleMigrator(ds) };
}

describe('DrizzleMigrator', () => {
    test('applies pending migrations in ascending version order regardless of input order', async () => {
        const { migrator } = freshMigrator();
        const order: number[] = [];

        await migrator.migrate([
            {
                version: 2,
                description: 'second',
                up: () => {
                    order.push(2);
                },
            },
            {
                version: 1,
                description: 'first',
                up: () => {
                    order.push(1);
                },
            },
        ]);

        expect(order).toEqual([1, 2]);

        const rows = await migrator.status([
            { version: 1, description: 'first', up: () => undefined },
            { version: 2, description: 'second', up: () => undefined },
        ]);
        expect(rows.map((row) => row.state)).toEqual(['applied', 'applied']);
    });

    test('is idempotent across runs — each migration runs once', async () => {
        const { migrator } = freshMigrator();
        const calls: number[] = [];

        const migrations = [
            {
                version: 1,
                description: 'first',
                up: (): void => {
                    calls.push(1);
                },
            },
            {
                version: 2,
                description: 'second',
                up: (): void => {
                    calls.push(2);
                },
            },
        ];

        await migrator.migrate(migrations);
        await migrator.migrate(migrations);
        await migrator.migrate(migrations);

        expect(calls).toEqual([1, 2]);
    });

    test('status reports pending with no appliedAt, and applied with a timestamp', async () => {
        const { migrator } = freshMigrator();

        const status = await migrator.status([{ version: 7, description: 'future', up: () => undefined }]);
        expect(status).toEqual([{ version: 7, description: 'future', state: 'pending', appliedAt: undefined }]);

        await migrator.migrate([{ version: 7, description: 'future', up: () => undefined }]);

        const [applied] = await migrator.status([{ version: 7, description: 'future', up: () => undefined }]);
        expect(applied.state).toBe('applied');
        expect(applied.appliedAt).toBeTypeOf('string');
    });

    test('a failed migration leaves no journal row and retries cleanly', async () => {
        const { ds, migrator } = freshMigrator();

        const failed = {
            version: 1,
            description: 'should not land',
            up: async (): Promise<void> => {
                // The runner opens no transaction around `up`, so this
                // statement autocommitted before the failure and the table
                // persists (per-statement atomicity only) — the documented
                // degradation; the journal must not record it.
                await ds.client.execute('CREATE TABLE "rollback_target" (id INTEGER)');
                throw new Error('boom');
            },
        };

        await expect(migrator.migrate([failed])).rejects.toThrow('boom');

        const journal = await ds.client.execute('SELECT version FROM _ndigo_migrations');
        expect(journal.rows).toHaveLength(0);

        // The retried migration applies once the failure is gone.
        let retried = false;
        await migrator.migrate([
            {
                version: 1,
                description: 'fixed',
                up: (): void => {
                    retried = true;
                },
            },
        ]);
        expect(retried).toBe(true);
    });

    test('rejects duplicate and non-positive versions before any SQL runs', async () => {
        const { ds, migrator } = freshMigrator();

        const duplicates = [
            { version: 1, description: 'a', up: () => undefined },
            { version: 1, description: 'b', up: () => undefined },
        ];

        await expect(migrator.migrate(duplicates)).rejects.toThrow('duplicate migration version 1');

        // The journal was never created — validation ran before any SQL.
        const before = await ds.client.execute(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_ndigo_migrations'`
        );
        expect(before.rows).toHaveLength(0);

        await expect(migrator.migrate([{ version: 0, description: 'zero', up: () => undefined }])).rejects.toThrow(
            'positive integer'
        );
    });

    test('a baseline migration from entity metadata supports persist/find without init()', async () => {
        const { ds, migrator } = freshMigrator();
        expect(ds.initialized).toBe(false);

        await migrator.migrate([
            {
                version: 1,
                description: 'initial schema',
                up: (ctx) => ctx.batch(createTableStatements([MigratedUser])),
            },
        ]);

        const em = new DrizzleEntityManager(ds);
        const user = new MigratedUser('Alice');
        await em.persist(user);

        const found = await em.find(MigratedUser, user.id);
        expect(found?.name).toBe('Alice');
    });

    test('evolves an existing schema — baseline then ALTER TABLE', async () => {
        const { ds, migrator } = freshMigrator();

        // The deployed baseline predates the nickname column; the current
        // entity shape carries it (schema lags code until v2 applies).
        await migrator.migrate([
            {
                version: 1,
                description: 'initial schema',
                up: (ctx) => ctx.batch(createTableStatements([MigratedUserV1])),
            },
            {
                version: 2,
                description: 'add nickname column',
                up: (ctx) => ctx.execute('ALTER TABLE "migrated_users" ADD COLUMN "nickname" TEXT'),
            },
        ]);

        const em = new DrizzleEntityManager(ds);
        const user = new MigratedUser('Alice');
        user.nickname = 'Al';
        await em.persist(user);

        const found = await em.find(MigratedUser, user.id);
        expect(found?.name).toBe('Alice');
        expect(found?.nickname).toBe('Al');
    });
});

describe('createTableStatements', () => {
    test('generates one CREATE TABLE per entity from metadata', () => {
        const statements = createTableStatements([MigratedUser]);

        expect(statements).toHaveLength(1);
        expect(statements[0]).toContain('CREATE TABLE IF NOT EXISTS "migrated_users"');
        expect(statements[0]).toContain('PRIMARY KEY');
        expect(statements[0]).toContain('"nickname"');
    });

    test('ignores classes without entity metadata', () => {
        expect(createTableStatements([class NotAnEntity {}])).toEqual([]);
    });
});

describe('targeted apply (migrate options.to)', () => {
    const history: Migration[] = [
        { version: 1, description: 'first', up: (ctx) => ctx.execute('CREATE TABLE "t1" ("id" INTEGER)') },
        { version: 2, description: 'second', up: (ctx) => ctx.execute('CREATE TABLE "t2" ("id" INTEGER)') },
        { version: 3, description: 'third', up: (ctx) => ctx.execute('CREATE TABLE "t3" ("id" INTEGER)') },
    ];

    test('applies only pending versions up to the target', async () => {
        const { migrator } = freshMigrator();
        await migrator.migrate(history, { to: 2 });

        const status = await migrator.status(history);
        expect(status.map((row) => `${row.version}:${row.state}`)).toEqual(['1:applied', '2:applied', '3:pending']);
    });

    test('a later untargeted run continues past the target', async () => {
        const { migrator } = freshMigrator();
        await migrator.migrate(history, { to: 2 });
        await migrator.migrate(history);

        expect((await migrator.status(history)).every((row) => row.state === 'applied')).toBe(true);
    });

    test('a target below the highest applied version is a no-op', async () => {
        const { migrator } = freshMigrator();
        await migrator.migrate(history);
        await expect(migrator.migrate(history, { to: 1 })).resolves.toBeUndefined();
        expect((await migrator.status(history)).every((row) => row.state === 'applied')).toBe(true);
    });

    test('a non-positive or non-integer target fails loud before any SQL', async () => {
        const { migrator } = freshMigrator();
        await expect(migrator.migrate(history, { to: 0 })).rejects.toThrow(/must be a positive integer/);
        await expect(migrator.migrate(history, { to: 1.5 })).rejects.toThrow(/must be a positive integer/);
        expect(await migrator.status(history)).toHaveLength(3);
        expect((await migrator.status(history)).every((row) => row.state === 'pending')).toBe(true);
    });
});

describe('checksum verification', () => {
    const body = { version: 1, description: 'users', checksum: 'aa'.repeat(32), up: () => {} } satisfies Migration;

    test('the journal records the declared checksum at apply time', async () => {
        const { ds, migrator } = freshMigrator();
        await migrator.migrate([body]);

        const rows = await ds.client.execute('SELECT version, checksum FROM "_ndigo_migrations"');
        expect((rows.rows as Record<string, unknown>[])[0]).toEqual({ version: 1, checksum: 'aa'.repeat(32) });
    });

    test('a changed checksum on an applied migration fails before executing anything', async () => {
        const { ds, migrator } = freshMigrator();
        await migrator.migrate([body]);

        const later: Migration = {
            version: 2,
            description: 'second',
            up: (ctx) => ctx.execute('CREATE TABLE "later" ("id" INTEGER)'),
        };
        const drifted = { ...body, checksum: 'bb'.repeat(32) };
        await expect(migrator.migrate([drifted, later])).rejects.toThrow(/checksum drift on migration 1/);
        // The pending migration did not run: the drift check precedes any apply.
        expect((await migrator.status([drifted, later]))[1].state).toBe('pending');
        const tables = await ds.client.execute("SELECT name FROM sqlite_master WHERE name = 'later'");
        expect(tables.rows).toHaveLength(0);
    });

    test('an undeclared checksum skips verification (reformatting a file never fakes drift)', async () => {
        const { migrator } = freshMigrator();
        await migrator.migrate([{ ...body, checksum: undefined }]);
        await expect(migrator.migrate([{ ...body, checksum: undefined }])).resolves.toBeUndefined();
    });

    test('a migration applied before checksums existed stays unverified', async () => {
        const { ds, migrator } = freshMigrator();
        // Journal row written before the checksum column had values.
        await migrator.migrate([{ version: 1, description: 'old', up: () => {} }]);
        await ds.client.execute('UPDATE "_ndigo_migrations" SET checksum = NULL WHERE version = 1');

        await expect(
            migrator.migrate([{ ...body, checksum: 'cc'.repeat(32), version: 1, description: 'old' }])
        ).resolves.toBeUndefined();
    });

    test('an old journal (no checksum column) self-migrates on first use', async () => {
        const { ds, migrator } = freshMigrator();
        await ds.client.execute(
            `CREATE TABLE IF NOT EXISTS "_ndigo_migrations" (
              version INTEGER PRIMARY KEY,
              description TEXT NOT NULL,
              applied_at TEXT NOT NULL
            )`
        );
        await migrator.migrate([body]);

        const columns = await ds.client.execute('PRAGMA table_info("_ndigo_migrations")');
        expect((columns.rows as Record<string, unknown>[]).map((row) => row.name)).toContain('checksum');
        const journal = await ds.client.execute('SELECT checksum FROM "_ndigo_migrations" WHERE version = 1');
        expect((journal.rows as Record<string, unknown>[])[0].checksum).toBe('aa'.repeat(32));
    });

    test('a losing duplicate-column upgrade is tolerated once the column exists', async () => {
        const { ds, migrator } = freshMigrator();
        await ds.client.execute(
            `CREATE TABLE IF NOT EXISTS "_ndigo_migrations" (
              version INTEGER PRIMARY KEY,
              description TEXT NOT NULL,
              applied_at TEXT NOT NULL
            )`
        );
        const realExecute = ds.client.execute.bind(ds.client) as (
            statement: InStatement | string,
            args?: InArgs
        ) => Promise<ResultSet>;
        let injected = false;
        vi.spyOn(ds.client, 'execute').mockImplementation(((statement: InStatement | string, args?: InArgs) => {
            const sql = typeof statement === 'string' ? statement : statement.sql;
            if (!injected && sql.startsWith('ALTER TABLE "_ndigo_migrations"')) {
                injected = true;
                // The other runner wins the ALTER, then this runner's
                // duplicate-column error arrives: the column is already there.
                return realExecute(statement, args).then(() => {
                    throw new Error('SQLITE_ERROR: duplicate column name: checksum');
                });
            }
            return realExecute(statement, args);
        }) as typeof ds.client.execute);

        await expect(migrator.migrate([body])).resolves.toBeUndefined();
    });

    test('plan fails on checksum drift exactly like migrate', async () => {
        const { migrator } = freshMigrator();
        await migrator.migrate([body]);

        const drifted = { ...body, checksum: 'bb'.repeat(32) };
        await expect(migrator.plan([drifted])).rejects.toThrow(/checksum drift on migration 1/);
    });
});

describe('the migration lease', () => {
    /** Pre-creates the lease table so a test can act as another holder. */
    async function createLockTable(ds: DrizzleDataSource): Promise<void> {
        await ds.client.execute(
            `CREATE TABLE IF NOT EXISTS "_ndigo_migration_locks" (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              holder TEXT NOT NULL,
              expires_at TEXT NOT NULL
            )`
        );
    }

    test('a concurrent run on the same data source fails loud with the holder', async () => {
        const { ds, migrator } = freshMigrator();
        await createLockTable(ds);
        await ds.client.execute(
            `INSERT INTO "_ndigo_migration_locks" (id, holder, expires_at) VALUES (1, 'other-runner', '9999-01-01T00:00:00.000Z')`
        );
        const migration: Migration = { version: 1, description: 'x', up: () => {} };
        await expect(migrator.migrate([migration])).rejects.toThrow(/another migration run holds the lease/);
    });

    test('an expired lease is taken over by the next acquirer', async () => {
        const { ds, migrator } = freshMigrator();
        await createLockTable(ds);
        await ds.client.execute(
            `INSERT INTO "_ndigo_migration_locks" (id, holder, expires_at) VALUES (1, 'crashed-runner', '2020-01-01T00:00:00.000Z')`
        );
        const migration: Migration = { version: 1, description: 'x', up: () => {} };
        await expect(migrator.migrate([migration])).resolves.toBeUndefined();
        expect((await migrator.status([migration]))[0].state).toBe('applied');
    });

    test('the lease is released when the run ends, so the next run acquires cleanly', async () => {
        const { ds, migrator } = freshMigrator();
        const migration: Migration = { version: 1, description: 'x', up: () => {} };
        await migrator.migrate([migration]);

        const rows = await ds.client.execute('SELECT holder FROM "_ndigo_migration_locks" WHERE id = 1');
        expect(rows.rows).toHaveLength(0);
    });

    test('a failing migration still releases the lease', async () => {
        const { ds, migrator } = freshMigrator();
        const migration: Migration = {
            version: 1,
            description: 'boom',
            up: () => {
                throw new Error('kaboom');
            },
        };
        await expect(migrator.migrate([migration])).rejects.toThrow('kaboom');

        const rows = await ds.client.execute('SELECT holder FROM "_ndigo_migration_locks" WHERE id = 1');
        expect(rows.rows).toHaveLength(0);
    });

    test('a non-positive or non-integer lease TTL fails loud before acquiring', async () => {
        const { migrator } = freshMigrator();
        const migration: Migration = { version: 1, description: 'x', up: () => {} };

        for (const lockTTLMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            // oxlint-disable-next-line no-await-in-loop -- each invalid TTL must reject in turn; the loop is the assertion.
            await expect(migrator.migrate([migration], { lockTTLMs })).rejects.toThrow(
                /lockTTLMs must be a positive integer/
            );
        }
        expect((await migrator.status([migration]))[0].state).toBe('pending');
    });

    test('a takeover during a migration aborts the run after it', async () => {
        const { migrator } = freshMigrator();
        const migration: Migration = {
            version: 1,
            description: 'slow',
            up: async (context) => {
                await context.execute('CREATE TABLE "slow" ("id" INTEGER)');
                // Another runner takes over mid-migration: expire the lease
                // and steal the holder id behind this run's back.
                await context.execute(
                    `UPDATE "_ndigo_migration_locks" SET holder = 'thief', expires_at = '2020-01-01T00:00:00.000Z' WHERE id = 1`
                );
            },
        };

        await expect(migrator.migrate([migration])).rejects.toThrow(/lost the migration lease/);
    });
});

describe('plan (dry-run preview)', () => {
    test('lists pending migrations with their declared statements and skips applied ones', async () => {
        const { migrator } = freshMigrator();
        const applied: Migration = { version: 1, description: 'applied', up: () => {} };
        await migrator.migrate([applied]);

        const later: Migration = {
            version: 2,
            description: 'later',
            statements: ['CREATE TABLE "later" ("id" INTEGER)'],
            up: (ctx) => ctx.batch(['CREATE TABLE IF NOT EXISTS "later" ("id" INTEGER)']),
        };
        const codeBody: Migration = { version: 3, description: 'code', up: () => {} };

        const preview = await migrator.plan([applied, later, codeBody]);
        expect(preview.applied).toEqual([1]);
        expect(preview.pending).toEqual([
            { version: 2, description: 'later', statements: ['CREATE TABLE "later" ("id" INTEGER)'] },
            { version: 3, description: 'code', statements: undefined },
        ]);
    });

    test('plan honors the to bound without executing anything', async () => {
        const { ds, migrator } = freshMigrator();
        const history: Migration[] = [
            { version: 1, description: 'one', up: (ctx) => ctx.execute('CREATE TABLE "one" ("id" INTEGER)') },
            { version: 2, description: 'two', up: (ctx) => ctx.execute('CREATE TABLE "two" ("id" INTEGER)') },
        ];

        const preview = await migrator.plan(history, { to: 1 });
        expect(preview.pending.map((entry) => entry.version)).toEqual([1]);

        const tables = await ds.client.execute(
            "SELECT name FROM sqlite_master WHERE name LIKE 'one%' OR name LIKE 'two%'"
        );
        expect(tables.rows).toHaveLength(0);
    });
});
