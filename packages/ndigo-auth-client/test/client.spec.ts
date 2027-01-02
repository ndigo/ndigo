/**
 */
import { describe, test, expect, beforeEach } from 'vitest';
import { AuthClient } from '../src/client';
import { AuthRegistry, AuthAdapter, Principal, type AuthResult } from '@ndigo/auth-core';

function createMockAdapter(
    id: string,
    authResult: AuthResult | null = null,
    validateResult: Principal | null = null,
    refreshResult: AuthResult | null = null
): AuthAdapter {
    // Null auth/refresh results only fill unused parameters; fall back to a
    // failed-result shape to honor the adapter's non-null return contract.
    const nullResult: AuthResult = { principal: null, token: null, expiresAt: null };
    return {
        id,
        validate: async () => validateResult,
        authenticate: async () => authResult ?? nullResult,
        refresh: async () => refreshResult ?? nullResult,
        logout: async () => {},
    };
}

function createMockPrincipal(id = '1', name = 'Test', roles: string[] = ['user'], scopes: string[] = []): Principal {
    return {
        id,
        name,
        roles,
        scopes,
        hasRole: (role: string) => roles.includes(role),
        hasAnyRole: (...r: string[]) => r.some((role) => roles.includes(role)),
        hasScope: (scope: string) => scopes.includes(scope),
        hasAnyScope: (...s: string[]) => s.some((scope) => scopes.includes(scope)),
    };
}

