/**
 * Live standalone Redis OIDC stores: pending requests, refresh bindings, and
 * the provider-refresh-token vault, plus namespace isolation. Skipped unless
 * `NDIGO_REDIS_TEST_URL` points at a running standalone Redis.
 */
// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createClient } from '@redis/client';
import { RedisConnection, type RedisClient } from '../../src';
import { RedisOIDCRefreshTokenVault, RedisPendingAuthorizationStore, RedisRefreshTokenStore } from '../../src/oidc';

const url = process.env.NDIGO_REDIS_TEST_URL;
const live = url === undefined ? describe.skip : describe;

live('Redis OIDC stores (live standalone Redis 7.2+)', () => {
    const connections: RedisConnection[] = [];
    const namespaces = new Set<string>();

    async function open(): Promise<{
        connection: RedisConnection;
        namespace: string;
    }> {
        if (url === undefined) throw new Error('NDIGO_REDIS_TEST_URL is required for live tests');
        const namespace = randomUUID();
        namespaces.add(namespace);
        const connection = new RedisConnection({ url });
        connections.push(connection);
        await connection.connect();
        return { connection, namespace };
    }

    afterEach(async () => {
        for (const connection of connections.splice(0)) {
            // oxlint-disable-next-line no-await-in-loop -- close every connection before cleanup
            await connection.destroy();
        }
        if (url === undefined) return;
        const client: RedisClient = createClient({
            url,
            socket: { reconnectStrategy: false },
            disableOfflineQueue: true,
        });
        client.on('error', () => undefined);
        await client.connect();
        try {
            for (const namespace of namespaces) {
                // oxlint-disable-next-line no-await-in-loop -- delete each scanned chunk before continuing the scan
                for await (const keys of client.scanIterator({ MATCH: `ndigo:oidc:${namespace}:*`, COUNT: 128 })) {
                    if (keys.length > 0) await client.del(keys);
                }
            }
        } finally {
            await client.close();
        }
        namespaces.clear();
    });

    it('round-trips pending authorizations and expires them in Redis', async () => {
        const { connection, namespace } = await open();
        const store = new RedisPendingAuthorizationStore({ connection, namespace });
        expect(store.kind).toBe('redis');
        const pending = {
            state: 'state-1',
            nonce: 'nonce-1',
            codeVerifier: 'verifier-1',
            expiresAt: Date.now() + 60_000,
        };
        await store.set('state-1', pending);
        expect(await store.get('state-1')).toEqual(pending);
        await store.delete('state-1');
        expect(await store.get('state-1')).toBeNull();

        await store.set('short', { ...pending, state: 'short', expiresAt: Date.now() + 20 });
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(await store.get('short')).toBeNull();
    });

    it('round-trips refresh bindings and the provider-refresh-token vault', async () => {
        const { connection, namespace } = await open();
        const refresh = new RedisRefreshTokenStore({ connection, namespace });
        const vault = new RedisOIDCRefreshTokenVault({ connection, namespace });

        await refresh.set('hash-1', { subject: 'u1', nonce: 'n1' });
        expect(await refresh.get('hash-1')).toEqual({ subject: 'u1', nonce: 'n1' });
        await refresh.delete('hash-1');
        expect(await refresh.get('hash-1')).toBeNull();

        await vault.set('session-1', 'rt-1');
        expect(await vault.get('session-1')).toBe('rt-1');
        await vault.delete('session-1');
        expect(await vault.get('session-1')).toBeNull();
    });

    it('isolates namespaces sharing one Redis', async () => {
        const first = await open();
        const second = await open();
        const a = new RedisPendingAuthorizationStore(first);
        const b = new RedisPendingAuthorizationStore(second);
        const pending = {
            state: 'same-state',
            nonce: 'nonce',
            codeVerifier: 'verifier',
            expiresAt: Date.now() + 60_000,
        };
        await a.set('same-state', pending);
        expect(await b.get('same-state')).toBeNull();

        const vaultA = new RedisOIDCRefreshTokenVault(first);
        const vaultB = new RedisOIDCRefreshTokenVault(second);
        await vaultA.set('same-session', 'rt-a');
        expect(await vaultB.get('same-session')).toBeNull();
    });
});
