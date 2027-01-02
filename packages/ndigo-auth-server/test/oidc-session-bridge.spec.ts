/**
 * `OIDCSessionBridge` — server-side authorization-code + PKCE exchange,
 * opaque-session issuance with an HttpOnly cookie, protected-route validation,
 * provider refresh rotation, and account mapping. Uses a real local stub
 * identity provider (discovery, JWKS, token + refresh endpoints) and only
 * shipped packages in the consumer-flow test.
 */
// @vitest-environment node
import '@tsmetadata/polyfill';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { SignJWT, exportJWK, exportSPKI, generateKeyPair, importSPKI } from 'jose';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { DefaultPrincipal, authenticated } from '@ndigo/auth-core';
import { HANDLER_MAPPING, getMapping, parameters, queryValue, requestMapping, routeValue } from '@ndigo/dispatcher';
import {
    getNodeRequest,
    ResponseEntity,
    ResponseStatuses,
    SESSION_COOKIE,
    setSessionCookie,
} from '@ndigo/platform-node';
import { bootNodeApp, MockHTTP } from '@ndigo/test';
import type { Route } from '@ndigo/router';
import {
    AuthRouteGuard,
    AuthServer,
    InMemoryOIDCRefreshTokenVault,
    InMemorySessionStore,
    InMemoryUserStore,
    OIDCError,
    OIDCSessionBridge,
    type OIDCAdapterInit,
    type OIDCSessionBridgeInit,
} from '../src';

let server: Server;
let issuerUrl = '';
let privateKey: CryptoKey;
let jwksBody = '';
const noncesByCode = new Map<string, string>();
const tokenRequests: URLSearchParams[] = [];
const refreshRequests: URLSearchParams[] = [];
let refreshOverride: { status: number; body: unknown } | null = null;
let issueRefreshToken = true;
let refreshSequence = 1;

function readBody(req: IncomingMessage): Promise<string> {
    const { promise, resolve } = Promise.withResolvers<string>();
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    return promise;
}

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
    const { publicKey, privateKey: privateK } = await generateKeyPair('RS256', { extractable: true });
    privateKey = privateK;
    const jwk = await exportJWK(await importSPKI(await exportSPKI(publicKey), 'RS256'));
    jwksBody = JSON.stringify({ keys: [{ ...jwk, alg: 'RS256', use: 'sig' }] });

    server = createServer(async (req, res) => {
        const path = req.url?.split('?')[0];
        if (path === '/.well-known/openid-configuration') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    issuer: issuerUrl,
                    authorization_endpoint: `${issuerUrl}/authorize`,
                    token_endpoint: `${issuerUrl}/token`,
                    jwks_uri: `${issuerUrl}/jwks`,
                    end_session_endpoint: `${issuerUrl}/logout`,
                })
            );
        } else if (path === '/jwks') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(jwksBody);
        } else if (path === '/token' && req.method === 'POST') {
            const form = new URLSearchParams(await readBody(req));
            if (form.get('client_secret') !== 'client-secret') {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'invalid_client' }));
                return;
            }
            if (form.get('grant_type') === 'refresh_token') {
                refreshRequests.push(form);
                if (refreshOverride !== null) {
                    res.writeHead(refreshOverride.status, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(refreshOverride.body));
                    return;
                }
                const refreshedToken = await new SignJWT({
                    sub: 'oidc-user',
                    name: 'OIDC User Refreshed',
                    roles: ['user', 'oidc', 'refreshed'],
                    scope: 'openid profile offline_access',
                })
                    .setProtectedHeader({ alg: 'RS256' })
                    .setIssuer(issuerUrl)
                    .setAudience('my-client')
                    .setExpirationTime('1h')
                    .sign(privateKey);
                refreshSequence += 1;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(
                    JSON.stringify({
                        access_token: 'opaque-access-refreshed',
                        id_token: refreshedToken,
                        token_type: 'Bearer',
                        expires_in: 3600,
                        refresh_token: `opaque-rt-${refreshSequence}`,
                    })
                );
                return;
            }
            if (form.get('grant_type') === 'authorization_code') {
                tokenRequests.push(form);
                const nonce = noncesByCode.get(form.get('code') ?? '');
                if (nonce === undefined) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'invalid_grant' }));
                    return;
                }
                const idToken = await new SignJWT({
                    sub: 'oidc-user',
                    name: 'OIDC User',
                    roles: ['user', 'oidc'],
                    nonce,
                })
                    .setProtectedHeader({ alg: 'RS256' })
                    .setIssuer(issuerUrl)
                    .setAudience('my-client')
                    .setExpirationTime('1h')
                    .sign(privateKey);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(
                    JSON.stringify({
                        access_token: 'opaque-access-token',
                        id_token: idToken,
                        token_type: 'Bearer',
                        expires_in: 3600,
                        ...(issueRefreshToken ? { refresh_token: 'opaque-rt-1' } : {}),
                    })
                );
                return;
            }
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
        } else {
            res.writeHead(404).end();
        }
    });
    const port = await listen(server);
    issuerUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
    await close(server);
});

