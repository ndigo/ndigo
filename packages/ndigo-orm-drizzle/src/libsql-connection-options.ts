/**
 * Shared libSQL connection options for `DrizzleDataSource` and the libSQL
 * stores (the connection URL, auth token, native busy timeout, and pool cap).
 *
 * @example
 * ```ts
 * const options: LibSQLConnectionOptions = {
 *     url: 'file:./app.db',
 *     timeout: 100,
 *     concurrency: 4,
 * };
 * ```
 */
export interface LibSQLConnectionOptions {
    /**
     * LibSQL URL (`'file:./app.db'`, `':memory:'`, remote `libsql://` URL).
     * Defaults to `':memory:'` when omitted.
     */
    url?: string;
    /** Authentication token for remote libsql servers. */
    authToken?: string;
    /**
     * Native busy timeout in milliseconds for local `file:` databases
     * (default `0` — fail immediately with `SQLITE_BUSY`). Applied by libSQL
     * to **every** connection in the client pool, including connections
     * opened later for `transaction()`. **Keep this small (or 0):** the
     * native wait is synchronous and blocks the Node event loop, so a large
     * value deadlocks a same-process sibling writer whose commit runs from a
     * timer. The libSQL stores retry `SQLITE_BUSY` in JavaScript with an
     * event-loop-yielding pause (see `busyRetry`).
     */
    timeout?: number;
    /**
     * Maximum connections the client opens for local `file:` databases
     * (libSQL default `20`; `0` removes the cap). Also the libSQL pool's
     * concurrent-request limit. Lower it for embedded/low-memory deployments
     * sharing one file; every connection inherits `timeout` and any pragma
     * configured at the client.
     */
    concurrency?: number;
}
