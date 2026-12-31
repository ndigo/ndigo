/**
 * Internal factory for owned libSQL clients: applies the shared connection
 * options (`url`, `authToken`, `timeout`, `concurrency`) consistently.
 */
import { createClient, type Client } from '@libsql/client';
import type { LibSQLConnectionOptions } from './libsql-connection-options';

/**
 * Creates an owned libSQL client from the shared connection options.
 *
 * @param options - URL/auth token plus native `timeout` and `concurrency`.
 * @returns A new client; the caller owns and closes it.
 */
export function createLibSQLClient(options: LibSQLConnectionOptions): Client {
    const { url = ':memory:', authToken, timeout, concurrency } = options;
    return createClient({
        url,
        ...(authToken !== undefined ? { authToken } : {}),
        ...(timeout !== undefined ? { timeout } : {}),
        ...(concurrency !== undefined ? { concurrency } : {}),
    });
}
