/**
 * Harness for hand-rolled browser entries: install server-rendered markup,
 * stub the network, run the entry module, and restore the page afterwards.
 */
/* oxlint-disable @ndigo/no-browser-globals -- jsdom-only harness: bootBrowserEntry throws before touching the DOM when none is installed */
import { IllegalStateError } from '@ndigo/core';

/** The globals this harness may replace on `globalThis`. */
interface ReplaceableGlobals {
    fetch?: typeof fetch;
    EventSource?: typeof EventSource;
}

/** A fetch stand-in that fails any request the entry did not stub. */
const unstubbedFetch = (() =>
    Promise.reject(new Error('bootBrowserEntry: the entry called fetch without a stub'))) as typeof fetch;

/**
 * A browser page prepared for a hand-rolled entry script.
 *
 * @example
 * ```ts
 * const value = {} as BrowserEntryPage;
 * ```
 */
export interface BrowserEntryPage {
    /** The jsdom window the entry ran against. */
    readonly window: Window;
    /** The page document, carrying the server-rendered markup and the entry's DOM changes. */
    readonly document: Document;
    /** Restores the replaced globals and the previous markup. Idempotent. */
    close(): void;
}

/**
 * Options for {@link bootBrowserEntry}.
 *
 * @example
 * ```ts
 * const options: BrowserEntryOptions = { markup: '<main></main>', entry: () => import('./entry') };
 * ```
 */
export interface BrowserEntryOptions {
    /**
     * Server-rendered HTML installed before the entry runs. A full document
     * or a body fragment both work; `<script>` tags do not execute.
     */
    readonly markup: string;
    /**
     * Imports or otherwise executes the entry, e.g.
     * `() => import('../web/dashboard')`. Pass a callback rather than a path
     * so the import resolves from the test file, through its own bundler.
     *
     * The import goes through the module cache: a second boot of the same
     * entry in one test file is a no-op that reuses the first boot's
     * listeners. Call `vi.resetModules()` before each boot that needs a
     * fresh entry.
     */
    readonly entry: () => Promise<unknown>;
    /** Replaces `fetch` for the entry; defaults to a stub that rejects every request. */
    readonly fetch?: typeof fetch;
    /** Replaces `EventSource` for the entry when provided. */
    readonly eventSource?: typeof EventSource;
}

/**
 * Executes a hand-rolled browser entry against server-rendered markup in
 * jsdom, restoring the markup, globals (`fetch`/`EventSource`), and
 * `location.hash` afterwards even when the entry throws. This is the runtime
 * lane for plain entry scripts (`web/*.ts`) that are not Ndigo controllers: a
 * crash at import time fails the test.
 *
 * The entry is imported through the module cache, so booting the same entry
 * twice in one test file runs the module only once; call `vi.resetModules()`
 * between boots that need a fresh entry (`@tagMapping` treats a same-named
 * re-registration as a module re-evaluation, not a conflict).
 *
 * Requires a DOM: run the test under `// @vitest-environment jsdom`.
 *
 * @param options - The markup, the entry, and optional network stubs.
 * @returns The prepared page, for post-run assertions; close it when done.
 * @throws `IllegalStateError` without a DOM, or whatever the entry throws.
 *
 * @example
 * ```ts
 * // @vitest-environment jsdom
 * const page = await bootBrowserEntry({
 *     markup: '<main id="app"></main>', // what an observer's dashboard render contains
 *     fetch: async () => new Response('[]'),
 *     entry: () => import('../web/dashboard'),
 * });
 *
 * expect(page.document.querySelector('#app')?.children.length).toBeGreaterThan(0);
 * page.close();
 * ```
 */
export async function bootBrowserEntry(options: BrowserEntryOptions): Promise<BrowserEntryPage> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        throw new IllegalStateError(
            'bootBrowserEntry requires a DOM — run the test under `// @vitest-environment jsdom`.'
        );
    }
    const globals = globalThis as ReplaceableGlobals;
    const previousMarkup = { head: document.head.innerHTML, body: document.body.innerHTML };
    const previousHash = window.location.hash;
    const previousFetch = globals.fetch;
    const hadFetch = 'fetch' in globalThis;
    const hadEventSource = 'EventSource' in globalThis;
    const previousEventSource = globals.EventSource;

    const parsed = new DOMParser().parseFromString(options.markup, 'text/html');
    document.head.innerHTML = parsed.head.innerHTML;
    document.body.innerHTML = parsed.body.innerHTML;
    globals.fetch = options.fetch ?? unstubbedFetch;
    if (options.eventSource !== undefined) {
        globals.EventSource = options.eventSource;
    }

    let closed = false;
    const close = (): void => {
        if (closed) return;
        closed = true;
        if (hadFetch) {
            globals.fetch = previousFetch;
        } else {
            delete globals.fetch;
        }
        if (hadEventSource) {
            globals.EventSource = previousEventSource;
        } else {
            delete globals.EventSource;
        }
        document.head.innerHTML = previousMarkup.head;
        document.body.innerHTML = previousMarkup.body;
        if (window.location.hash !== previousHash) {
            window.location.hash = previousHash;
        }
    };

    try {
        await options.entry();
    } catch (error) {
        close();
        throw error;
    }
    return { window, document, close };
}
