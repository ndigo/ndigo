/**
 * bootWebApplication: the createWebApplication preset running in jsdom,
 * with real rendering into the document.
 */
// @vitest-environment jsdom
import { describe, test, expect, afterEach, vi } from 'vitest';
import { configuration, entry } from '@ndigo/context';
import { getMapping, ModelAndView, requestMapping } from '@ndigo/dispatcher';
import { AbstractWebComponent, AsWebMCPElement, tagMapping, type WebMCPTool } from '@ndigo/view-webcomponent';
import { bootWebApplication, type WebApplicationTestApp } from '../src/index';

/** A minimal custom element that paints its model as text. */
@tagMapping('harness-view')
class HarnessView extends AbstractWebComponent {
    render(): void {
        // Rendering is driven by the model setter below.
    }

    set model(value: { message?: string }) {
        this.textContent = value?.message ?? '';
    }
}

class HarnessComponent extends AbstractWebComponent {
    render(): void {
        // Rendering is driven by the model setter below.
    }
}

@tagMapping('webmcp-harness-view')
class WebMCPHarnessView extends AsWebMCPElement(HarnessComponent) {
    override webMcpTools(): readonly WebMCPTool[] {
        return [
            {
                name: 'ping',
                description: 'Report that the page is alive.',
                inputSchema: { type: 'object' },
                execute: () => 'pong',
            },
        ];
    }
}

@requestMapping('/webmcp')
class WebMCPController {
    @getMapping('/')
    index(): ModelAndView {
        return new ModelAndView('webmcp-harness-view', {});
    }
}

@configuration
class WebMCPConfiguration {
    @entry()
    controller(): WebMCPController {
        return new WebMCPController();
    }
}

@requestMapping('/app')
class AppController {
    @getMapping('/')
    index(): ModelAndView {
        return new ModelAndView('harness-view', { message: 'hello from the app' });
    }
}

@configuration
class AppConfiguration {
    @entry()
    controller(): AppController {
        return new AppController();
    }
}

describe('bootWebApplication', () => {
    let harness: WebApplicationTestApp | undefined;

    afterEach(() => {
        harness?.destroy();
        harness = undefined;
    });

    test('boots the preset in jsdom and renders the route into the root element', async () => {
        harness = await bootWebApplication([AppConfiguration], { init: { initialPath: '/app' } });

        expect(harness.container).toBe(document.getElementById('app'));
        expect(harness.router.route).toBe('/app');
        // The view is created for the registered custom element and painted.
        await vi.waitFor(() => expect(harness?.container.innerHTML).toContain('hello from the app'));
    });

    test('a supplied fetch stub is installed while the app runs and restored on destroy', async () => {
        const originalFetch = globalThis.fetch;
        const stub = vi.fn(async () => new Response('ok'));

        harness = await bootWebApplication([AppConfiguration], {
            fetch: stub as unknown as typeof fetch,
            init: { initialPath: '/app', autoNavigate: false },
        });

        expect(globalThis.fetch).toBe(stub);
        harness.destroy();
        expect(globalThis.fetch).toBe(originalFetch);
        harness = undefined;
    });

    test('markup is installable and previous document content is restored on destroy', async () => {
        document.body.innerHTML = '<p id="outside">keep me</p>';

        harness = await bootWebApplication([AppConfiguration], {
            markup: '<div id="app"></div><div id="extra"></div>',
            init: { initialPath: '/app', autoNavigate: false },
        });
        expect(document.getElementById('outside')).toBeNull();
        expect(document.getElementById('extra')).not.toBeNull();
        expect(harness.container).toBe(document.getElementById('app'));

        harness.destroy();
        harness = undefined;

        expect(document.getElementById('outside')).not.toBeNull();
        expect(document.getElementById('extra')).toBeNull();
    });

    test('modelContext records tools from connected views and restores on destroy', async () => {
        harness = await bootWebApplication([WebMCPConfiguration], {
            modelContext: true,
            init: { initialPath: '/webmcp' },
        });

        await vi.waitFor(() => expect(harness?.modelContext?.tools.has('ping')).toBe(true));
        expect(await harness.modelContext?.call('ping')).toBe('pong');

        harness.destroy();
        expect(document.modelContext).toBeUndefined();
        harness = undefined;
    });
});
