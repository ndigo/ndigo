/**
 * Durable OIDC stores on Redis: pending authorization requests, refresh-token
 * bindings, and the server-side provider-refresh-token vault. Keys live under
 * `ndigo:oidc:<namespace>:*`; values are JSON (or the raw vault credential) and
 * every operation runs on the borrowed {@link RedisConnection} (never connects
 * or closes it).
 */
import type {
    OIDCRefreshTokenVault,
    PendingAuthorization,
    PendingAuthorizationStore,
    RefreshTokenBinding,
    RefreshTokenStore,
} from '@ndigo/auth-core';
import { IllegalStateError } from '@ndigo/core';
import type { RedisConnection } from '../connection';

/**
 * Options shared by the Redis OIDC stores.
 *
 * @example
 * ```ts
 * const value = {} as RedisOIDCStoreInit;
 * ```
 */
export interface RedisOIDCStoreInit {
    /** Borrowed, already-connected Redis connection. */
    connection: RedisConnection;
    /** Application/environment namespace isolating OIDC keys sharing one Redis. */
    namespace: string;
}

const validateInit = (init: RedisOIDCStoreInit): void => {
    if (init === null || typeof init !== 'object' || init.connection === undefined) {
        throw new TypeError('Redis OIDC store: options.connection is required');
    }
    if (typeof init.namespace !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(init.namespace)) {
        throw new TypeError(
            `Redis OIDC store: namespace must be a non-empty [A-Za-z0-9._:-] string, got ${JSON.stringify(init.namespace)}`
        );
    }
};

const encodeKey = (value: string): string => Buffer.from(value, 'utf8').toString('hex');

/**
 * Durable {@link PendingAuthorizationStore} on Redis (`kind: 'redis'`). Pending
 * requests expire in Redis at their `expiresAt` (`PX`), so abandoned starts do
 * not accumulate; callbacks on any node resolve the same pending state.
 *
 * @example
 * ```ts
 * import { RedisConnection } from '@ndigo/redis';
 * import { RedisPendingAuthorizationStore } from '@ndigo/redis/oidc';
 *
 * const connection = new RedisConnection({ url: 'redis://localhost:6379' });
 * await connection.connect();
 * const store = new RedisPendingAuthorizationStore({ connection, namespace: 'app' });
 * await store.set('state-1', {
 *     state: 'state-1',
 *     nonce: 'nonce-1',
 *     codeVerifier: 'verifier-1',
 *     expiresAt: Date.now() + 600_000,
 * });
 * console.log((await store.get('state-1'))?.nonce); // 'nonce-1'
 * ```
 */
export class RedisPendingAuthorizationStore implements PendingAuthorizationStore {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "RedisPendingAuthorizationStore".
     */
    get [Symbol.toStringTag](): string {
        return 'RedisPendingAuthorizationStore';
    }

    /** Backend identifier (`'redis'`). */
    readonly kind = 'redis';

    readonly #connection: RedisConnection;
    readonly #prefix: string;

    /**
     * @param init - Borrowed connection and namespace.
     */
    constructor(init: RedisOIDCStoreInit) {
        validateInit(init);
        this.#connection = init.connection;
        this.#prefix = `ndigo:oidc:${init.namespace}:pending:`;
    }

    /**
     * Returns the pending request for `state`, or `null`.
     *
     * @param state - The authorization-state value.
     * @returns The pending request, or `null`.
     */
    async get(state: string): Promise<PendingAuthorization | null> {
        const raw = await this.#connection.run((client) => client.get(this.#prefix + encodeKey(state)));
        if (raw === null) return null;
        let value: Record<string, unknown>;
        try {
            value = JSON.parse(raw) as Record<string, unknown>;
        } catch (error) {
            throw new IllegalStateError('Malformed Redis OIDC pending authorization JSON', { cause: error });
        }
        if (
            typeof value.state !== 'string' ||
            typeof value.nonce !== 'string' ||
            typeof value.codeVerifier !== 'string' ||
            typeof value.expiresAt !== 'number' ||
            !Number.isFinite(value.expiresAt)
        ) {
            throw new IllegalStateError('Malformed Redis OIDC pending authorization value');
        }
        return {
            state: value.state,
            nonce: value.nonce,
            codeVerifier: value.codeVerifier,
            expiresAt: value.expiresAt,
        };
    }

    /**
     * Stores `pending` under `state` with a Redis expiry at `expiresAt`.
     *
     * @param state - The authorization-state value.
     * @param pending - The pending request to store.
     */
    async set(state: string, pending: PendingAuthorization): Promise<void> {
        const key = this.#prefix + encodeKey(state);
        const ttlMs = pending.expiresAt - Date.now();
        if (ttlMs <= 0) {
            await this.#connection.run((client) => client.del(key));
            return;
        }
        await this.#connection.run((client) =>
            client.set(key, JSON.stringify(pending), { PX: Math.max(1, Math.floor(ttlMs)) })
        );
    }

    /**
     * Removes the pending request for `state`; unknown keys are a no-op.
     *
     * @param state - The authorization-state value.
     */
    async delete(state: string): Promise<void> {
        await this.#connection.run((client) => client.del(this.#prefix + encodeKey(state)));
    }
}

