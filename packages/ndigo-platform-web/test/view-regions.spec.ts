// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { RouterInterceptor } from '@ndigo/router';
import { createWebApplication, dispatchViewRegions, type WebApplication } from '../src/index';

class WebTestConfiguration {}

describe('dispatchViewRegions', () => {
    let apps: WebApplication[] = [];

    beforeEach(() => {
        document.body.innerHTML = '<div id="app"></div>';
        globalThis.location.hash = '';
        apps = [];
    });

    afterEach(() => {
        for (const app of apps) {
            app.destroy();
        }
    });

    async function boot(interceptors: RouterInterceptor[]): Promise<WebApplication> {
        const app = await createWebApplication([WebTestConfiguration], { autoNavigate: false, interceptors });
        apps.push(app);
        return app;
    }

    test('runs the router interceptors for every fragment without changing the current route or hash', async () => {
        const seen: string[] = [];
        const app = await boot([
            {
                preHandle: (route) => {
                    seen.push(`pre:${route.path}`);
                    return true;
                },
                postHandle: (route) => {
                    seen.push(`post:${route.path}`);
                },
                afterCompletion: (route) => {
                    seen.push(`after:${route.path}`);
                },
            },
        ]);
        const dispatch = vi.spyOn(app.dispatcher, 'dispatch').mockResolvedValue(undefined);
        const before = app.router.route;

        await dispatchViewRegions(app, ['/dashboard/sidebar', '/dashboard/main']);

        expect(seen).toEqual([
            'pre:dashboard/sidebar',
            'post:dashboard/sidebar',
            'after:dashboard/sidebar',
            'pre:dashboard/main',
            'post:dashboard/main',
            'after:dashboard/main',
        ]);
        expect(dispatch.mock.calls.map(([route]) => route.path)).toEqual(['dashboard/sidebar', 'dashboard/main']);
        expect(app.router.route).toBe(before);
        expect(globalThis.location.hash).toBe('');
    });

    test('a rejecting interceptor stops the fan-out before dispatching that fragment', async () => {
        const preHandle = vi.fn((route: { path: string }) => route.path !== 'dashboard/blocked');
        const postHandle = vi.fn();
        const afterCompletion = vi.fn();
        const app = await boot([{ preHandle, postHandle, afterCompletion }]);
        const dispatch = vi.spyOn(app.dispatcher, 'dispatch').mockResolvedValue(undefined);

        await dispatchViewRegions(app, ['/dashboard/one', '/dashboard/blocked', '/dashboard/two']);

        expect(dispatch.mock.calls.map(([route]) => route.path)).toEqual(['dashboard/one']);
        expect(preHandle.mock.calls.map(([route]) => route.path)).toEqual(['dashboard/one', 'dashboard/blocked']);
        expect(postHandle.mock.calls.map(([route]) => route.path)).toEqual(['dashboard/one']);
        expect(afterCompletion.mock.calls.map(([route]) => route.path)).toEqual(['dashboard/one', 'dashboard/blocked']);
    });
});