describe('AuthClient', () => {
    let client: AuthClient;

    beforeEach(() => {
        AuthRegistry.clear();
        client = new AuthClient();
    });

    describe('initial state', () => {
        test('starts unauthenticated', () => {
            expect(client.isAuthenticated).toBe(false);
        });

        test('starts with null principal', () => {
            expect(client.principal).toBeNull();
        });

        test('starts with null token', () => {
            expect(client.state.token).toBeNull();
        });

        test('starts with null expiresAt', () => {
            expect(client.state.expiresAt).toBeNull();
        });

        test('state returns full state object', () => {
            const state = client.state;
            expect(state.isAuthenticated).toBe(false);
            expect(state.principal).toBeNull();
            expect(state.token).toBeNull();
            expect(state.expiresAt).toBeNull();
        });
    });

    describe('authenticate', () => {
        test('throws error when adapter not found', async () => {
            await expect(client.authenticate('nonexistent', {})).rejects.toThrow(
                "Authentication adapter 'nonexistent' not found"
            );
        });

        test('updates state on successful authentication', async () => {
            const principal = createMockPrincipal('42', 'Alice', ['admin']);
            const mockAdapter = createMockAdapter('jwt', {
                principal,
                token: 'access-token',
                expiresAt: Date.now() + 3600000,
            });
            AuthRegistry.register(mockAdapter);

            const result = await client.authenticate('jwt', { username: 'alice', password: 'secret' });

            expect(result.principal).toBe(principal);
            expect(result.token).toBe('access-token');
            expect(client.isAuthenticated).toBe(true);
            expect(client.principal).toBe(principal);
            expect(client.state.token).toBe('access-token');
            // The mock's expiresAt was captured before the async round-trip;
            // allow the millisecond to tick between capture and assertion.
            expect(client.state.expiresAt).toBeGreaterThanOrEqual(Date.now() + 3600000 - 1000);
        });

        test('sets unauthenticated state when principal is null', async () => {
            const mockAdapter = createMockAdapter('jwt', {
                principal: null,
                token: null,
                expiresAt: null,
            });
            AuthRegistry.register(mockAdapter);

            const result = await client.authenticate('jwt', { username: 'wrong', password: 'wrong' });

            expect(result.principal).toBeNull();
            expect(client.isAuthenticated).toBe(false);
            expect(client.principal).toBeNull();
        });

        test('returns the auth result', async () => {
            const principal = createMockPrincipal();
            const mockAdapter = createMockAdapter('jwt', {
                principal,
                token: 'tok',
                expiresAt: 12345,
            });
            AuthRegistry.register(mockAdapter);

            const result = await client.authenticate('jwt', {});
            expect(result).toEqual({ principal, token: 'tok', expiresAt: 12345 });
        });
    });

    describe('validate', () => {
        test('returns null when no token stored', async () => {
            const result = await client.validate('jwt');
            expect(result).toBeNull();
        });

        test('throws error when adapter not found (after setting token via init)', async () => {
            // First set a token using init
            const principal = createMockPrincipal();
            const mockAdapter = createMockAdapter('jwt', null, principal);
            AuthRegistry.register(mockAdapter);
            await client.init('jwt', 'stored-token');

            // Now clear the adapter and try validate with a different (nonexistent) adapter
            AuthRegistry.clear();
            await expect(client.validate('nonexistent')).rejects.toThrow(
                "Authentication adapter 'nonexistent' not found"
            );
        });

        test('updates state when validation succeeds', async () => {
            const principal = createMockPrincipal('99', 'Bob');
            const mockAdapter = createMockAdapter('jwt', null, principal);
            AuthRegistry.register(mockAdapter);

            // Use init to set the token
            await client.init('jwt', 'valid-token');

            const result = await client.validate('jwt');

            expect(result).toBe(principal);
            expect(client.isAuthenticated).toBe(true);
            expect(client.principal).toBe(principal);
        });

        test('logs out when validation fails', async () => {
            // First authenticate to set state
            const principal = createMockPrincipal();
            const authAdapter = createMockAdapter('jwt', {
                principal,
                token: 'valid-token',
                expiresAt: null,
            });
            AuthRegistry.register(authAdapter);
            await client.authenticate('jwt', {});

            expect(client.isAuthenticated).toBe(true);

            // Now validate with an adapter that returns null (token expired/invalid)
            const staleAdapter = createMockAdapter('jwt', null, null);
            AuthRegistry.clear();
            AuthRegistry.register(staleAdapter);

            const result = await client.validate('jwt');

            expect(result).toBeNull();
            expect(client.isAuthenticated).toBe(false);
            expect(client.principal).toBeNull();
        });
    });

    describe('refresh', () => {
        test('throws error when no token to refresh', async () => {
            await expect(client.refresh('jwt')).rejects.toThrow('No token to refresh');
        });

        test('throws error when adapter not found (after setting token via authenticate)', async () => {
            const principal = createMockPrincipal();
            const mockAdapter = createMockAdapter('jwt', {
                principal,
                token: 'stored-token',
                expiresAt: null,
            });
            AuthRegistry.register(mockAdapter);
            await client.authenticate('jwt', {});

            AuthRegistry.clear();
            await expect(client.refresh('nonexistent')).rejects.toThrow(
                "Authentication adapter 'nonexistent' not found"
            );
        });

        test('updates state with refreshed result', async () => {
            const newPrincipal = createMockPrincipal('1', 'Refreshed');
            const mockAdapter = createMockAdapter(
                'jwt',
                {
                    principal: createMockPrincipal('1', 'Initial'),
                    token: 'initial-token',
                    expiresAt: Date.now() + 3600000,
                },
                null,
                {
                    principal: newPrincipal,
                    token: 'new-token',
                    expiresAt: Date.now() + 7200000,
                }
            );
            AuthRegistry.register(mockAdapter);

            // Use authenticate to set the initial token
            await client.authenticate('jwt', {});

            const result = await client.refresh('jwt');

            expect(result.principal).toBe(newPrincipal);
            expect(client.state.token).toBe('new-token');
            expect(client.principal).toBe(newPrincipal);
        });
    });

    describe('logout', () => {
        test('calls adapter logout when token exists', async () => {
            let logoutCalled = false;
            let capturedToken = '';
            const mockAdapter: AuthAdapter = {
                id: 'jwt',
                validate: async () => null,
                authenticate: async () => ({
                    principal: createMockPrincipal(),
                    token: 'my-token',
                    expiresAt: null,
                }),
                refresh: async () => ({ principal: null, token: null, expiresAt: null }),
                logout: async (token: string) => {
                    logoutCalled = true;
                    capturedToken = token;
                },
            };
            AuthRegistry.register(mockAdapter);

            // Use authenticate to set the token
            await client.authenticate('jwt', {});
            await client.logout('jwt');

            expect(logoutCalled).toBe(true);
            expect(capturedToken).toBe('my-token');
            expect(client.isAuthenticated).toBe(false);
            expect(client.principal).toBeNull();
        });

        test('clears state even when adapter is not registered', async () => {
            // First authenticate to set state
            const principal = createMockPrincipal();
            const mockAdapter = createMockAdapter('jwt', {
                principal,
                token: 'my-token',
                expiresAt: null,
            });
            AuthRegistry.register(mockAdapter);
            await client.authenticate('jwt', {});

            // Clear adapters and logout
            AuthRegistry.clear();
            await client.logout('jwt');

            expect(client.isAuthenticated).toBe(false);
            expect(client.principal).toBeNull();
        });

        test('does not call adapter logout when no token', async () => {
            let logoutCalled = false;
            const mockAdapter: AuthAdapter = {
                id: 'jwt',
                validate: async () => null,
                authenticate: async () => ({ principal: null, token: null, expiresAt: null }),
                refresh: async () => ({ principal: null, token: null, expiresAt: null }),
                logout: async () => {
                    logoutCalled = true;
                },
            };
            AuthRegistry.register(mockAdapter);

            await client.logout('jwt');

            expect(logoutCalled).toBe(false);
        });
    });

    describe('init', () => {
        test('sets token and validates', async () => {
            const principal = createMockPrincipal('1', 'InitUser');
            const mockAdapter = createMockAdapter('jwt', null, principal);
            AuthRegistry.register(mockAdapter);

            await client.init('jwt', 'stored-token');

            expect(client.isAuthenticated).toBe(true);
            expect(client.principal).toBe(principal);
            expect(client.state.token).toBe('stored-token');
        });

        test('leaves unauthenticated when validation fails', async () => {
            const mockAdapter = createMockAdapter('jwt', null, null);
            AuthRegistry.register(mockAdapter);

            await client.init('jwt', 'bad-token');

            expect(client.isAuthenticated).toBe(false);
            expect(client.principal).toBeNull();
        });
    });

    describe('applyResult', () => {
        test('adopts an out-of-band verified result without re-validating and notifies', () => {
            const principal = createMockPrincipal('7', 'Applied');
            let validateCalled = false;
            AuthRegistry.register({
                id: 'oidc',
                validate: async () => {
                    validateCalled = true;
                    return null;
                },
                authenticate: async () => ({ principal: null, token: null, expiresAt: null }),
                refresh: async () => ({ principal: null, token: null, expiresAt: null }),
                logout: async () => {},
            });
            const states: Array<{ isAuthenticated: boolean; token: string | null; expiresAt: number | null }> = [];
            client.onChange((state) =>
                states.push({ isAuthenticated: state.isAuthenticated, token: state.token, expiresAt: state.expiresAt })
            );

            client.applyResult({ principal, token: 'at-1', expiresAt: 5000, refreshToken: 'rt-1' });

            expect(validateCalled).toBe(false);
            expect(client.isAuthenticated).toBe(true);
            expect(client.principal).toBe(principal);
            expect(client.state).toEqual({
                isAuthenticated: true,
                principal,
                token: 'at-1',
                expiresAt: 5000,
            });
            expect(states).toEqual([{ isAuthenticated: true, token: 'at-1', expiresAt: 5000 }]);

            client.applyResult({ principal: null, token: null, expiresAt: null });
            expect(client.isAuthenticated).toBe(false);
            expect(client.principal).toBeNull();
            expect(states).toHaveLength(2);
        });

        test('validate uses the ID token from an OIDC result while state keeps the access token', async () => {
            const principal = createMockPrincipal('9', 'Validated');
            const seen: string[] = [];
            AuthRegistry.register({
                id: 'oidc',
                validate: async (token) => {
                    seen.push(token);
                    return token === 'id-token' ? principal : null;
                },
                authenticate: async () => ({ principal: null, token: null, expiresAt: null }),
                refresh: async () => ({ principal: null, token: null, expiresAt: null }),
                logout: async () => {},
            });

            client.applyResult({
                principal,
                token: 'opaque-access-token',
                expiresAt: 5000,
                idToken: 'id-token',
                refreshToken: 'rt-1',
            });

            expect(await client.validate('oidc')).toBe(principal);
            expect(seen).toEqual(['id-token']);
            expect(client.state.token).toBe('opaque-access-token');
            expect(client.isAuthenticated).toBe(true);
        });

        test('seeds the refresh token and expiry so refresh uses it and updates state', async () => {
            const principal = createMockPrincipal('8', 'Refreshable');
            const seen: string[] = [];
            AuthRegistry.register({
                id: 'oidc',
                validate: async () => null,
                authenticate: async () => ({ principal: null, token: null, expiresAt: null }),
                refresh: async (token) => {
                    seen.push(token);
                    return { principal, token: 'at-2', expiresAt: 9000, refreshToken: 'rt-2' };
                },
                logout: async () => {},
            });

            client.applyResult({ principal, token: 'at-1', expiresAt: 1000, refreshToken: 'rt-1' });
            expect(client.state.expiresAt).toBe(1000);

            await client.refresh('oidc');

            expect(seen).toEqual(['rt-1']);
            expect(client.state).toEqual({
                isAuthenticated: true,
                principal,
                token: 'at-2',
                expiresAt: 9000,
            });
            // The rotated token replaces the seeded one on the next refresh.
            await client.refresh('oidc');
            expect(seen).toEqual(['rt-1', 'rt-2']);
        });
    });

    describe('refresh-token capture (rotation-capable adapters)', () => {
        function createRefreshAdapter(authenticateResult: AuthResult): { adapter: AuthAdapter; seen: string[] } {
            const seen: string[] = [];
            const adapter: AuthAdapter = {
                id: 'oidc',
                validate: async () => null,
                authenticate: async () => authenticateResult,
                refresh: async (token) => {
                    seen.push(token);
                    return {
                        principal: authenticateResult.principal,
                        token: 'at-rotated',
                        expiresAt: null,
                        refreshToken: 'rt-2',
                    };
                },
                logout: async () => {},
            };
            return { adapter, seen };
        }

        test('presents the captured refresh token and captures the rotation', async () => {
            const principal = createMockPrincipal();
            const { adapter, seen } = createRefreshAdapter({
                principal,
                token: 'at-1',
                expiresAt: null,
                refreshToken: 'rt-1',
            });
            AuthRegistry.register(adapter);

            await client.authenticate('oidc', {});
            await client.refresh('oidc');

            expect(seen).toEqual(['rt-1']);
            expect(client.state.token).toBe('at-rotated');

            // The rotated token from the result replaces the previous one.
            await client.refresh('oidc');
            expect(seen).toEqual(['rt-1', 'rt-2']);
        });

        test('falls back to the session token when no refresh token was issued', async () => {
            const principal = createMockPrincipal();
            const { adapter, seen } = createRefreshAdapter({
                principal,
                token: 'at-1',
                expiresAt: null,
                refreshToken: null,
            });
            AuthRegistry.register(adapter);

            await client.authenticate('oidc', {});
            await client.refresh('oidc');

            expect(seen).toEqual(['at-1']);
        });

        test('logout clears the captured refresh token', async () => {
            const principal = createMockPrincipal();
            const first = createRefreshAdapter({ principal, token: 'at-1', expiresAt: null, refreshToken: 'rt-1' });
            AuthRegistry.register(first.adapter);
            await client.authenticate('oidc', {});
            await client.logout('oidc');

            // A new session without a refresh token must not present the
            // stale one from the previous session.
            const second = createRefreshAdapter({ principal, token: 'at-2', expiresAt: null });
            AuthRegistry.register(second.adapter);
            await client.authenticate('oidc', {});
            await client.refresh('oidc');

            expect(second.seen).toEqual(['at-2']);
        });
    });

    describe('instance-scoped adapters', () => {
        test('register shadows the global adapter for this client only', async () => {
            AuthRegistry.register(
                createMockAdapter('jwt', {
                    principal: createMockPrincipal('global'),
                    token: 'global',
                    expiresAt: null,
                })
            );

            const local = new AuthClient().register(
                createMockAdapter('jwt', {
                    principal: createMockPrincipal('local'),
                    token: 'local',
                    expiresAt: null,
                })
            );

            await expect(local.authenticate('jwt', {})).resolves.toMatchObject({
                principal: { id: 'local' },
            });
            await expect(new AuthClient().authenticate('jwt', {})).resolves.toMatchObject({
                principal: { id: 'global' },
            });
        });
    });

    describe('onChange', () => {
        test('notifies on authenticate, logout, validate, and init', async () => {
            const seen: Array<{ isAuthenticated: boolean; token: string | null }> = [];
            const stop = client.onChange((state) =>
                seen.push({ isAuthenticated: state.isAuthenticated, token: state.token })
            );

            AuthRegistry.register(
                createMockAdapter(
                    'jwt',
                    { principal: createMockPrincipal('ada'), token: 'tok-1', expiresAt: null },
                    createMockPrincipal('ada')
                )
            );

            await client.authenticate('jwt', {});
            await client.validate('jwt');
            await client.logout('jwt');
            await client.init('jwt', 'tok-2');
            stop();

            expect(seen.map((s) => s.isAuthenticated)).toEqual([true, true, false, true]);
            expect(seen.map((s) => s.token)).toEqual(['tok-1', 'tok-1', null, 'tok-2']);
        });

        test('the returned function unsubscribes', async () => {
            let calls = 0;
            const stop = client.onChange(() => {
                calls += 1;
            });
            stop();
            stop(); // idempotent

            AuthRegistry.register(
                createMockAdapter('jwt', { principal: createMockPrincipal(), token: 't', expiresAt: null })
            );
            await client.authenticate('jwt', {});

            expect(calls).toBe(0);
        });

        test('a throwing listener is contained so the auth call still succeeds', async () => {
            const after: boolean[] = [];
            client.onChange(() => {
                throw new Error('listener failed');
            });
            client.onChange((state) => after.push(state.isAuthenticated));

            AuthRegistry.register(
                createMockAdapter('jwt', { principal: createMockPrincipal(), token: 't', expiresAt: null })
            );
            const result = await client.authenticate('jwt', {});

            expect(result.principal).not.toBeNull();
            expect(client.isAuthenticated).toBe(true);
            expect(after).toEqual([true]);
        });
    });
});
