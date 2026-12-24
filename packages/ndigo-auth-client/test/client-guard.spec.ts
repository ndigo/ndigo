/**
 */
import { describe, test, expect, beforeEach } from 'vitest';
import { ClientAuthGuard, extractAuthMetadata } from '../src/client-guard';
import { AuthClient } from '../src/client';
import { AuthRegistry, Principal, authenticated, authorized } from '@ndigo/auth-core';
import { AUTH_REQUIRED_KEY, AUTH_ROLES_KEY, AUTH_SCOPES_KEY } from '@ndigo/auth-core';

function createMockPrincipal(id = '1', name = 'Test', roles: string[] = ['user'], scopes: string[] = []) {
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

/**
 * Attaches decorator metadata the way TC39 decorators do: on the class
 * constructor itself. `getSymbolMetadata` reads a constructor's own record and
 * unwraps instances through their constructor.
 */
function setHandlerMetadata(handler: object, metadata: Record<string, unknown>): void {
    (handler as { [Symbol.metadata]?: Record<string, unknown> })[Symbol.metadata] = metadata;
}

describe('extractAuthMetadata', () => {
    test('returns no auth for undefined handler', () => {
        const metadata = extractAuthMetadata(undefined);
        expect(metadata.requiresAuth).toBe(false);
        expect(metadata.requiredRoles).toEqual([]);
    });

    test('returns no auth for plain object without metadata', () => {
        const metadata = extractAuthMetadata({ method: 'get' });
        expect(metadata.requiresAuth).toBe(false);
        expect(metadata.requiredRoles).toEqual([]);
    });

    test('detects class-level auth metadata', () => {
        const metadata = { [AUTH_REQUIRED_KEY]: true };
        const handler = { constructor: { [Symbol.metadata]: metadata }, method: 'get' };
        const result = extractAuthMetadata(handler);

        expect(result.requiresAuth).toBe(true);
        expect(result.requiredRoles).toEqual([]);
    });

    test('detects method-level auth metadata', () => {
        const metadata = { [`${AUTH_REQUIRED_KEY}:handle`]: true };
        const handler = { constructor: { [Symbol.metadata]: metadata }, method: 'handle' };
        const result = extractAuthMetadata(handler);

        expect(result.requiresAuth).toBe(true);
    });

    test('detects class-level roles', () => {
        const metadata = { [AUTH_ROLES_KEY]: ['admin'] };
        const handler = { constructor: { [Symbol.metadata]: metadata }, method: 'get' };
        const result = extractAuthMetadata(handler);

        expect(result.requiresAuth).toBe(false);
        expect(result.requiredRoles).toEqual(['admin']);
    });

    test('combines class and method roles', () => {
        const metadata = {
            [AUTH_ROLES_KEY]: ['admin'],
            [`${AUTH_ROLES_KEY}:edit`]: ['editor'],
        };
        const handler = { constructor: { [Symbol.metadata]: metadata }, method: 'edit' };
        const result = extractAuthMetadata(handler);

        expect(result.requiredRoles).toEqual(['admin', 'editor']);
    });

    test('detects class-level scopes and treats them as auth', () => {
        const metadata = { [AUTH_SCOPES_KEY]: ['orders:read'] };
        const handler = { constructor: { [Symbol.metadata]: metadata }, method: 'get' };
        const result = extractAuthMetadata(handler);

        expect(result.requiresAuth).toBe(true);
        expect(result.requiredScopes).toEqual(['orders:read']);
    });

    test('only includes roles for matching method name', () => {
        const metadata = { [`${AUTH_ROLES_KEY}:admin`]: ['admin'] };
        const handler = { constructor: { [Symbol.metadata]: metadata }, method: 'get' };
        const result = extractAuthMetadata(handler);

        expect(result.requiredRoles).toEqual([]);
    });

    test('unwraps a RouteHandlerMethod-shaped handler and reads its method-level metadata', () => {
        const metadata = {
            [AUTH_REQUIRED_KEY]: true,
            [`${AUTH_ROLES_KEY}:show`]: ['admin'],
        };
        const instance = { constructor: { [Symbol.metadata]: metadata } };
        // Shape of the `RouteHandlerMethod` the router hands out.
        const methodHandler = { handler: instance, method: 'show' };

        const result = extractAuthMetadata(methodHandler);

        expect(result.requiresAuth).toBe(true);
        expect(result.requiredRoles).toEqual(['admin']);
    });

    test('a plain controller instance reads class-level metadata only', () => {
        const metadata = { [AUTH_REQUIRED_KEY]: true, [`${AUTH_REQUIRED_KEY}:show`]: true };
        const instance = { constructor: { [Symbol.metadata]: metadata } };

        // Class-level resolves; the method-level key needs a method name.
        expect(extractAuthMetadata(instance).requiresAuth).toBe(true);

        const methodOnly = { constructor: { [Symbol.metadata]: { [`${AUTH_REQUIRED_KEY}:show`]: true } } };
        expect(extractAuthMetadata(methodOnly).requiresAuth).toBe(false);
    });
});

describe('ClientAuthGuard', () => {
    let authClient: AuthClient;
    let guard: ClientAuthGuard;

    function authenticateClient(principal: Principal | null) {
        const mockAdapter = {
            id: 'jwt',
            validate: async () => null,
            authenticate: async () => ({
                principal,
                token: 'test-token',
                expiresAt: Date.now() + 3600000,
            }),
            refresh: async () => ({ principal: null, token: null, expiresAt: null }),
            logout: async () => {},
        };
        AuthRegistry.register(mockAdapter);
        return authClient.authenticate('jwt', {});
    }

    beforeEach(() => {
        AuthRegistry.clear();
        authClient = new AuthClient();
        guard = new ClientAuthGuard(authClient, '/login', '/forbidden');
    });

    describe('preNavigate - no auth required', () => {
        test('returns null for handler without auth metadata', async () => {
            const result = await guard.preNavigate(undefined);
            expect(result).toBeNull();
        });

        test('returns null for plain handler object', async () => {
            const result = await guard.preNavigate({ method: 'get' });
            expect(result).toBeNull();
        });
    });

    describe('preNavigate - unauthenticated access', () => {
        test('returns login redirect when auth required but user is not authenticated', async () => {
            const metadata = { [AUTH_REQUIRED_KEY]: true };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBe('/login');
        });
    });

    describe('preNavigate - authorized access', () => {
        test('returns null when user is authenticated and no roles required', async () => {
            const metadata = { [AUTH_REQUIRED_KEY]: true };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            await authenticateClient(createMockPrincipal());

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBeNull();
        });
    });

    describe('preNavigate - role-based access', () => {
        test('returns null when user has required role', async () => {
            const metadata = { [AUTH_ROLES_KEY]: ['admin'] };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            await authenticateClient(createMockPrincipal('1', 'Admin', ['admin', 'user']));

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBeNull();
        });

        test('returns forbidden redirect when user lacks required role', async () => {
            const metadata = { [AUTH_ROLES_KEY]: ['admin'] };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            await authenticateClient(createMockPrincipal('1', 'User', ['user']));

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBe('/forbidden');
        });

        test('returns forbidden redirect when the principal lacks a required scope', async () => {
            const metadata = { [AUTH_SCOPES_KEY]: ['orders:read'] };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            await authenticateClient(createMockPrincipal('1', 'User', ['user'], ['orders:write']));

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBe('/forbidden');
        });

        test('returns null when the principal holds the required scope', async () => {
            const metadata = { [AUTH_SCOPES_KEY]: ['orders:read'] };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            await authenticateClient(createMockPrincipal('1', 'User', ['user'], ['orders:read']));

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBeNull();
        });

        test('returns login redirect when unauthenticated and roles required', async () => {
            const metadata = { [AUTH_ROLES_KEY]: ['admin'] };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBe('/login');
        });

        test('allows when user has all required roles', async () => {
            const metadata = {
                [AUTH_ROLES_KEY]: ['admin'],
                [`${AUTH_ROLES_KEY}:edit`]: ['editor'],
            };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            await authenticateClient(createMockPrincipal('1', 'AdminEditor', ['admin', 'editor']));

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBeNull();
        });
    });

    describe('preNavigate - RouteHandlerMethod wrapper', () => {
        class ProfileController {
            @authenticated
            show(): string {
                return 'profile';
            }
        }

        class AdminController {
            @authorized('admin')
            manage(): string {
                return 'admin';
            }
        }

        test('denies an unauthenticated method-level @authenticated handler', async () => {
            const result = await guard.preNavigate({ handler: new ProfileController(), method: 'show' });
            expect(result).toBe('/login');
        });

        test('allows an authenticated method-level @authenticated handler', async () => {
            await authenticateClient(createMockPrincipal());

            const result = await guard.preNavigate({ handler: new ProfileController(), method: 'show' });
            expect(result).toBeNull();
        });

        test('enforces method-level @authorized roles through the wrapper', async () => {
            await authenticateClient(createMockPrincipal('1', 'User', ['user']));

            const result = await guard.preNavigate({ handler: new AdminController(), method: 'manage' });
            expect(result).toBe('/forbidden');
        });

        test('a plain instance only carries class-level metadata', async () => {
            // Method-level @authenticated cannot be resolved without a method name.
            expect(await guard.preNavigate(new ProfileController())).toBeNull();
        });
    });

    describe('setRedirects', () => {
        test('updates login redirect', async () => {
            const metadata = { [AUTH_REQUIRED_KEY]: true };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            guard.setRedirects('/signin', '/access-denied');

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBe('/signin');
        });

        test('updates forbidden redirect', async () => {
            const metadata = { [AUTH_ROLES_KEY]: ['admin'] };
            function handlerFn() {}
            setHandlerMetadata(handlerFn, metadata);

            guard.setRedirects('/login', '/access-denied');

            await authenticateClient(createMockPrincipal('1', 'User', ['user']));

            const result = await guard.preNavigate(handlerFn);

            expect(result).toBe('/access-denied');
        });
    });

    describe('returnTo', () => {
        const requiredMetadata = { [AUTH_REQUIRED_KEY]: true };

        function guardedHandler() {}
        setHandlerMetadata(guardedHandler, requiredMetadata);

        test('appends the requested path to the login redirect when enabled', async () => {
            const returnGuard = new ClientAuthGuard(authClient, '/login', '/forbidden', { returnTo: true });

            const result = await returnGuard.preNavigate(guardedHandler, '/app/incidents?page=2');

            expect(result).toBe('/login?returnTo=%2Fapp%2Fincidents%3Fpage%3D2');
        });

        test('uses & when the login redirect already has a query and honors returnToParam', async () => {
            const returnGuard = new ClientAuthGuard(authClient, '/login?from=app', '/forbidden', {
                returnTo: true,
                returnToParam: 'next',
            });

            expect(await returnGuard.preNavigate(guardedHandler, '/app')).toBe('/login?from=app&next=%2Fapp');
        });

        test('does not append without a requested path or when disabled (the default)', async () => {
            const plainGuard = new ClientAuthGuard(authClient, '/login', '/forbidden');
            const returnGuard = new ClientAuthGuard(authClient, '/login', '/forbidden', { returnTo: true });

            expect(await plainGuard.preNavigate(guardedHandler, '/app')).toBe('/login');
            expect(await returnGuard.preNavigate(guardedHandler)).toBe('/login');
        });

        test('never appends on the forbidden redirect', async () => {
            await authenticateClient(createMockPrincipal('1', 'User', ['user']));
            const metadata = { [AUTH_ROLES_KEY]: ['admin'] };
            function roleHandler() {}
            setHandlerMetadata(roleHandler, metadata);
            const returnGuard = new ClientAuthGuard(authClient, '/login', '/forbidden', { returnTo: true });

            expect(await returnGuard.preNavigate(roleHandler, '/admin/panel')).toBe('/forbidden');
        });
    });
});