afterEach(() => {
    noncesByCode.clear();
    tokenRequests.length = 0;
    refreshRequests.length = 0;
    refreshOverride = null;
    issueRefreshToken = true;
    refreshSequence = 1;
});

function oidcConfig(overrides: Partial<OIDCAdapterInit> = {}): OIDCAdapterInit {
    return {
        issuer: issuerUrl,
        clientId: 'my-client',
        clientSecret: 'client-secret',
        redirectUri: 'https://app.example.com/auth/oidc/callback',
        scopes: ['openid', 'profile', 'offline_access'],
        prompt: 'consent',
        discovery: true,
        ...overrides,
    };
}

function createBridge(overrides: Partial<OIDCSessionBridgeInit> = {}): {
    bridge: OIDCSessionBridge;
    sessionStore: InMemorySessionStore;
} {
    const sessionStore = new InMemorySessionStore();
    const bridge = new OIDCSessionBridge({
        oidc: oidcConfig(),
        sessionStore,
        refreshTokenVault: new InMemoryOIDCRefreshTokenVault(),
        ...overrides,
    });
    return { bridge, sessionStore };
}

async function completeFlow(
    bridge: OIDCSessionBridge,
    code = 'auth-code'
): Promise<Awaited<ReturnType<OIDCSessionBridge['completeSignIn']>>> {
    const request = await bridge.createAuthorizationRequest();
    noncesByCode.set(code, request.nonce);
    return bridge.completeSignIn(code, request.state);
}

