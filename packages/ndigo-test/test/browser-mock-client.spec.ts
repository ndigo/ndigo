/**
 */
// @vitest-environment jsdom
import { describe, test, beforeAll, afterAll, expect } from 'vitest';
import { routeMapping, ModelAndView } from '@ndigo/dispatcher';
import { DOMElementViewTarget, NameViewTargeter, WebComponentView } from '@ndigo/view-webcomponent';
import { configuration, entry } from '@ndigo/context';
import type { ViewTarget, ViewTargeter } from '@ndigo/view';
import { PathRoute } from '@ndigo/router';
import { bootWebApp, MockWebClient } from '../src/index';

/**
 * MockWebClient: dispatches routes through the real BrowserDispatcher and
 * captures the rendered view (output element + model) with no DOM container
 * assertions — just the model produced by the handler.
 */

@routeMapping('/account')
class AccountController {
    @routeMapping('/')
    handleIndex() {
        return new ModelAndView(new WebComponentView('account-app'), {
            section: 'overview',
            title: 'Account Overview',
        });
    }

    @routeMapping('/settings')
    handleSettings() {
        return new ModelAndView(new WebComponentView('account-app'), {
            section: 'settings',
            title: 'Account Settings',
        });
    }
}

describe('MockWebClient', () => {
    let browser: MockWebClient;
    let close: () => void;

    beforeAll(async () => {
        const app = await bootWebApp([AccountController]);
        browser = new MockWebClient(app);
        close = app.close;
    });

    afterAll(() => {
        close();
    });

    test('GET /account renders the overview model', async () => {
        const render = await browser.dispatch('/account');
        expect(render.model).toEqual({ section: 'overview', title: 'Account Overview' });
    });

    test('the dispatched route stringifies like the real router', async () => {
        const render = await browser.dispatch('/account');
        // The mock builds a real `PathRoute`: a `route.toString()` display
        // lane shows the path, not `/[object Object]` (the hand-built route
        // literal had no `toString()`).
        expect(render.route.toString()).toBe('/account');
        expect(render.route.raw).toBe('/account');
    });

    test('GET /account/settings renders the settings model', async () => {
        const render = await browser.dispatch('/account/settings');
        expect(render.model).toEqual({ section: 'settings', title: 'Account Settings' });
    });

    test('rendered output is a web-component element for the view tag', async () => {
        const render = await browser.dispatch('/account');
        const element = render.output as { tagName?: string };
        expect(element.tagName).toBe('ACCOUNT-APP');
    });
});

/**
 * A destination the application's chain owns, recording what it receives.
 */
class RecordingTarget implements ViewTarget {
    readonly committed: unknown[] = [];

    prepare(): void {
        // No container to clear.
    }

    commit(output: unknown): void {
        this.committed.push(output);
    }

    clear(): void {
        // Nothing retained outside `committed`.
    }
}

const appOwnedTarget = new RecordingTarget();

/**
 * Redirects `/account/settings` to the application's own target; `/account`
 * keeps the fallback, which `bootWebApp` registers as the harness capture
 * target.
 */
@configuration
class RedirectingConfiguration {
    @entry()
    viewTargeters(): ViewTargeter[] {
        return [
            {
                // `Route.path` is normalized without a leading slash on real routes —
                // the mock now builds real `PathRoute`s, so the matcher pins the
                // production shape.
                resolveViewTarget: (context) => (context.route.path === 'account/settings' ? appOwnedTarget : null),
            },
        ];
    }
}

describe('MockWebClient with a view-targeter chain', () => {
    let browser: MockWebClient;
    let close: () => void;

    beforeAll(async () => {
        const app = await bootWebApp([AccountController, RedirectingConfiguration]);
        browser = new MockWebClient(app);
        close = app.close;
    });

    afterAll(() => {
        close();
    });

    test('a redirected dispatch is not reported as the previous dispatch render', async () => {
        const render = await browser.dispatch('/account');
        expect(render.model).toMatchObject({ section: 'overview' });

        // The chain redirects this one, so the capture target stays empty —
        // and it must not surface the previous dispatch's render as its own.
        await expect(browser.dispatch('/account/settings')).rejects.toThrow(/No view was rendered/);
        expect(appOwnedTarget.committed.length).toBeGreaterThan(0);
    });

    test('the error names the targeter chain as the likely destination', async () => {
        await expect(browser.dispatch('/account/settings')).rejects.toThrow(/view targeter/);
    });
});

@configuration
class TargeterConfiguration {
    @entry()
    viewTargeters(): ViewTargeter[] {
        return [new NameViewTargeter({ panel: '#teardown-region' })];
    }
}

describe('bootWebApp teardown', () => {
    test('close destroys installed targeters and their cached targets', async () => {
        document.body.innerHTML = '<div id="teardown-region"></div>';
        const app = await bootWebApp([TargeterConfiguration]);
        const targeter = app.dispatcher.viewTargeters[0] as NameViewTargeter;
        const target = targeter.resolveViewTarget({
            route: new PathRoute('/'),
            viewName: 'panel',
            view: null,
            model: null,
            language: 'en-US',
        }) as DOMElementViewTarget;

        expect(target).not.toBeNull();
        expect(target.destroyed).toBe(false);

        app.close();

        expect(targeter.destroyed).toBe(true);
        expect(target.destroyed).toBe(true);
    });
});
