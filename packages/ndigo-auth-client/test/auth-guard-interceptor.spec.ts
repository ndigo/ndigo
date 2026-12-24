/**
 * createAuthGuardInterceptor: the ClientAuthGuard router adapter.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PathRoute, type Route } from '@ndigo/router';
import { HashRouter } from '@ndigo/platform-web';
import { authenticated, authorized, DefaultPrincipal } from '@ndigo/auth-core';
import { AuthClient } from '../src/client';
import { ClientAuthGuard } from '../src/client-guard';
import { createAuthGuardInterceptor, requestedPathOf } from '../src/auth-guard-interceptor';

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

/** A fake router recording navigations. */
function fakeRouter() {
    const navigated: string[] = [];
    const router = {
        navigate: vi.fn((path: string) => {
            navigated.push(path);
            return Promise.resolve();
        }),
    };
    return { router, navigated };
}

/** A client authenticated through an in-memory adapter. */
async function authenticatedClient(roles: string[] = []): Promise<AuthClient> {
    const principal = new DefaultPrincipal('ada', 'Ada', roles);
    const auth = new AuthClient().register({
        id: 'test',
        authenticate: async () => ({ principal, token: 't', expiresAt: null }),
        validate: async () => principal,
        refresh: async () => ({ principal, token: 't', expiresAt: null }),
        logout: async () => {},
    });
    await auth.authenticate('test', {});
    return auth;
}

describe('requestedPathOf', () => {
    test('keeps the original target when rooted', () => {
        expect(requestedPathOf(new PathRoute('/app/incidents?page=2'))).toBe('/app/incidents?page=2');
    });

    test('prefixes a slash when raw is missing', () => {
        expect(requestedPathOf({ path: '/app', raw: '' } as unknown as Route)).toBe('/app');
        expect(requestedPathOf({ path: 'app', raw: '' } as unknown as Route)).toBe('/app');
    });
});

describe('createAuthGuardInterceptor', () => {
    test('allows a route with no resolved handler and does not redirect', async () => {
        const { router, navigated } = fakeRouter();
        const interceptor = createAuthGuardInterceptor({
            guard: new ClientAuthGuard(new AuthClient()),
            router,
            resolveHandler: () => undefined,
        });

        expect(await interceptor.preHandle?.(new PathRoute('/public'))).toBe(true);
        await interceptor.afterCompletion?.(new PathRoute('/public'));
        expect(navigated).toEqual([]);
    });

    test('aborts a protected route and redirects through the router without awaiting it', async () => {
        // Never-resolving navigate: afterCompletion must not await it, or the
        // single-flight navigation queue would deadlock.
        const navigated: string[] = [];
        const router = {
            navigate: (path: string) => {
                navigated.push(path);
                return new Promise<void>(() => {});
            },
        };
        const guarded = { handler: new ProfileController(), method: 'show' };
        const guard = new ClientAuthGuard(new AuthClient(), '/login', '/forbidden', { returnTo: true });
        const interceptor = createAuthGuardInterceptor({ guard, router, resolveHandler: () => guarded });
        const route = new PathRoute('/app/incidents?page=2');

        expect(await interceptor.preHandle?.(route)).toBe(false);
        expect(navigated).toEqual([]); // not during preHandle

        await expect(interceptor.afterCompletion?.(route)).resolves.toBeUndefined();
        expect(navigated).toEqual(['/login?returnTo=%2Fapp%2Fincidents%3Fpage%3D2']);
    });

    test('allows the route when authenticated and never redirects', async () => {
        const { router, navigated } = fakeRouter();
        const guarded = { handler: new ProfileController(), method: 'show' };
        const interceptor = createAuthGuardInterceptor({
            guard: new ClientAuthGuard(await authenticatedClient()),
            router,
            resolveHandler: () => guarded,
        });

        expect(await interceptor.preHandle?.(new PathRoute('/app'))).toBe(true);
        await interceptor.afterCompletion?.(new PathRoute('/app'));
        expect(navigated).toEqual([]);
    });

    test('redirects a missing role to the forbidden route', async () => {
        const { router, navigated } = fakeRouter();
        const guarded = { handler: new AdminController(), method: 'manage' };
        const interceptor = createAuthGuardInterceptor({
            guard: new ClientAuthGuard(await authenticatedClient(['user']), '/login', '/forbidden', {
                returnTo: true,
            }),
            router,
            resolveHandler: () => guarded,
        });
        const route = new PathRoute('/admin');

        expect(await interceptor.preHandle?.(route)).toBe(false);
        await interceptor.afterCompletion?.(route);
        expect(navigated).toEqual(['/forbidden']);
    });

    describe('with a real HashRouter', () => {
        const routers: HashRouter[] = [];

        afterEach(() => {
            for (const router of routers.splice(0)) {
                router.destroy();
            }
        });

        test('aborts the protected navigation, then redirects to the hash login route', async () => {
            // Flush hashchange events queued by earlier tests before wiring listeners.
            await new Promise((resolve) => setTimeout(resolve, 20));
            window.location.hash = '';
            await new Promise((resolve) => setTimeout(resolve, 20));

            const auth = new AuthClient();
            const guarded = { handler: new ProfileController(), method: 'show' };
            const visited: string[] = [];
            const router = new HashRouter((route: Route) => {
                visited.push(route.toString());
            });
            routers.push(router);
            router.addInterceptor(
                createAuthGuardInterceptor({
                    guard: new ClientAuthGuard(auth, '/login', '/forbidden', { returnTo: true }),
                    router,
                    resolveHandler: (route) => (requestedPathOf(route).startsWith('/app') ? guarded : undefined),
                })
            );

            // Resolves (does not deadlock on the serialized navigation queue).
            await router.navigate('/app');

            // The protected route never rendered; the deferred redirect ran.
            expect(visited).not.toContain('/app');
            await vi.waitFor(() => expect(visited).toEqual(['/login?returnTo=%2Fapp']));
            expect(window.location.hash).toBe('#/login?returnTo=%2Fapp');
        });
    });
});