/**
 * Durable {@link RefreshTokenStore} on Redis (`kind: 'redis'`): hashed
 * refresh-token bindings are shared across every process in the namespace.
 *
 * @example
 * ```ts
 * import { RedisConnection } from '@ndigo/redis';
 * import { RedisRefreshTokenStore } from '@ndigo/redis/oidc';
 *
 * const connection = new RedisConnection({ url: 'redis://localhost:6379' });
 * await connection.connect();
 * const store = new RedisRefreshTokenStore({ connection, namespace: 'app' });
 * await store.set('hashed-token', { subject: 'u1' });
 * console.log((await store.get('hashed-token'))?.subject); // 'u1'
 * ```
 */
export class RedisRefreshTokenStore implements RefreshTokenStore {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "RedisRefreshTokenStore".
     */
    get [Symbol.toStringTag](): string {
        return 'RedisRefreshTokenStore';
    }

    /** Backend identifier (`'redis'`). */
    readonly kind = 'redis';

    readonly #connection: RedisConnection;
    readonly #prefix: string;

    /**
     * @param init - Borrowed connection and namespace.
     */
    constructor(init: RedisOIDCStoreInit) {
        validateInit(init);
        this.#connection = init.connection;
        this.#prefix = `ndigo:oidc:${init.namespace}:refresh:`;
    }

    /**
     * Returns the binding for `token`, or `null` when unknown or consumed.
     *
     * @param token - The refresh token (or its hashed key).
     * @returns The binding, or `null`.
     */
    async get(token: string): Promise<RefreshTokenBinding | null> {
        const raw = await this.#connection.run((client) => client.get(this.#prefix + encodeKey(token)));
        if (raw === null) return null;
        let value: Record<string, unknown>;
        try {
            value = JSON.parse(raw) as Record<string, unknown>;
        } catch (error) {
            throw new IllegalStateError('Malformed Redis OIDC refresh binding JSON', { cause: error });
        }
        if (typeof value.subject !== 'string' || value.subject.length === 0) {
            throw new IllegalStateError('Malformed Redis OIDC refresh binding subject');
        }
        if (value.nonce !== undefined && typeof value.nonce !== 'string') {
            throw new IllegalStateError('Malformed Redis OIDC refresh binding nonce');
        }
        return {
            subject: value.subject,
            ...(typeof value.nonce === 'string' ? { nonce: value.nonce } : {}),
        };
    }

    /**
     * Stores the binding for `token`.
     *
     * @param token - The refresh token (or its hashed key).
     * @param binding - The subject binding to record.
     */
    async set(token: string, binding: RefreshTokenBinding): Promise<void> {
        await this.#connection.run((client) => client.set(this.#prefix + encodeKey(token), JSON.stringify(binding)));
    }

    /**
     * Removes the binding for `token`; unknown keys are a no-op.
     *
     * @param token - The refresh token (or its hashed key).
     */
    async delete(token: string): Promise<void> {
        await this.#connection.run((client) => client.del(this.#prefix + encodeKey(token)));
    }
}

/**
 * Durable {@link OIDCRefreshTokenVault} on Redis (`kind: 'redis'`): provider
 * refresh tokens keyed by opaque application session id, keeping the browser
 * cookie-only across multiple server instances.
 *
 * @example
 * ```ts
 * import { RedisConnection } from '@ndigo/redis';
 * import { RedisOIDCRefreshTokenVault } from '@ndigo/redis/oidc';
 *
 * const connection = new RedisConnection({ url: 'redis://localhost:6379' });
 * await connection.connect();
 * const vault = new RedisOIDCRefreshTokenVault({ connection, namespace: 'app' });
 * await vault.set('session-1', 'provider-refresh-token');
 * console.log(await vault.get('session-1')); // 'provider-refresh-token'
 * ```
 */
export class RedisOIDCRefreshTokenVault implements OIDCRefreshTokenVault {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "RedisOIDCRefreshTokenVault".
     */
    get [Symbol.toStringTag](): string {
        return 'RedisOIDCRefreshTokenVault';
    }

    /** Backend identifier (`'redis'`). */
    readonly kind = 'redis';

    readonly #connection: RedisConnection;
    readonly #prefix: string;

    /**
     * @param init - Borrowed connection and namespace.
     */
    constructor(init: RedisOIDCStoreInit) {
        validateInit(init);
        this.#connection = init.connection;
        this.#prefix = `ndigo:oidc:${init.namespace}:vault:`;
    }

    /**
     * Returns the provider refresh token held for `sessionToken`, or `null`.
     *
     * @param sessionToken - The opaque application session id.
     * @returns The provider refresh token, or `null`.
     */
    get(sessionToken: string): Promise<string | null> {
        return this.#connection.run((client) => client.get(this.#prefix + encodeKey(sessionToken)));
    }

    /**
     * Stores (or replaces) the provider refresh token for `sessionToken`.
     *
     * @param sessionToken - The opaque application session id.
     * @param refreshToken - The provider refresh token.
     */
    async set(sessionToken: string, refreshToken: string): Promise<void> {
        await this.#connection.run((client) => client.set(this.#prefix + encodeKey(sessionToken), refreshToken));
    }

    /**
     * Removes the provider refresh token for `sessionToken`.
     *
     * @param sessionToken - The opaque application session id.
     */
    async delete(sessionToken: string): Promise<void> {
        await this.#connection.run((client) => client.del(this.#prefix + encodeKey(sessionToken)));
    }
}
