/**
 * `OIDCAdapter.getCspConnectSources` / `resolveOidcConnectSources` — the
 * origins a browser OIDC app must add to CSP `connect-src`, including
 * cross-origin endpoints advertised by discovery.
 */
// @vitest-environment node
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { OIDCAdapter, OIDCError, resolveOidcConnectSources } from '../src/index';

let server: Server;
let issuerUrl = '';
let discoveryRequests = 0;

function listen(serverToBind: Server): Promise<number> {
    const { promise, resolve } = Promise.withResolvers<void>();
    serverToBind.listen(0, '127.0.0.1', resolve);
    return promise.then(() => (serverToBind.address() as { port: number }).port);
}

function close(serverToClose: Server): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    serverToClose.close(() => resolve());
    return promise;
}

beforeAll(async () => {
    server = createServer((req, res) => {
        if (req.url === '/.well-known/openid-configuration') {
            discoveryRequests += 1;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    issuer: issuerUrl,
                    authorization_endpoint: `${issuerUrl}/authorize`,
                    token_endpoint: 'https://tokens.other-example.com/oauth/token',
                    jwks_uri: 'https://keys.other-example.com/.well-known/jwks.json',
                    end_session_endpoint: 'https://logout.other-example.com/session/end',
                })
            );
            return;
        }
        res.writeHead(404).end();
    });
    const port = await listen(server);
    issuerUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
    await close(server);
});

describe('OIDC CSP connect sources', () => {
    test('includes the issuer origin and every cross-origin discovery endpoint', async () => {
        discoveryRequests = 0;
        const sources = await resolveOidcConnectSources({
            issuer: issuerUrl,
            clientId: 'my-client',
            redirectUri: 'https://app.example.com/auth/oidc/callback',
            discovery: true,
        });
        expect(sources).toEqual(
            [
                issuerUrl,
                'https://tokens.other-example.com',
                'https://keys.other-example.com',
                'https://logout.other-example.com',
            ].sort()
        );
        expect(discoveryRequests).toBe(1);

        const adapter = new OIDCAdapter({
            issuer: issuerUrl,
            clientId: 'my-client',
            redirectUri: 'https://app.example.com/auth/oidc/callback',
            discovery: true,
        });
        expect(await adapter.getCspConnectSources()).toEqual(sources);
    });

    test('includes a pinned jwksUrl origin without fetching discovery', async () => {
        const sources = await resolveOidcConnectSources({
            issuer: 'https://issuer.example.com',
            clientId: 'my-client',
            redirectUri: 'https://app.example.com/auth/oidc/callback',
            jwksUrl: 'https://keys.example.com/jwks',
        });
        expect(sources).toEqual(['https://issuer.example.com', 'https://keys.example.com']);
    });

    test('rejects an untrusted non-loopback HTTP jwksUrl', async () => {
        await expect(
            resolveOidcConnectSources({
                issuer: 'https://issuer.example.com',
                clientId: 'my-client',
                redirectUri: 'https://app.example.com/auth/oidc/callback',
                jwksUrl: 'http://keys.example.com/jwks',
            })
        ).rejects.toMatchObject({ code: 'configuration' });
        await expect(
            resolveOidcConnectSources({
                issuer: 'https://issuer.example.com',
                clientId: 'my-client',
                redirectUri: 'https://app.example.com/auth/oidc/callback',
                jwksUrl: 'http://keys.example.com/jwks',
            })
        ).rejects.toBeInstanceOf(OIDCError);
    });
});
