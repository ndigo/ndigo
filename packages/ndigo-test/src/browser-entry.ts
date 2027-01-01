/**
 * Harness for hand-rolled browser entries: install server-rendered markup,
 * stub the network, run the entry module, and restore the page afterwards.
 */
/* oxlint-disable @ndigo/no-browser-globals -- jsdom-only harness: bootBrowserEntry throws before touching the DOM when none is installed */
import { IllegalStateError } from '@ndigo/core';
import { installModelContext } from './model-context';
import type { ModelContextRecorder } from './model-context';

/** The globals this harness may replace on `globalThis`. */
interface ReplaceableGlobals {
    fetch?: typeof fetch;
    EventSource?: typeof EventSource;
    WebSocket?: typeof WebSocket;
}

/** A fetch stand-in that fails any request the entry did not stub. */
const unstubbedFetch = (() =>
    Promise.reject(new Error('bootBrowserEntry: the entry called fetch without a stub'))) as typeof fetch;

/** Snapshot of one element's attributes, name → value in document order. */
function snapshotAttributes(element: Element): Array<readonly [string, string]> {
    return Array.from(element.attributes, (attribute) => [attribute.name, attribute.value] as const);
}

/** Copies every attribute from the parsed element onto the live one (harness install). */
function copyAttributes(source: Element, target: Element): void {
    for (const attribute of Array.from(source.attributes)) {
        target.setAttribute(attribute.name, attribute.value);
    }
}

/** Restores a snapshot: attributes the install added are removed, snapshot values are set. */
function restoreAttributes(element: Element, snapshot: Array<readonly [string, string]>): void {
    const names = new Set(snapshot.map(([name]) => name));
    for (const attribute of Array.from(element.attributes)) {
        if (!names.has(attribute.name)) {
            element.removeAttribute(attribute.name);
        }
    }
    for (const [name, value] of snapshot) {
        element.setAttribute(name, value);
    }
}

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
    /** The recording model context installed by `modelContext: true`, when requested. */
    readonly modelContext?: ModelContextRecorder;
}

/**
 * Context passed to {@link BrowserEntryOptions.entry}, so an entry can reach
 * harness facilities while it is still running (not only from the returned
 * page after boot).
 *
 * @example
 * ```ts
 * const context: BrowserEntryContext = {};
 * console.log(context.modelContext?.tools.size);
 * ```
 */
export interface BrowserEntryContext {
    /**
     * The recording `document.modelContext` recorder installed when
     * `modelContext: true`; `undefined` otherwise. Inside the entry this is the
     * typed recorder (no `ModelContext | undefined` cast from `document`).
     */
    readonly modelContext?: ModelContextRecorder;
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
     * or a body fragment both work — document/body attributes (`data-*`,
     * `lang`) are copied with the markup and restored on close; `<script>`
     * tags do not execute.
     */
    readonly markup: string;
    /**
     * Imports or otherwise executes the entry, e.g.
     * `() => import('../web/dashboard')` or `async ({ modelContext }) => …`.
     * Pass a callback rather than a path so the import resolves from the test
     * file, through its own bundler. The callback receives the harness
     * {@link BrowserEntryContext} (with the `modelContext` recorder when
     * `modelContext: true`), so the entry can inspect or use it while running.
     *
     * The import goes through the module cache: a second boot of the same
     * entry in one test file is a no-op that reuses the first boot's
     * listeners. Call `vi.resetModules()` before each boot that needs a
     * fresh entry.
     */
    readonly entry: (context: BrowserEntryContext) => unknown | Promise<unknown>;
    /** Replaces `fetch` for the entry; defaults to a stub that rejects every request. */
    readonly fetch?: typeof fetch;
    /** Replaces `EventSource` for the entry when provided. */
    readonly eventSource?: typeof EventSource;
    /**
     * Replaces `WebSocket` for the entry when provided — a fake transport
     * class (WHATWG-shaped), so a socket entry runs without touching the
     * global by hand.
     */
    readonly webSocket?: typeof WebSocket;
    /**
     * Installs a recording `document.modelContext` (the WebMCP host surface,
     * not in `lib.dom` yet) before the entry runs and restores it on close.
     * The recorder is passed to the entry as `context.modelContext` and exposed
     * on the returned page as `page.modelContext`.
     */
    readonly modelContext?: boolean;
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
    const previousDocumentAttributes = snapshotAttributes(document.documentElement);
    const previousBodyAttributes = snapshotAttributes(document.body);
    const previousHash = window.location.hash;
    const previousFetch = globals.fetch;
    const hadFetch = 'fetch' in globalThis;
    const hadEventSource = 'EventSource' in globalThis;
    const previousEventSource = globals.EventSource;
    const hadWebSocket = 'WebSocket' in globalThis;
    const previousWebSocket = globals.WebSocket;

    const parsed = new DOMParser().parseFromString(options.markup, 'text/html');
    document.head.innerHTML = parsed.head.innerHTML;
    document.body.innerHTML = parsed.body.innerHTML;
    // The parsed document/body attributes ride along with the markup: a
    // full server document carries the `data-*` the entry reads through
    // `document.body.dataset` (`data-socket-url`, …) — innerHTML alone
    // loses them.
    copyAttributes(parsed.documentElement, document.documentElement);
    copyAttributes(parsed.body, document.body);
    globals.fetch = options.fetch ?? unstubbedFetch;
    if (options.eventSource !== undefined) {
        globals.EventSource = options.eventSource;
    }
    if (options.webSocket !== undefined) {
        globals.WebSocket = options.webSocket;
    }
    const modelContext = options.modelContext === true ? installModelContext() : undefined;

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
        if (hadWebSocket) {
            globals.WebSocket = previousWebSocket;
        } else {
            delete globals.WebSocket;
        }
        document.head.innerHTML = previousMarkup.head;
        document.body.innerHTML = previousMarkup.body;
        restoreAttributes(document.documentElement, previousDocumentAttributes);
        restoreAttributes(document.body, previousBodyAttributes);
        if (window.location.hash !== previousHash) {
            window.location.hash = previousHash;
        }
        modelContext?.restore();
    };

    try {
        await options.entry(modelContext === undefined ? {} : { modelContext });
    } catch (error) {
        close();
        throw error;
    }
    return { window, document, close, ...(modelContext === undefined ? {} : { modelContext }) };
}
