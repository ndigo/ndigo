/**
 * MockWebClient — drive `BrowserDispatcher` with a DOM-free capture target.
 *
 * Mirrors `MockHTTP` for the client side: boots a browser application context
 * (`WebAutoConfiguration` + user configs), registers a {@link MemoryViewTarget}
 * as `viewTarget`, and dispatches routes through the real handler-mapping /
 * interceptor / view pipeline. The rendered output is captured for assertions,
 * with no real DOM container required (jsdom is sufficient).
 */

import { MetadataConfigApplicationContext, ApplicationContext, likeDestroyable } from '@ndigo/context';
import { IllegalStateError, getSymbolMetadata } from '@ndigo/core';
import { isFunction } from '@ndigo/util/types';
import { HANDLER_MAPPING } from '@ndigo/dispatcher';
import type { BrowserDispatcher as BrowserDispatcherType } from '@ndigo/platform-web/browser-dispatcher';
import { PathRoute } from '@ndigo/router';
import { MemoryViewTarget, CapturedRender } from './memory-view-target';

/**
 * A browser application booted for in-process dispatch.
 *
 * @example
 * ```ts
 * const value = {} as BrowserTestApp;
 * ```
 */
export interface BrowserTestApp {
    /** The browser application context. */
    context: ApplicationContext;
    /** The configured browser dispatcher. */
    dispatcher: BrowserDispatcherType;
    /** The capture view target. */
    viewTarget: MemoryViewTarget;
    /** Close the context. */
    close(): void;
}

interface WebAutoConfigurationLike {
    new (): object;
}

/**
 * Lazy-load `@ndigo/platform-web`'s `WebAutoConfiguration`. Imported
 * dynamically so `@ndigo/test`'s static module graph stays node-pure; only the
 * browser path pays that cost.
 */
async function loadWebAutoConfiguration(): Promise<WebAutoConfigurationLike> {
    const web = await import('@ndigo/platform-web');
    return (web as { WebAutoConfiguration: WebAutoConfigurationLike }).WebAutoConfiguration;
}

/**
 * Boot a browser application from configuration/controller classes, wiring the
 * browser dispatcher and a {@link MemoryViewTarget}. Requires a DOM (jsdom).
 *
 * @param sources - Application configuration and/or controller classes.
 * @returns A booted browser app exposing the context, dispatcher, and capture target.
 *
 * @example
 * ```ts
 * const app = await bootWebApp([ToDoconfiguration]);
 * const browser = new MockWebClient(app);
 * await browser.dispatch('/account');
 * expect(app.viewTarget.lastRender?.model).toEqual({ section: 'overview' });
 * ```
 */
export async function bootWebApp(sources: Function[]): Promise<BrowserTestApp> {
    const context = new MetadataConfigApplicationContext('ndigo-test-browser');

    const WebAutoConfiguration = await loadWebAutoConfiguration();
    context.register(WebAutoConfiguration as never);

    const viewTarget = new MemoryViewTarget();
    context.setValue('viewTarget', viewTarget);

    for (const source of sources) {
        if (isConfiguration(source)) {
            context.register(source);
        } else {
            const ctor = source as { new (): object };
            context.setValue(source.name, new ctor());
        }
    }
    context.refresh();

    // Bind the handler mapping to the context and detect controller methods.
    const handlerMapping = context.getValue(HANDLER_MAPPING);
    handlerMapping.setApplicationContext(context);
    handlerMapping.init();

    // WebAutoConfiguration provides the mapping/resolvers but not a dispatcher
    // entry — create and wire a BrowserDispatcher (the app does this manually).
    const { BrowserDispatcher } = await import('@ndigo/platform-web/browser-dispatcher');
    const dispatcher = new BrowserDispatcher();
    dispatcher.initStrategies(context);
    dispatcher.applicationContext = context;
    context.setValue('dispatcher', dispatcher);

    return {
        context,
        dispatcher,
        viewTarget,
        close() {
            // The preset owns cached target listeners through destroyViewTargeters;
            // mirror that teardown so harnesses do not leak them when they close.
            for (const targeter of dispatcher.viewTargeters ?? []) {
                if (likeDestroyable(targeter)) {
                    targeter.destroy();
                }
            }
            context.close();
        },
    };
}

/**
 * Heuristic: a class is a `configuration` (constructor-registered) rather than
 * a plain controller when its `configuration` decorator set the constructor
 * marker in the class's `Symbol.metadata` (`config:constructor`).
 */
function isConfiguration(source: Function): boolean {
    if (!isFunction(source)) {
        return false;
    }
    return getSymbolMetadata(source)['config:constructor'] === true;
}

/**
 * Socket-free mock MVC client for browser applications. Dispatches routes
 * through the real `BrowserDispatcher` and captures the rendered view.
 *
 * Applications that install `viewTargeters` decide their own destinations:
 * when a targeter matches, the render goes there and the capture target stays
 * empty — assert that destination, or render a result that carries an explicit
 * `ModelAndView.viewTarget`.
 *
 * @example
 * ```ts
 * import { MockWebClient, bootWebApp } from '@ndigo/test';
 *
 * const app = await bootWebApp([]);
 * const client = new MockWebClient(app);
 *
 * console.log(client.lastRender); // null — nothing dispatched yet
 *
 * app.close();
 * ```
 */
export class MockWebClient {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MockWebClient".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MockWebClient]"
     */
    get [Symbol.toStringTag](): string {
        return 'MockWebClient';
    }

    #app: BrowserTestApp;

    /**
     * Creates a client around a booted browser app.
     *
     * @param app - A booted browser app.
     */
    constructor(app: BrowserTestApp) {
        this.#app = app;
    }

    /**
     * Dispatches a route through the browser pipeline.
     *
     * The capture target is reset first, so a render that the app's
     * `viewTargeters` send elsewhere can never surface as the previous
     * dispatch's stale render.
     *
     * @param path - The route path, e.g. `/account/settings`.
     * @returns The captured render (output element + model).
     * @throws When nothing landed in the capture target — a handler mismatch,
     *   or a `viewTargeters` chain that redirected the render.
     */
    async dispatch(path: string): Promise<CapturedRender> {
        // A real `PathRoute`, like the production router builds: its
        // `toString()`/`raw` are the wire shape handlers and UIs read — the
        // hand-built route literal had no `toString()` and rendered as
        // `/[object Object]` in a `route.toString()` display lane.
        const route = new PathRoute(path);

        await this.#app.viewTarget.clear();
        await this.#app.dispatcher.dispatch(route);
        const render = this.#app.viewTarget.lastRender;
        if (!render) {
            const targeters = this.#app.dispatcher.viewTargeters ?? [];
            const hint = targeters.length
                ? ` The app installs ${targeters.length} view targeter(s): the render may have gone to a different view target — assert that destination, or render a result with an explicit viewTarget.`
                : '';
            throw new IllegalStateError(
                `No view was rendered for route '${path}'. Check the handler match and argument binding.${hint}`
            );
        }
        return render;
    }

    /**
     * The captured render from the last dispatch.
     */
    get lastRender(): CapturedRender | null {
        return this.#app.viewTarget.lastRender;
    }
}
