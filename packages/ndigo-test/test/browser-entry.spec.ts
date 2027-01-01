/**
 */
// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { bootBrowserEntry } from '../src/browser-entry';

/** A minimal `EventSource` double: records its URL and closes. */
class FakeEventSource {
    static readonly opened: FakeEventSource[] = [];
    readonly url: string;
    closed = false;

    constructor(url: string) {
        this.url = url;
        FakeEventSource.opened.push(this);
    }

    close(): void {
        this.closed = true;
    }
}

describe('bootBrowserEntry', () => {
    test('installs the server-rendered markup before the entry runs', async () => {
        let seen: string | null = null;
        const page = await bootBrowserEntry({
            markup: '<main id="app"><p>observer dashboard</p></main>',
            entry: async () => {
                seen = document.querySelector('#app')?.textContent ?? null;
            },
        });

        expect(seen).toBe('observer dashboard');
        page.close();
    });

    test('accepts a full document, not just a body fragment', async () => {
        let title: string | null = null;
        const page = await bootBrowserEntry({
            markup: '<!doctype html><html><head><title>Dashboard</title></head><body><main></main></body></html>',
            entry: async () => {
                title = document.title;
            },
        });

        expect(title).toBe('Dashboard');
        page.close();
    });

    test('fails the test when the entry throws (the observer-only crash)', async () => {
        await expect(
            bootBrowserEntry({
                markup: '<main></main>', // the create form is role-gated and absent
                entry: async () => {
                    (document.querySelector('#create-form') as HTMLElement).addEventListener('submit', () => {});
                },
            })
        ).rejects.toThrow(TypeError);
    });

    test('restores the markup and globals after a throwing entry', async () => {
        const before = globalThis.fetch;
        await expect(
            bootBrowserEntry({
                markup: '<main></main>',
                entry: async () => {
                    throw new Error('entry failed');
                },
            })
        ).rejects.toThrow('entry failed');

        expect(globalThis.fetch).toBe(before);
        expect(document.body.innerHTML).toBe('');
    });

    test('rejects unstubbed fetch calls by default', async () => {
        const page = await bootBrowserEntry({
            markup: '',
            entry: async () => {
                await expect(fetch('https://example.test/items')).rejects.toThrow('without a stub');
            },
        });

        page.close();
    });

    test('installs the provided fetch and EventSource stubs', async () => {
        const fetchStub = (() => Promise.resolve(new Response('[]'))) as typeof fetch;
        const page = await bootBrowserEntry({
            markup: '',
            fetch: fetchStub,
            // Test double: the entry only constructs and closes it.
            eventSource: FakeEventSource as unknown as typeof EventSource,
            entry: async () => {
                const response = await fetch('/items');
                expect(await response.text()).toBe('[]');
                new EventSource('/events');
            },
        });

        expect(FakeEventSource.opened[0]?.url).toBe('/events');
        page.close();
        expect(FakeEventSource.opened[0]?.closed).toBe(false);
    });

    test('passes the modelContext recorder to the entry while it runs', async () => {
        let seen: unknown;
        let insideTools = -1;
        const page = await bootBrowserEntry({
            markup: '<main></main>',
            modelContext: true,
            entry: async ({ modelContext }) => {
                seen = modelContext;
                await modelContext?.registerTool({
                    name: 'inside-entry',
                    description: 'Registered while the entry runs.',
                    inputSchema: { type: 'object' },
                    execute: () => 'ok',
                });
                insideTools = modelContext?.tools.size ?? -1;
            },
        });

        expect(seen).toBe(page.modelContext);
        expect(insideTools).toBe(1);
        expect(page.modelContext?.tools.has('inside-entry')).toBe(true);
        page.close();
        expect(document.modelContext).toBeUndefined();
    });

    test('passes an empty context when modelContext is not requested', async () => {
        let contextSeen: unknown;
        let modelContextSeen: unknown = 'unset';
        const page = await bootBrowserEntry({
            markup: '',
            entry: (context) => {
                contextSeen = context;
                modelContextSeen = context.modelContext;
            },
        });
        expect(contextSeen).toEqual({});
        expect(modelContextSeen).toBeUndefined();
        page.close();
    });

    test('modelContext installs a recording host for the entry and restores it on close', async () => {
        const page = await bootBrowserEntry({
            markup: '<main></main>',
            modelContext: true,
            entry: async () => {
                expect(document.modelContext).toBeDefined();
                await document.modelContext?.registerTool({
                    name: 'entry-tool',
                    description: 'Registered by the entry.',
                    inputSchema: { type: 'object' },
                    execute: () => 'ok',
                });
            },
        });

        expect(page.modelContext?.tools.has('entry-tool')).toBe(true);
        expect(await page.modelContext?.call('entry-tool')).toBe('ok');

        page.close();
        expect(document.modelContext).toBeUndefined();
    });

    test('close is idempotent', async () => {
        const page = await bootBrowserEntry({ markup: '<main></main>', entry: async () => {} });

        page.close();
        expect(() => page.close()).not.toThrow();
    });

    test('restores location.hash on close', async () => {
        window.location.hash = '#/before';
        const page = await bootBrowserEntry({
            markup: '<main></main>',
            entry: async () => {
                window.location.hash = '#/during';
            },
        });

        expect(window.location.hash).toBe('#/during');
        page.close();
        expect(window.location.hash).toBe('#/before');
    });

    test('boots the same @tagMapping entry twice after vi.resetModules()', async () => {
        const boot = async (): Promise<void> => {
            vi.resetModules();
            const page = await bootBrowserEntry({
                markup: '<main id="app"></main>',
                entry: async () => {
                    await import('./fixtures/tagged-element');
                },
            });
            expect(customElements.get('ndigo-test-tagged-element')).toBeDefined();
            page.close();
        };

        await boot();
        // The second evaluation defines a new class with the same name for the
        // same tag: @tagMapping treats it as re-evaluation instead of throwing.
        await expect(boot()).resolves.toBeUndefined();
    });

    test('a full document keeps its body data attributes and html attributes', async () => {
        let socketUrl: string | undefined;
        let lang: string | undefined;
        const page = await bootBrowserEntry({
            markup:
                '<!doctype html><html lang="en"><head><title>Live</title></head>' +
                '<body data-socket-url="wss://relay/ws/chat" data-incident-id="7"><main></main></body></html>',
            entry: async () => {
                // The live page reads exactly this: innerHTML alone dropped it.
                socketUrl = document.body.dataset['socketUrl'];
                lang = document.documentElement.lang;
            },
        });

        expect(socketUrl).toBe('wss://relay/ws/chat');
        expect(lang).toBe('en');
        page.close();
        // The harness restores the previous attributes.
        expect(document.body.dataset['socketUrl']).toBeUndefined();
        expect(document.documentElement.lang).not.toBe('en');
    });

    test('a provided WebSocket stub is installed for the entry and restored on close', async () => {
        const seen: unknown[] = [];
        const FakeWebSocket = class {
            constructor(public url: string) {}
        } as unknown as typeof WebSocket;
        const previous = globalThis.WebSocket;

        const page = await bootBrowserEntry({
            markup: '<main></main>',
            webSocket: FakeWebSocket,
            entry: async () => {
                seen.push(globalThis.WebSocket === FakeWebSocket);
                const socket = new WebSocket('wss://relay/ws/chat');
                seen.push((socket as unknown as { url: string }).url);
            },
        });

        expect(seen).toEqual([true, 'wss://relay/ws/chat']);
        page.close();
        // jsdom provides its own WebSocket global — the stub is gone.
        expect(globalThis.WebSocket).toBe(previous);
        expect(globalThis.WebSocket).not.toBe(FakeWebSocket);
    });
});
