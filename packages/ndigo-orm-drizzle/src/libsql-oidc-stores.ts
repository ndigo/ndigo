/**
 * Durable OIDC stores on libSQL: pending authorization requests, refresh-token
 * bindings, and the server-side provider-refresh-token vault. All three share
 * the same connection options, lazy schema provisioning (`ndigoOidcStatements`
 * exports the exact DDL), owned/borrowed client lifecycle, and `SQLITE_BUSY`
 * retry as the other libSQL stores.
 */
import type { Client } from '@libsql/client';
import type {
    OIDCRefreshTokenVault,
    PendingAuthorization,
    PendingAuthorizationStore,
    RefreshTokenBinding,
    RefreshTokenStore,
} from '@ndigo/auth-core';
import { IllegalStateError } from '@ndigo/core';
import type { AsyncDestroyable } from '@ndigo/factory';
import { createLibSQLClient } from './_libsql-client';
import type { LibSQLConnectionOptions } from './libsql-connection-options';
import { SqliteBusyRetrier, SqliteSchemaReady, type SqliteBusyRetryOptions } from './sqlite-busy';

const PENDING_TABLE = 'ndigo_oidc_pending_authorizations';
const REFRESH_TABLE = 'ndigo_oidc_refresh_bindings';
const VAULT_TABLE = 'ndigo_oidc_session_refresh_tokens';

