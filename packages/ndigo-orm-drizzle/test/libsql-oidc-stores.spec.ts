/**
 * Durable libSQL OIDC stores: pending authorization requests, refresh-token
 * bindings, and the server-side provider-refresh-token vault — persistence,
 * expiry, caps, idempotent DDL, and owned/borrowed lifecycle.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { afterEach, describe, expect, test } from 'vitest';
import {
    LibSQLOIDCRefreshTokenVault,
    LibSQLPendingAuthorizationStore,
    LibSQLRefreshTokenStore,
    ndigoOidcStatements,
} from '../src/index';

const stores: Array<{
    destroy(): Promise<void>;
}> = [];
const clients: Client[] = [];
const directories: string[] = [];

afterEach(async () => {
    for (const store of stores) {
        // oxlint-disable-next-line no-await-in-loop -- close every store before its borrowed client
        await store.destroy();
    }
    for (const client of clients) client.close();
    for (const directory of directories) {
        // oxlint-disable-next-line no-await-in-loop -- isolated file handles must be released before directory cleanup
        await rm(directory, { recursive: true, force: true });
    }
    stores.length = clients.length = directories.length = 0;
});

function memory(): Client {
    const client = createClient({ url: ':memory:' });
    clients.push(client);
    return client;
}

async function fileUrl(name = 'oidc.db'): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'ndigo-oidc-'));
    directories.push(directory);
    return `file:${join(directory, name)}`;
}

describe('libSQL OIDC stores', () => {
    test('pending authorizations round-trip, expire on read, and evict the oldest at the cap', async () => {
        let now = 1_000;
        const client = memory();
        const store = new LibSQLPendingAuthorizationStore({ client, clock: () => now, maxEntries: 2 });
        stores.push(store);

        const first = { state: 'state-1', nonce: 'nonce-1', codeVerifier: 'verifier-1', expiresAt: 10_000 };
        await store.set('state-1', first);
        expect(await store.get('state-1')).toEqual(first);

        await store.set('state-2', { ...first, state: 'state-2', nonce: 'nonce-2' });
        now = 1_100;
        await store.set('state-3', { ...first, state: 'state-3', nonce: 'nonce-3' });
        expect(await store.get('state-1')).toBeNull();
        expect((await store.get('state-2'))?.nonce).toBe('nonce-2');
        expect((await store.get('state-3'))?.nonce).toBe('nonce-3');

        now = 10_001;
        expect(await store.get('state-2')).toBeNull();
        expect(await store.get('state-3')).toBeNull();
        await store.delete('state-2'); // unknown/deleted is a no-op
        expect(await store.get('missing')).toBeNull();
    });

    test('refresh-token bindings round-trip with optional nonce and evict the oldest at the cap', async () => {
        let now = 1_000;
        const client = memory();
        const store = new LibSQLRefreshTokenStore({ client, clock: () => now, maxEntries: 2 });
        stores.push(store);

        await store.set('hash-1', { subject: 'u1', nonce: 'nonce-1' });
        expect(await store.get('hash-1')).toEqual({ subject: 'u1', nonce: 'nonce-1' });
        await store.set('hash-1', { subject: 'u1-updated' });
        expect(await store.get('hash-1')).toEqual({ subject: 'u1-updated' });

        now = 1_100;
        await store.set('hash-2', { subject: 'u2' });
        now = 1_200;
        await store.set('hash-3', { subject: 'u3' });
        expect(await store.get('hash-1')).toBeNull();
        expect((await store.get('hash-2'))?.subject).toBe('u2');
        expect((await store.get('hash-3'))?.subject).toBe('u3');

        await store.delete('hash-2');
        expect(await store.get('hash-2')).toBeNull();
        await store.delete('hash-2');
    });

    test('the refresh-token vault round-trips, replaces, deletes, and evicts oldest entries', async () => {
        let now = 1_000;
        const client = memory();
        const vault = new LibSQLOIDCRefreshTokenVault({ client, clock: () => now, maxEntries: 2 });
        stores.push(vault);

        await vault.set('session-1', 'rt-1');
        expect(await vault.get('session-1')).toBe('rt-1');
        await vault.set('session-1', 'rt-2');
        expect(await vault.get('session-1')).toBe('rt-2');

        now = 1_100;
        await vault.set('session-2', 'rt-b');
        now = 1_200;
        await vault.set('session-3', 'rt-c');
        expect(await vault.get('session-1')).toBeNull();
        expect(await vault.get('session-2')).toBe('rt-b');
        expect(await vault.get('session-3')).toBe('rt-c');

        await vault.delete('session-2');
        expect(await vault.get('session-2')).toBeNull();
        await vault.delete('session-2');
    });

    test('durable file stores share state across instances and survive reopen', async () => {
        const url = await fileUrl();
        const pendingA = new LibSQLPendingAuthorizationStore({ url });
        const refreshA = new LibSQLRefreshTokenStore({ url });
        const vaultA = new LibSQLOIDCRefreshTokenVault({ url });
        stores.push(pendingA, refreshA, vaultA);

        await pendingA.set('shared-state', {
            state: 'shared-state',
            nonce: 'shared-nonce',
            codeVerifier: 'shared-verifier',
            expiresAt: Date.now() + 60_000,
        });
        await refreshA.set('shared-hash', { subject: 'u1', nonce: 'n1' });
        await vaultA.set('shared-session', 'rt-shared');
        await pendingA.destroy();
        await refreshA.destroy();
        await vaultA.destroy();

        const pendingB = new LibSQLPendingAuthorizationStore({ url });
        const refreshB = new LibSQLRefreshTokenStore({ url });
        const vaultB = new LibSQLOIDCRefreshTokenVault({ url });
        stores.push(pendingB, refreshB, vaultB);
        expect((await pendingB.get('shared-state'))?.nonce).toBe('shared-nonce');
        expect(await refreshB.get('shared-hash')).toEqual({ subject: 'u1', nonce: 'n1' });
        expect(await vaultB.get('shared-session')).toBe('rt-shared');
    });

    test('the exported DDL provisions all OIDC tables idempotently', async () => {
        const client = memory();
        for (const sql of ndigoOidcStatements()) {
            // oxlint-disable-next-line no-await-in-loop -- DDL statements run in declaration order
            await client.execute(sql);
        }
        for (const sql of ndigoOidcStatements()) {
            // oxlint-disable-next-line no-await-in-loop -- second pass proves idempotence
            await client.execute(sql);
        }
        const tables = await client.execute(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ndigo_oidc_%' ORDER BY name`
        );
        expect(tables.rows.map((row) => row[0])).toEqual([
            'ndigo_oidc_pending_authorizations',
            'ndigo_oidc_refresh_bindings',
            'ndigo_oidc_session_refresh_tokens',
        ]);
    });

    test('borrowed clients stay open after destroy; closed stores reject operations; invalid caps fail loud', async () => {
        const client = memory();
        const vault = new LibSQLOIDCRefreshTokenVault({ client });
        stores.push(vault);
        await vault.set('session-1', 'rt-1');
        await vault.destroy();
        await vault.destroy();
        expect(await client.execute('SELECT 1')).toBeDefined();
        await expect(vault.get('session-1')).rejects.toThrow(/closed/);
        await expect(vault.set('session-2', 'rt-2')).rejects.toThrow(/closed/);
        await expect(vault.delete('session-1')).rejects.toThrow(/closed/);
        expect(() => new LibSQLPendingAuthorizationStore({ maxEntries: 0 })).toThrow(RangeError);
        expect(() => new LibSQLRefreshTokenStore({ maxEntries: 1.5 })).toThrow(RangeError);
    });
});
