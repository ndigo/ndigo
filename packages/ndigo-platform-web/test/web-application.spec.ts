/**
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DISPATCHER, VIEW_TARGET } from '@ndigo/dispatcher';
import { ROUTER } from '@ndigo/router';
import type { RouterInterceptor } from '@ndigo/router';
import type { ViewTargeter } from '@ndigo/view';
import { HashRouter } from '../src/hash-router';
import { createWebApplication } from '../src/web-application';
import type { WebApplicationInit, WebApplication } from '../src/web-application';

class WebTestConfiguration {}

describe('createWebApplication', () => {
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

    async function boot(init: Partial<WebApplicationInit> = {}): Promise<WebApplication> {
        const app = await createWebApplication([WebTestConfiguration], { autoNavigate: false, ...init });
        apps.push(app);
        return app;
    }

    test('boots WebAutoConfiguration, resolves #app, and registers the runtime tokens', async () => {
        const app = await boot();

        expect(app.context.hasValue('handlerMapping')).toBe(true);
        expect(app.viewTarget.container).toBe(document.getElementById('app'));
        expect(app.context.getValue(VIEW_TARGET)).toBe(app.viewTarget);
        expect(app.context.getValue(DISPATCHER)).toBe(app.dispatcher);
        expect(app.context.getValue(ROUTER)).toBe(app.router);
    });

    test('accepts an element as root', async () => {
        const element = document.createElement('main');
        document.body.append(element);

        const app = await boot({ root: element });

        expect(app.viewTarget.container).toBe(element);
    });

    test('accepts an id with or without the # prefix', async () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="stage"></div>');

        const app = await boot({ root: 'stage' });

        expect(app.viewTarget.container).toBe(document.getElementById('stage'));
    });

    test('a missing root throws IllegalStateError', async () => {
        await expect(
            createWebApplication([WebTestConfiguration], { root: 'missing', autoNavigate: false })
        ).rejects.toThrow(/no element with id "missing"/);
    });

    test('auto-navigates to the path the URL already addresses', async () => {
        globalThis.location.hash = '#/item/7';
        const navigate = vi.spyOn(HashRouter.prototype, 'navigate');
        try {
            await boot({ autoNavigate: true });

            expect(navigate).toHaveBeenCalledWith('/item/7');
        } finally {
            navigate.mockRestore();
        }
    });

    test('auto-navigates to / when the URL carries no hash route', async () => {
        const navigate = vi.spyOn(HashRouter.prototype, 'navigate');
        try {
            await boot({ autoNavigate: true });

            expect(navigate).toHaveBeenCalledWith('/');
        } finally {
            navigate.mockRestore();
        }
    });

    test('auto-navigates to initialPath when given', async () => {
        const navigate = vi.spyOn(HashRouter.prototype, 'navigate');
        try {
            await boot({ autoNavigate: true, initialPath: '/custom' });

            expect(navigate).toHaveBeenCalledWith('/custom');
        } finally {
            navigate.mockRestore();
        }
    });

    test('autoNavigate: false skips the first navigation', async () => {
        const navigate = vi.spyOn(HashRouter.prototype, 'navigate');
        try {
            await boot();

            expect(navigate).not.toHaveBeenCalled();
        } finally {
            navigate.mockRestore();
        }
    });

    test('beforeNavigate runs after the runtime is wired and before navigation', async () => {
        const order: string[] = [];
        const navigate = vi.spyOn(HashRouter.prototype, 'navigate').mockImplementation(async () => {
            order.push('navigate');
        });
        try {
            await boot({
                autoNavigate: true,
                beforeNavigate: (booted) => {
                    order.push('beforeNavigate');
                    expect(booted.context.getValue(ROUTER)).toBe(booted.router);
                    expect(booted.context.getValue(DISPATCHER)).toBe(booted.dispatcher);
                },
            });

            expect(order).toEqual(['beforeNavigate', 'navigate']);
        } finally {
            navigate.mockRestore();
        }
    });

    test('the preset returns the dispatch promise, so navigate resolves after the handler rendered', async () => {
        const app = await boot();
        const { promise, resolve } = Promise.withResolvers<void>();
        let rendered = false;
        const dispatch = vi.spyOn(app.dispatcher, 'dispatch').mockImplementation(async () => {
            await promise;
            rendered = true;
        });

        try {
            const navigating = app.router.navigate('/item/1');
            // The dispatch is still pending: navigate must not have resolved.
            await new Promise((r) => setTimeout(r, 10));
            expect(rendered).toBe(false);

            resolve();
            await navigating;
            expect(rendered).toBe(true);
            expect(dispatch).toHaveBeenCalledTimes(1);
        } finally {
            dispatch.mockRestore();
        }
        // Let the hashchange echo of the navigation settle before teardown.
        await new Promise((r) => setTimeout(r, 20));
    });

    test('afterNavigate runs after the initial render and sees the committed view', async () => {
        const order: string[] = [];
        const app = await createWebApplication([WebTestConfiguration], {
            autoNavigate: true,
            initialPath: '/start',
            beforeNavigate: (booted) => {
                vi.spyOn(booted.dispatcher, 'dispatch').mockImplementation(async (route) => {
                    order.push(`dispatch:${route.raw}`);
                    await Promise.resolve();
                    (booted.viewTarget.container as Element).innerHTML = '<h1>Start</h1>';
                    order.push('render-committed');
                });
            },
            afterNavigate: (booted, route) => {
                order.push(`after:${route.raw}:${(booted.viewTarget.container as Element).innerHTML}`);
            },
        });
        apps.push(app);

        expect(order).toEqual(['dispatch:/start', 'render-committed', 'after:/start:<h1>Start</h1>']);
    });

    test('afterNavigate runs for programmatic navigation after the async render resolves', async () => {
        const order: string[] = [];
        const app = await boot({
            afterNavigate: (_booted, route) => {
                order.push(`after:${route.raw}`);
            },
        });
        vi.spyOn(app.dispatcher, 'dispatch').mockImplementation(async (route) => {
            order.push(`dispatch:${route.raw}`);
            await Promise.resolve();
            (app.viewTarget.container as Element).innerHTML = `<h1>${route.raw}</h1>`;
        });

        await app.router.navigate('/second');

        expect(order).toEqual(['dispatch:/second', 'after:/second']);
        expect((app.viewTarget.container as Element).innerHTML).toBe('<h1>/second</h1>');
    });

    test('interceptor postHandle/afterCompletion run before dispatch and afterNavigate runs after render', async () => {
        const order: string[] = [];
        const app = await boot({
            interceptors: [
                {
                    postHandle: () => {
                        order.push('postHandle');
                    },
                    afterCompletion: () => {
                        order.push('afterCompletion');
                    },
                },
            ],
            afterNavigate: () => {
                order.push('afterNavigate');
            },
        });
        vi.spyOn(app.dispatcher, 'dispatch').mockImplementation(async () => {
            order.push('dispatch/render');
        });

        await app.router.navigate('/ordered');

        expect(order).toEqual(['postHandle', 'afterCompletion', 'dispatch/render', 'afterNavigate']);
    });

    test('afterNavigate runs for external hashchange navigation', async () => {
        const order: string[] = [];
        const app = await boot({
            afterNavigate: (_booted, route) => {
                order.push(route.raw);
            },
        });
        vi.spyOn(app.dispatcher, 'dispatch').mockResolvedValue(undefined);

        window.location.hash = '#/external';
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(order).toContain('/external');
    });

    test('afterNavigate is not called when a navigation is rejected', async () => {
        const afterNavigate = vi.fn();
        const app = await boot({
            interceptors: [{ preHandle: () => false }],
            afterNavigate,
        });

        await app.router.navigate('/blocked');

        expect(afterNavigate).not.toHaveBeenCalled();
    });

    test('installs the given interceptors on the router', async () => {
        const interceptor: RouterInterceptor = { preHandle: () => true };
        const addInterceptor = vi.spyOn(HashRouter.prototype, 'addInterceptor');
        try {
            await boot({ interceptors: [interceptor] });

            expect(addInterceptor).toHaveBeenCalledWith(interceptor);
        } finally {
            addInterceptor.mockRestore();
        }
    });

    test('destroy() tears down the router, view target, and context, and is idempotent', async () => {
        const app = await boot();

        app.destroy();
        app.destroy();

        expect(app.router.destroyed).toBe(true);
        expect(app.viewTarget.destroyed).toBe(true);
        expect(app.context.isActive).toBe(false);
    });

    test('installs no view targeters by default', async () => {
        const app = await boot();

        expect(app.viewTargeters).toEqual([]);
    });

    test('registers the viewTargeters option before strategy initialization', async () => {
        const targeter: ViewTargeter = { resolveViewTarget: () => null };
        const app = await boot({ viewTargeters: [targeter] });

        // Installed on the dispatcher, not just stored on the context: a value
        // set after `initStrategies` would be invisible.
        expect(app.dispatcher.viewTargeters).toEqual([targeter]);
        expect(app.viewTargeters).toEqual([targeter]);
    });

    test('destroy() destroys view targeters that own cached targets', async () => {
        const destroy = vi.fn(),
            targeter: ViewTargeter = { resolveViewTarget: () => null, destroyed: false, destroy } as ViewTargeter & {
                destroyed: boolean;
                destroy: () => void;
            };
        const app = await boot({ viewTargeters: [targeter] });

        app.destroy();

        expect(destroy).toHaveBeenCalledTimes(1);
    });

    test('applies the name, profiles, and properties to the context', async () => {
        const app = await boot({
            name: 'test-web-app',
            profiles: ['test'],
            properties: { 'probe.value': 'set' },
        });

        expect(app.context.name).toBe('test-web-app');
        expect(app.context.environment.activeProfiles).toContain('test');
        expect(app.context.environment.getProperty('probe.value')).toBe('set');
    });
});