describe('OIDCSessionBridge', () => {
    test('createAuthorizationRequest redirects with state, nonce, PKCE S256, and offline_access consent', async () => {
        const { bridge } = createBridge();
        const request = await bridge.createAuthorizationRequest();
        const url = new URL(request.url);
        expect(url.origin + url.pathname).toBe(`${issuerUrl}/authorize`);
        expect(url.searchParams.get('response_type')).toBe('code');
        expect(url.searchParams.get('client_id')).toBe('my-client');
        expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.com/auth/oidc/callback');
        expect(url.searchParams.get('scope')).toBe('openid profile offline_access');
        expect(url.searchParams.get('prompt')).toBe('consent');
        expect(url.searchParams.get('state')).toBe(request.state);
        expect(url.searchParams.get('nonce')).toBe(request.nonce);
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    test('completeSignIn verifies the ID token, issues an opaque session, and keeps the refresh token server-side', async () => {
        const { bridge, sessionStore } = createBridge();
        const result = await completeFlow(bridge);

        expect(result.principal.id).toBe('oidc-user');
        expect(result.principal.name).toBe('OIDC User');
        expect(result.principal.hasRole('oidc')).toBe(true);
        expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(result.expiresAt).toBeGreaterThan(Date.now());
        expect(result.refreshTokenCaptured).toBe(true);
        expect(JSON.stringify(result)).not.toContain('opaque-rt-1');

        expect((await bridge.validate(result.token))?.id).toBe('oidc-user');
        expect(await bridge.validate('unknown-session')).toBeNull();
        expect((await sessionStore.get(result.token))?.principal.id).toBe('oidc-user');

        const form = tokenRequests.at(-1);
        expect(form?.get('grant_type')).toBe('authorization_code');
        expect(form?.get('code')).toBe('auth-code');
        expect(form?.get('redirect_uri')).toBe('https://app.example.com/auth/oidc/callback');
        expect(form?.get('client_secret')).toBe('client-secret');
        expect(form?.get('code_verifier')).toBeTruthy();
    });

    test('state is single-use and direct credential authentication is rejected', async () => {
        const { bridge } = createBridge();
        const request = await bridge.createAuthorizationRequest();
        noncesByCode.set('once', request.nonce);
        await bridge.completeSignIn('once', request.state);

        await expect(bridge.completeSignIn('once', request.state)).rejects.toMatchObject({ code: 'invalid_state' });
        await expect(bridge.completeSignIn('code', 'never-issued')).rejects.toMatchObject({ code: 'invalid_state' });
        await expect(bridge.completeSignIn('', request.state)).rejects.toMatchObject({ code: 'invalid_state' });
        await expect(bridge.authenticate({})).rejects.toThrow(/direct credential authentication/);
    });

    test('refresh exchanges the server-held provider token, rotates the session, and updates the principal', async () => {
        const { bridge, sessionStore } = createBridge();
        const result = await completeFlow(bridge);

        const refreshed = await bridge.refresh(result.token);
        expect(refreshed.principal?.name).toBe('OIDC User Refreshed');
        expect(refreshed.principal?.hasRole('refreshed')).toBe(true);
        expect(refreshed.token).not.toBe(result.token);
        expect(refreshed.expiresAt).toEqual(expect.any(Number));
        expect(refreshRequests.at(-1)?.get('refresh_token')).toBe('opaque-rt-1');
        expect(refreshRequests.at(-1)?.get('client_secret')).toBe('client-secret');

        expect(await bridge.validate(result.token)).toBeNull();
        expect((await bridge.validate(refreshed.token ?? ''))?.name).toBe('OIDC User Refreshed');
        expect((await sessionStore.get(refreshed.token ?? ''))?.principal.name).toBe('OIDC User Refreshed');

        const second = await bridge.refresh(refreshed.token ?? '');
        expect(refreshRequests.at(-1)?.get('refresh_token')).toBe('opaque-rt-2');
        expect(second.token).not.toBe(refreshed.token);
    });

    test('refresh surfaces provider rejections as invalid_token and unavailable tokens as invalid_token', async () => {
        const { bridge } = createBridge();
        const result = await completeFlow(bridge);
        refreshOverride = { status: 400, body: { error: 'invalid_grant' } };
        await expect(bridge.refresh(result.token)).rejects.toMatchObject({ code: 'invalid_token' });

        refreshOverride = null;
        issueRefreshToken = false;
        const noRefresh = await completeFlow(bridge, 'no-refresh');
        expect(noRefresh.refreshTokenCaptured).toBe(false);
        await expect(bridge.refresh(noRefresh.token)).rejects.toMatchObject({ code: 'invalid_token' });
    });

    test('logout deletes the session and the server-held provider refresh token', async () => {
        const { bridge } = createBridge();
        const result = await completeFlow(bridge);
        await bridge.logout(result.token);
        expect(await bridge.validate(result.token)).toBeNull();
        await expect(bridge.refresh(result.token)).rejects.toMatchObject({ code: 'invalid_token' });
        // A second logout is idempotent.
        await expect(bridge.logout(result.token)).resolves.toBeUndefined();
    });

    test('optional account mapping and user-store checks fail closed', async () => {
        const userStore = new InMemoryUserStore([
            { id: 'oidc-user', username: 'oidc-user', passwordHash: null, roles: ['user'], tokenVersion: 4 },
        ]);
        const seen: string[] = [];
        const { bridge, sessionStore } = createBridge({
            userStore,
            resolvePrincipal: (principal) => {
                seen.push(principal.id);
                return new DefaultPrincipal(principal.id, 'Mapped User', ['mapped'], principal.scopes);
            },
        });
        const result = await completeFlow(bridge);
        expect(seen).toEqual(['oidc-user']);
        expect(result.principal.name).toBe('Mapped User');
        expect(result.principal.hasRole('mapped')).toBe(true);
        expect((await sessionStore.get(result.token))?.tokenVersion).toBe(4);

        const disabled = new InMemoryUserStore([
            { id: 'oidc-user', username: 'oidc-user', passwordHash: null, disabled: true },
        ]);
        const disabledBridge = createBridge({ userStore: disabled }).bridge;
        await expect(completeFlow(disabledBridge, 'disabled-code')).rejects.toMatchObject({ code: 'invalid_token' });
        const rejectingBridge = createBridge({ resolvePrincipal: () => null }).bridge;
        await expect(completeFlow(rejectingBridge, 'rejected-code')).rejects.toMatchObject({ code: 'invalid_token' });
    });

    test('a consumer controller using only shipped packages sets an HttpOnly session cookie usable by protected routes', async () => {
        let activeBridge: OIDCSessionBridge;
        let activeAuthServer: AuthServer;
        let activeApp: ReturnType<typeof bootNodeApp> | null = null;

        @requestMapping('/auth/oidc')
        class TestOIDCController {
            @getMapping('/start')
            async start() {
                const request = await activeBridge.createAuthorizationRequest();
                return ResponseEntity.redirect(request.url);
            }

            @getMapping('/callback')
            @parameters({ code: queryValue('code'), state: queryValue('state'), route: routeValue() })
            async callback(code: string | null, state: string | null, route: Route) {
                if (typeof code !== 'string' || code.length === 0 || typeof state !== 'string' || state.length === 0) {
                    return new ResponseEntity({ error: 'missing_code' }, ResponseStatuses.BAD_REQUEST);
                }
                try {
                    const result = await activeBridge.completeSignIn(code, state);
                    setSessionCookie(route, result.token);
                    return ResponseEntity.ok({
                        id: result.principal.id,
                        refreshTokenCaptured: result.refreshTokenCaptured,
                    });
                } catch (error) {
                    if (error instanceof OIDCError && error.code === 'invalid_state') {
                        return new ResponseEntity({ error: 'invalid_state' }, ResponseStatuses.UNAUTHORIZED);
                    }
                    return new ResponseEntity({ error: 'exchange_failed' }, ResponseStatuses.UNAUTHORIZED);
                }
            }
        }

        @requestMapping('/private')
        class TestPrivateController {
            @authenticated
            @getMapping('/me')
            me() {
                return { id: 'protected' };
            }
        }

        const { bridge } = createBridge();
        activeBridge = bridge;
        activeAuthServer = new AuthServer().register(bridge);
        activeApp = bootNodeApp([TestOIDCController, TestPrivateController]);
        try {
            const mapping = activeApp.context.getValue(HANDLER_MAPPING);
            const sessionToken = (route: Route): string | null =>
                getNodeRequest(route)?.cookies?.[SESSION_COOKIE] ?? null;
            mapping.interceptors.push(
                new AuthRouteGuard(activeAuthServer, sessionToken, 'oidc', { wwwAuthenticate: null })
            );
            const http = new MockHTTP(activeApp);

            const start = await http.get('/auth/oidc/start').exec();
            expect(start.response.status).toBe(302);
            const location = start.response.headers['location'];
            expect(typeof location).toBe('string');
            const authorize = new URL(location as string);
            const state = authorize.searchParams.get('state');
            const nonce = authorize.searchParams.get('nonce');
            expect(state).toBeTruthy();
            expect(nonce).toBeTruthy();
            noncesByCode.set('cookie-code', nonce as string);

            const callback = await http
                .get('/auth/oidc/callback')
                .query({ code: 'cookie-code', state: state as string })
                .exec();
            expect(callback.response.status).toBe(200);
            expect(callback.json()).toMatchObject({ id: 'oidc-user', refreshTokenCaptured: true });
            const rawSetCookie = callback.response.headers['set-cookie'];
            const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie[0] : rawSetCookie;
            expect(typeof setCookie).toBe('string');
            expect(setCookie).toContain(`${SESSION_COOKIE}=`);
            expect(setCookie).toContain('HttpOnly');
            expect(setCookie).toContain('Secure');
            const cookieValue = new RegExp(`(?:^| )${SESSION_COOKIE}=([^;]+)`).exec(setCookie as string)?.[1];
            expect(cookieValue).toBeTruthy();

            const anonymous = await http.get('/private/me').exec();
            expect(anonymous.response.status).toBe(401);
            const protectedResult = await http
                .get('/private/me')
                .cookies({ [SESSION_COOKIE]: cookieValue as string })
                .exec();
            expect(protectedResult.response.status).toBe(200);
            expect(protectedResult.json()).toEqual({ id: 'protected' });
        } finally {
            activeApp?.close();
        }
    });
});
