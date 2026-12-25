/**
 * The server-session store contract.
 */
import { type Principal } from './principal';

/**
 * A stored server-side session.
 *
 * Sessions are **opaque**: the session id (a random token) is the only
 * credential held by the client; the record below lives in the store.
 * Opaque sessions are trivially revocable (delete the record) and carry no
 * replay window — the deliberate contrast to JWTs, which stay for the
 * client/OIDC path.
 *
 * @example
 * ```ts
 * const value = {} as SessionRecord;
 * ```
 */
export interface SessionRecord {
    /** The authenticated principal. */
    readonly principal: Principal;
    /**
     * Account `tokenVersion` snapshot at issue time. The JWT
     * `ver` claim is compared against the live account value on every
     * validation; opaque sessions deliberately do NOT compare it, because
     * that counter advances on JWT refresh rotation and must never log out
     * server sessions. Sessions revoke by deletion — see
     * {@link SessionStore.deleteForUser}.
     */
    readonly tokenVersion: number;
    /** Issue timestamp in milliseconds. */
    readonly issuedAt: number;
}

/**
 * Backing store contract for opaque server sessions.
 *
 * The `kind` identifier mirrors `QueueMessageStore` (socket package):
 * `'in-memory'` is the reference implementation; the durable
 * `LibSQLSessionStore` (`@ndigo/orm-drizzle`) is the shipped persistent
 * backend. The interface is the deliverable; further backends (Redis)
 * reuse it unchanged. Implementations MUST enforce TTL expiry on read and
 * MUST NOT resurrect expired or deleted sessions. Implementations SHOULD
 * bound concurrent storage (an unbounded live-session map is a memory DoS)
 * — the reference implementation rejects creates at its capacity.
 *
 * @example
 * ```ts
 * const value = {} as SessionStore;
 * ```
 */
export interface SessionStore {
    /**
     * Backend identifier for observability/diagnostics
     * (e.g. `'in-memory'`, `'redis'`).
     */
    readonly kind: string;

    /**
     * Persists `record` for `ttlMs` and returns the new opaque session id.
     *
     * @param record - The session record to store.
     * @param ttlMs - The session lifetime in milliseconds.
     * @returns The generated session id.
     */
    create(record: SessionRecord, ttlMs: number): Promise<string>;

    /**
     * Returns the session record, or `null` when unknown or expired
     * (expired sessions are also purged).
     *
     * @param sessionId - The session id.
     * @returns The record, or `null`.
     */
    get(sessionId: string): Promise<SessionRecord | null>;

    /**
     * Replaces `sessionId` with a new id carrying `record` (session
     * fixation protection: login rotates the id so an attacker-chosen id
     * can never be adopted). The old id must stop working immediately.
     * Throws when `sessionId` is unknown (fail closed).
     *
     * Returns the new session's id together with its **effective absolute
     * expiry**: the caller must report this exact timestamp rather
     * than derive one from `issuedAt` + TTL — TTL semantics are
     * implementation-documented (the reference `InMemorySessionStore`
     * preserves the **remaining** TTL, so a refresh near expiry yields a
     * short-lived session; a sliding-window store would reset to a full
     * window).
     *
     * @param sessionId - The current session id.
     * @param record - The record to store under the new id.
     * @returns The new session id and its effective expiry.
     */
    rotate(sessionId: string, record: SessionRecord): Promise<{ id: string; expiresAt: number }>;

    /**
     * Terminates the session. Unknown ids are a no-op.
     *
     * @param sessionId - The session id.
     * @returns A promise that resolves once deleted.
     */
    delete(sessionId: string): Promise<void>;

    /**
     * Terminates every **live** session belonging to `userId` and returns
     * how many were removed (expired-but-unswept entries are purged without
     * being counted as live). This is the user-wide revocation primitive:
     * the two shipped stores implement it as an indexed sweep (DELETE ... WHERE principal_id = ?); callers that also want outstanding JWTs of
     * the account revoked should bump the account's `tokenVersion` — see
     * `CredentialsAuthAdapter.logoutAll`.
     *
     * Idempotent: an account with no live sessions returns `0`.
     *
     * @param userId - The account id.
     * @returns The number of live sessions removed.
     */
    deleteForUser(userId: string): Promise<number>;
}
