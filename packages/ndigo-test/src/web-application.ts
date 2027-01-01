/**
 * jsdom harness for the `createWebApplication` preset: boots the real app
 * against a DOM document and restores the page on teardown.
 */
/* oxlint-disable @ndigo/no-browser-globals -- jsdom-only harness: bootWebApplication throws before touching the DOM when none is installed */
import { IllegalStateError } from '@ndigo/core';
import type { WebApplication, WebApplicationInit } from '@ndigo/platform-web';
import { installModelContext } from './model-context';
import type { ModelContextRecorder } from './model-context';

/** The default markup installed when the caller supplies none. */
const DEFAULT_MARKUP = '<div id="app"></div>';

/** Options for {@link bootWebApplication}. */
export interface BootWebApplicationOptions {
    /**
     * HTML installed in the document before the app boots. Defaults to
     * `<div id="app"></div>` (the preset's default root).
     */
    readonly markup?: string;
    /**
     * Replaces `fetch` while the app runs (restored on destroy). Left alone by
     * default.
     */
    readonly fetch?: typeof fetch;
    /**
     * Passed through to `createWebApplication` (router interceptors,
     * `viewTargeters`, `initialPath`, `autoNavigate`, `properties`, …).
     */
    readonly init?: WebApplicationInit;
    /**
     * Installs a recording `document.modelContext` (the WebMCP host surface,
     * not in `lib.dom` yet) before the app boots and restores it on destroy.
     * The returned harness exposes the recorder as `harness.modelContext`.
     */
    readonly modelContext?: boolean;
}

/**
 * A `createWebApplication` app booted in jsdom.
 *
 * @example
 * ```ts
 * const harness = await bootWebApplication([AppConfiguration], { init: { initialPath: '/app' } });
 * expect(harness.container.innerHTML).toContain('...');
 * harness.destroy();
 * ```
 */
export interface WebApplicationTestApp {
    /** The real `WebApplication` returned by the preset. */
    readonly app: WebApplication;
    /** The refreshed application context. */
    readonly context: WebApplication['context'];
    /** The browser dispatcher. */
    readonly dispatcher: WebApplication['dispatcher'];
    /** The hash router driving navigation. */
    readonly router: WebApplication['router'];
    /** The DOM render target. */
    readonly viewTarget: WebApplication['viewTarget'];
    /**
     * The render host (the root element by default). Typed as `Element` for
     * the preset's usual root; one of the app's view targets could in
     * principle be a different `RenderHost`, so read through the DOM node.
     */
    readonly container: Element;
    /**
     * Destroys the app, restores `fetch`, the previous document markup, and
     * the previous hash. Idempotent.
     */
    destroy(): void;
    /** The recording model context installed by `modelContext: true`, when requested. */
    readonly modelContext?: ModelContextRecorder;
}

/**
 * Boots an application through the real `createWebApplication` preset in a
 * jsdom document.
 *
 * Install the document markup first (default `<div id="app"></div>`), then the
 * preset resolves the root, wires the dispatcher, router, and view target, and
 * performs the first navigation. Register your custom elements (`@tagMapping`)
 * **before** calling this — the first navigation creates the view element by
 * tag name, and an unregistered tag stays unupgraded (its `.model` expando is
 * lost).
 *
 * Requires a DOM: run the test under `// @vitest-environment jsdom`.
 *
 * @param sources - Application configuration and/or controller classes.
 * @param options - Markup, fetch stub, and `createWebApplication` init.
 * @returns The booted app and a restoring `destroy()`.
 * @throws `IllegalStateError` without a DOM, or whatever the preset throws.
 *
 * @example
 * ```ts
 * // @vitest-environment jsdom
 * import { bootWebApplication } from '@ndigo/test';
 *
 * class AppConfiguration {}
 * const harness = await bootWebApplication([AppConfiguration], { init: { initialPath: '/app' } });
 * await harness.router.navigate('/app/items/42');
 * if (!harness.container.innerHTML.includes('42')) throw new Error('missing item');
 * harness.destroy();
 * ```
 */
export async function bootWebApplication(
    sources: readonly Function[],
    options: BootWebApplicationOptions = {}
): Promise<WebApplicationTestApp> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        throw new IllegalStateError(
            'bootWebApplication requires a DOM — run the test under `// @vitest-environment jsdom`.'
        );
    }

    const globals = globalThis as { fetch?: typeof fetch };
    const previousFetch = globals.fetch;
    const hadFetch = 'fetch' in globalThis;
    const previousHash = window.location.hash;
    const previousMarkup = { head: document.head.innerHTML, body: document.body.innerHTML };
    const modelContext = options.modelContext === true ? installModelContext() : undefined;

    const parsed = new DOMParser().parseFromString(options.markup ?? DEFAULT_MARKUP, 'text/html');
    document.head.innerHTML = parsed.head.innerHTML;
    document.body.innerHTML = parsed.body.innerHTML;
    if (options.fetch !== undefined) {
        globals.fetch = options.fetch;
    }

    const restore = (): void => {
        if (options.fetch !== undefined) {
            if (hadFetch) {
                globals.fetch = previousFetch;
            } else {
                delete globals.fetch;
            }
        }
        if (window.location.hash !== previousHash) {
            window.location.hash = previousHash;
        }
        document.head.innerHTML = previousMarkup.head;
        document.body.innerHTML = previousMarkup.body;
        modelContext?.restore();
    };

    let app: WebApplication;
    try {
        const web = await import('@ndigo/platform-web');
        app = await web.createWebApplication(sources, options.init);
    } catch (error) {
        restore();
        throw error;
    }

    const booted = app;
    // The preset builds a DOMElementViewTarget over the resolved root Element.
    const container = booted.viewTarget.container as Element;
    let destroyed = false;
    const destroy = (): void => {
        if (destroyed) {
            return;
        }
        destroyed = true;
        booted.destroy();
        restore();
    };

    return {
        app: booted,
        context: booted.context,
        dispatcher: booted.dispatcher,
        router: booted.router,
        viewTarget: booted.viewTarget,
        container,
        destroy,
        ...(modelContext === undefined ? {} : { modelContext }),
    };
}