const SCHEMA: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS ${PENDING_TABLE} (
        state TEXT PRIMARY KEY NOT NULL,
        nonce TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        stored_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${PENDING_TABLE}_expiry ON ${PENDING_TABLE} (expires_at)`,
    `CREATE TABLE IF NOT EXISTS ${REFRESH_TABLE} (
        token TEXT PRIMARY KEY NOT NULL,
        subject TEXT NOT NULL,
        nonce TEXT,
        stored_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${REFRESH_TABLE}_stored ON ${REFRESH_TABLE} (stored_at)`,
    `CREATE TABLE IF NOT EXISTS ${VAULT_TABLE} (
        session_token TEXT PRIMARY KEY NOT NULL,
        refresh_token TEXT NOT NULL,
        stored_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS ${VAULT_TABLE}_stored ON ${VAULT_TABLE} (stored_at)`,
];

const DEFAULT_PENDING_MAX_ENTRIES = 20;
const DEFAULT_REFRESH_MAX_ENTRIES = 100;
const DEFAULT_VAULT_MAX_ENTRIES = 256;

/**
 * The DDL provisioning the three framework-owned OIDC tables (`pending`,
 * `refresh`, and session refresh vault) and their indexes. Exported so an
 * application migration can provision the same layout instead of copying the
 * compiled constants; each store also ensures the schema lazily on first use.
 *
 * @returns The DDL statements in execution order.
 *
 * @example
 * ```ts
 * import type { Client } from '@libsql/client';
 * import { ndigoOidcStatements } from '@ndigo/orm-drizzle';
 *
 * declare const client: Client;
 * for (const sql of ndigoOidcStatements()) await client.execute(sql);
 * ```
 */
export function ndigoOidcStatements(): readonly string[] {
    return [...SCHEMA];
}

/**
 * Options shared by the libSQL OIDC stores.
 *
 * @example
 * ```ts
 * const value = {} as LibSQLOIDCStoreInit;
 * ```
 */
export interface LibSQLOIDCStoreInit extends LibSQLConnectionOptions {
    /** A borrowed libsql client; borrowed by default, transfer with `ownsClient`. */
    client?: Client;
    /** Transfer ownership of an injected client; defaults to false. */
    ownsClient?: boolean;
    /**
     * Retry policy for transient SQLite busy/locked contention
     * (`SQLITE_BUSY`): event-loop-yielding pauses between attempts (default
     * 20 attempts × 25 ms).
     */
    busyRetry?: SqliteBusyRetryOptions;
    /** Injectable epoch-ms clock (default `Date.now`), for deterministic expiry tests. */
    clock?: () => number;
    /** Live-row cap (defaults: pending 20, refresh 100, vault 256); oldest evicted first. */
    maxEntries?: number;
}

/** Shared client/schema/lifecycle plumbing for the libSQL OIDC stores. */
class LibSQLOIDCStoreBase implements AsyncDestroyable {
    protected readonly client: Client;
    protected readonly retry: SqliteBusyRetrier;
    protected readonly schema: SqliteSchemaReady;
    protected readonly clock: () => number;
    readonly #ownsClient: boolean;
    #closed = false;

    constructor(init: LibSQLOIDCStoreInit) {
        this.client = init.client ?? createLibSQLClient(init);
        this.#ownsClient = init.client === undefined || init.ownsClient === true;
        this.retry = new SqliteBusyRetrier(init.busyRetry);
        this.schema = new SqliteSchemaReady(this.client, SCHEMA, this.retry);
        this.clock = init.clock ?? Date.now;
    }

    /**
     * Explicit, idempotent provisioning of the OIDC tables/indexes.
     *
     * @returns A promise that resolves once provisioned.
     */
    async initialize(): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
    }

    /**
     * Seals the store and closes an owned client. Borrowed clients stay open;
     * idempotent.
     *
     * @returns A promise that resolves once closed.
     */
    destroy(): Promise<void> {
        if (this.#closed) {
            return Promise.resolve();
        }
        this.#closed = true;
        if (this.#ownsClient) {
            this.client.close();
        }
        return Promise.resolve();
    }

    protected assertOpen(): void {
        if (this.#closed) {
            throw new IllegalStateError('LibSQL OIDC store is closed');
        }
    }
}

function resolveMaxEntries(value: number | undefined, fallback: number): number {
    const resolved = value ?? fallback;
    if (!Number.isInteger(resolved) || resolved < 1) {
        throw new RangeError(`LibSQL OIDC store maxEntries must be a positive integer, got ${String(resolved)}`);
    }
    return resolved;
}

/**
 * Durable {@link PendingAuthorizationStore} on libSQL (`kind: 'libsql'`).
 * Pending requests survive a redirect across instances/restarts; expired rows
 * are purged on access/write and the oldest is evicted above `maxEntries`
 * (default 20). Construction performs no SQL; the schema is ensured lazily.
 *
 * @example
 * ```ts
 * import { LibSQLPendingAuthorizationStore } from '@ndigo/orm-drizzle';
 *
 * const store = new LibSQLPendingAuthorizationStore({ url: 'file:./oidc.db' });
 * await store.set('state-1', {
 *     state: 'state-1',
 *     nonce: 'nonce-1',
 *     codeVerifier: 'verifier-1',
 *     expiresAt: Date.now() + 600_000,
 * });
 * console.log((await store.get('state-1'))?.nonce); // 'nonce-1'
 * await store.destroy();
 * ```
 */
export class LibSQLPendingAuthorizationStore extends LibSQLOIDCStoreBase implements PendingAuthorizationStore {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "LibSQLPendingAuthorizationStore".
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLPendingAuthorizationStore';
    }

    /** Backend identifier (`'libsql'`). */
    readonly kind = 'libsql';

    readonly #maxEntries: number;

    /**
     * @param init - Shared libSQL connection/store options.
     */
    constructor(init: LibSQLOIDCStoreInit = {}) {
        super(init);
        this.#maxEntries = resolveMaxEntries(init.maxEntries, DEFAULT_PENDING_MAX_ENTRIES);
    }

    /**
     * Returns the live pending request for `state`, purging it when expired.
     *
     * @param state - The authorization-state value.
     * @returns The pending authorization request, or `null`.
     */
    async get(state: string): Promise<PendingAuthorization | null> {
        this.assertOpen();
        await this.schema.ensure();
        const result = await this.retry.execute(this.client, {
            sql: `SELECT state, nonce, code_verifier, expires_at FROM ${PENDING_TABLE} WHERE state = ?`,
            args: [state],
        });
        const row = result.rows[0];
        if (row === undefined) return null;
        const pending = decodePending(row[0], row[1], row[2], row[3]);
        if (pending.expiresAt <= this.clock()) {
            await this.retry.execute(this.client, {
                sql: `DELETE FROM ${PENDING_TABLE} WHERE state = ?`,
                args: [state],
            });
            return null;
        }
        return pending;
    }

    /**
     * Stores `pending` under `state`, purges expired rows, and evicts the
     * oldest rows above `maxEntries`.
     *
     * @param state - The authorization-state value.
     * @param pending - The pending request to store.
     */
    async set(state: string, pending: PendingAuthorization): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
        const now = this.clock();
        await this.retry.execute(this.client, {
            sql: `INSERT INTO ${PENDING_TABLE} (state, nonce, code_verifier, expires_at, stored_at)
                  VALUES (?, ?, ?, ?, ?)
                  ON CONFLICT(state) DO UPDATE SET
                    nonce = excluded.nonce,
                    code_verifier = excluded.code_verifier,
                    expires_at = excluded.expires_at,
                    stored_at = excluded.stored_at`,
            args: [state, pending.nonce, pending.codeVerifier, pending.expiresAt, now],
        });
        await this.retry.execute(this.client, {
            sql: `DELETE FROM ${PENDING_TABLE} WHERE expires_at <= ?`,
            args: [now],
        });
        const count = await this.retry.execute(this.client, `SELECT COUNT(*) FROM ${PENDING_TABLE}`);
        const total = Number(count.rows[0]?.[0] ?? 0);
        if (total > this.#maxEntries) {
            await this.retry.execute(this.client, {
                sql: `DELETE FROM ${PENDING_TABLE} WHERE state IN (
                    SELECT state FROM ${PENDING_TABLE}
                    ORDER BY stored_at ASC, state ASC LIMIT ?
                )`,
                args: [total - this.#maxEntries],
            });
        }
    }

    /**
     * Removes the pending request for `state`; unknown keys are a no-op.
     *
     * @param state - The authorization-state value.
     */
    async delete(state: string): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
        await this.retry.execute(this.client, {
            sql: `DELETE FROM ${PENDING_TABLE} WHERE state = ?`,
            args: [state],
        });
    }
}

/**
 * Durable {@link RefreshTokenStore} on libSQL (`kind: 'libsql'`): hashed
 * refresh-token bindings survive adapter restarts/other instances. The oldest
 * binding is evicted above `maxEntries` (default 100). Construction performs
 * no SQL; the schema is ensured lazily.
 *
 * @example
 * ```ts
 * import { LibSQLRefreshTokenStore } from '@ndigo/orm-drizzle';
 *
 * const store = new LibSQLRefreshTokenStore({ url: 'file:./oidc.db' });
 * await store.set('hashed-token', { subject: 'u1', nonce: 'nonce-1' });
 * console.log((await store.get('hashed-token'))?.subject); // 'u1'
 * await store.destroy();
 * ```
 */
export class LibSQLRefreshTokenStore extends LibSQLOIDCStoreBase implements RefreshTokenStore {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "LibSQLRefreshTokenStore".
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLRefreshTokenStore';
    }

    /** Backend identifier (`'libsql'`). */
    readonly kind = 'libsql';

    readonly #maxEntries: number;

    /**
     * @param init - Shared libSQL connection/store options.
     */
    constructor(init: LibSQLOIDCStoreInit = {}) {
        super(init);
        this.#maxEntries = resolveMaxEntries(init.maxEntries, DEFAULT_REFRESH_MAX_ENTRIES);
    }

    /**
     * Returns the binding for `token`, or `null` when unknown or consumed.
     *
     * @param token - The refresh token (or its hashed key).
     * @returns The recorded binding, or `null`.
     */
    async get(token: string): Promise<RefreshTokenBinding | null> {
        this.assertOpen();
        await this.schema.ensure();
        const result = await this.retry.execute(this.client, {
            sql: `SELECT subject, nonce FROM ${REFRESH_TABLE} WHERE token = ?`,
            args: [token],
        });
        const row = result.rows[0];
        if (row === undefined) return null;
        if (typeof row[0] !== 'string' || row[0].length === 0) {
            throw new IllegalStateError('Malformed LibSQL OIDC refresh-token binding subject');
        }
        if (row[1] !== null && typeof row[1] !== 'string') {
            throw new IllegalStateError('Malformed LibSQL OIDC refresh-token binding nonce');
        }
        return { subject: row[0], ...(typeof row[1] === 'string' ? { nonce: row[1] } : {}) };
    }

    /**
     * Stores the binding for `token`, evicting the oldest binding above
     * `maxEntries`.
     *
     * @param token - The refresh token (or its hashed key).
     * @param binding - The subject binding to record.
     */
    async set(token: string, binding: RefreshTokenBinding): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
        const now = this.clock();
        await this.retry.execute(this.client, {
            sql: `INSERT INTO ${REFRESH_TABLE} (token, subject, nonce, stored_at)
                  VALUES (?, ?, ?, ?)
                  ON CONFLICT(token) DO UPDATE SET
                    subject = excluded.subject,
                    nonce = excluded.nonce,
                    stored_at = excluded.stored_at`,
            args: [token, binding.subject, binding.nonce ?? null, now],
        });
        const count = await this.retry.execute(this.client, `SELECT COUNT(*) FROM ${REFRESH_TABLE}`);
        const total = Number(count.rows[0]?.[0] ?? 0);
        if (total > this.#maxEntries) {
            await this.retry.execute(this.client, {
                sql: `DELETE FROM ${REFRESH_TABLE} WHERE token IN (
                    SELECT token FROM ${REFRESH_TABLE}
                    ORDER BY stored_at ASC, token ASC LIMIT ?
                )`,
                args: [total - this.#maxEntries],
            });
        }
    }

    /**
     * Removes the binding for `token`; unknown keys are a no-op.
     *
     * @param token - The refresh token (or its hashed key).
     */
    async delete(token: string): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
        await this.retry.execute(this.client, {
            sql: `DELETE FROM ${REFRESH_TABLE} WHERE token = ?`,
            args: [token],
        });
    }
}

/**
 * Durable {@link OIDCRefreshTokenVault} on libSQL (`kind: 'libsql'`): provider
 * refresh tokens keyed by opaque application session id, for multi-instance
 * OIDC sign-in. The oldest entry is evicted above `maxEntries` (default 256).
 * Construction performs no SQL; the schema is ensured lazily.
 *
 * @example
 * ```ts
 * import { LibSQLOIDCRefreshTokenVault } from '@ndigo/orm-drizzle';
 *
 * const vault = new LibSQLOIDCRefreshTokenVault({ url: 'file:./oidc.db' });
 * await vault.set('session-1', 'provider-refresh-token');
 * console.log(await vault.get('session-1')); // 'provider-refresh-token'
 * await vault.destroy();
 * ```
 */
export class LibSQLOIDCRefreshTokenVault extends LibSQLOIDCStoreBase implements OIDCRefreshTokenVault {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "LibSQLOIDCRefreshTokenVault".
     */
    get [Symbol.toStringTag](): string {
        return 'LibSQLOIDCRefreshTokenVault';
    }

    /** Backend identifier (`'libsql'`). */
    readonly kind = 'libsql';

    readonly #maxEntries: number;

    /**
     * @param init - Shared libSQL connection/store options.
     */
    constructor(init: LibSQLOIDCStoreInit = {}) {
        super(init);
        this.#maxEntries = resolveMaxEntries(init.maxEntries, DEFAULT_VAULT_MAX_ENTRIES);
    }

    /**
     * Returns the provider refresh token held for `sessionToken`, or `null`.
     *
     * @param sessionToken - The opaque application session id.
     * @returns The provider refresh token, or `null`.
     */
    async get(sessionToken: string): Promise<string | null> {
        this.assertOpen();
        await this.schema.ensure();
        const result = await this.retry.execute(this.client, {
            sql: `SELECT refresh_token FROM ${VAULT_TABLE} WHERE session_token = ?`,
            args: [sessionToken],
        });
        const value = result.rows[0]?.[0];
        if (value === undefined) return null;
        if (typeof value !== 'string') {
            throw new IllegalStateError('Malformed LibSQL OIDC refresh-token vault value');
        }
        return value;
    }

    /**
     * Stores (or replaces) the provider refresh token for `sessionToken`,
     * evicting the oldest entry above `maxEntries`.
     *
     * @param sessionToken - The opaque application session id.
     * @param refreshToken - The provider refresh token.
     */
    async set(sessionToken: string, refreshToken: string): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
        const now = this.clock();
        await this.retry.execute(this.client, {
            sql: `INSERT INTO ${VAULT_TABLE} (session_token, refresh_token, stored_at)
                  VALUES (?, ?, ?)
                  ON CONFLICT(session_token) DO UPDATE SET
                    refresh_token = excluded.refresh_token,
                    stored_at = excluded.stored_at`,
            args: [sessionToken, refreshToken, now],
        });
        const count = await this.retry.execute(this.client, `SELECT COUNT(*) FROM ${VAULT_TABLE}`);
        const total = Number(count.rows[0]?.[0] ?? 0);
        if (total > this.#maxEntries) {
            await this.retry.execute(this.client, {
                sql: `DELETE FROM ${VAULT_TABLE} WHERE session_token IN (
                    SELECT session_token FROM ${VAULT_TABLE}
                    ORDER BY stored_at ASC, session_token ASC LIMIT ?
                )`,
                args: [total - this.#maxEntries],
            });
        }
    }

    /**
     * Removes the provider refresh token for `sessionToken`; unknown keys are a
     * no-op.
     *
     * @param sessionToken - The opaque application session id.
     */
    async delete(sessionToken: string): Promise<void> {
        this.assertOpen();
        await this.schema.ensure();
        await this.retry.execute(this.client, {
            sql: `DELETE FROM ${VAULT_TABLE} WHERE session_token = ?`,
            args: [sessionToken],
        });
    }
}

function decodePending(
    state: unknown,
    nonce: unknown,
    codeVerifier: unknown,
    expiresAt: unknown
): PendingAuthorization {
    if (
        typeof state !== 'string' ||
        typeof nonce !== 'string' ||
        typeof codeVerifier !== 'string' ||
        typeof expiresAt !== 'number' ||
        !Number.isFinite(expiresAt)
    ) {
        throw new IllegalStateError('Malformed LibSQL OIDC pending authorization row');
    }
    return { state, nonce, codeVerifier, expiresAt };
}
