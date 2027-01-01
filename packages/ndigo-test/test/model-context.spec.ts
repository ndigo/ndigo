/**
 * The recording model context: install/restore, active tools, calls, abort,
 * exposedTo origin scoping, and AsWebMCPElement lifecycle integration.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest';
import { AsWebMCPElement, type WebMCPTool } from '@ndigo/view-webcomponent';
import { installModelContext, type ModelContextRecorder } from '../src/index';

const ECHO: WebMCPTool = {
    name: 'echo',
    description: 'Echo a value.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    execute: (args) => args['value'],
};

let installed: ModelContextRecorder | undefined;

afterEach(() => {
    installed?.restore();
    installed = undefined;
    document.body.innerHTML = '';
});

describe('installModelContext', () => {
    test('installs, records active tools, invokes them, and restores on cleanup', async () => {
        const host = installModelContext();
        installed = host;
        expect(document.modelContext).toBe(host);
        expect(host.tools.size).toBe(0);

        await host.registerTool(ECHO);
        expect([...host.tools.keys()]).toEqual(['echo']);
        expect(host.tools.get('echo')?.tool.inputSchema).toEqual(ECHO.inputSchema);
        expect(await host.call('echo', { value: 'hello' })).toBe('hello');

        await expect(host.registerTool(ECHO)).rejects.toThrow(/already registered/u);
        await expect(host.call('missing')).rejects.toThrow(/not registered/u);

        host.restore();
        expect(document.modelContext).toBeUndefined();
        expect(() => host.restore()).not.toThrow();
        installed = undefined;
    });

    test('restores a pre-existing document.modelContext value', () => {
        const previous = { registerTool: async () => {} };
        Object.defineProperty(document, 'modelContext', { configurable: true, value: previous });

        const host = installModelContext();
        installed = host;
        expect(document.modelContext).toBe(host);

        host.restore();
        expect(document.modelContext).toBe(previous);
        installed = undefined;
        Reflect.deleteProperty(document, 'modelContext');
    });

    test('removes a tool when its registration signal aborts; an already-aborted signal never registers', async () => {
        const host = installModelContext();
        installed = host;
        const first = new AbortController();
        await host.registerTool({ ...ECHO, name: 'first' }, { signal: first.signal });
        expect(host.tools.has('first')).toBe(true);

        first.abort();
        expect(host.tools.has('first')).toBe(false);

        const second = new AbortController();
        second.abort();
        await host.registerTool({ ...ECHO, name: 'second' }, { signal: second.signal });
        expect(host.tools.has('second')).toBe(false);
    });

    test('records exposedTo and lets calls carry the page signal', async () => {
        const host = installModelContext();
        installed = host;
        await host.registerTool(ECHO, { exposedTo: ['https://partner.example'] });
        expect(host.tools.get('echo')?.options.exposedTo).toEqual(['https://partner.example']);

        const callController = new AbortController();
        const observed = await host.call('echo', { value: 'ok' }, { signal: callController.signal });
        expect(observed).toBe('ok');

        await expect(host.call('echo', { value: 'no' }, { origin: 'https://other.example' })).rejects.toThrow(
            /not exposed to origin 'https:\/\/other.example'/u
        );
        await expect(host.call('echo', { value: 'partner' }, { origin: 'https://partner.example' })).resolves.toBe(
            'partner'
        );
    });

    test('registers tools from an AsWebMCPElement on connect and removes them on disconnect', async () => {
        const host = installModelContext();
        installed = host;
        class RecordingElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('model-context-recording-element', RecordingElement);

        const element = document.createElement('model-context-recording-element') as RecordingElement;
        document.body.append(element);
        await element.webMcpRegistrationReady();
        expect(element.webMcpRegistrationState).toBe('registered');
        expect(host.tools.has('echo')).toBe(true);
        expect(await host.call('echo', { value: 'connected' })).toBe('connected');

        element.remove();
        expect(host.tools.has('echo')).toBe(false);
    });

    test('rejects a duplicate active tool from a second element and reports the failure', async () => {
        const host = installModelContext();
        installed = host;
        class FirstElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('model-context-duplicate-first', FirstElement);
        const failures: unknown[] = [];
        class SecondElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }

            override webMcpRegistrationFailed(error: unknown): void {
                failures.push(error);
            }
        }
        customElements.define('model-context-duplicate-second', SecondElement);

        const first = new FirstElement();
        document.body.append(first);
        await first.webMcpRegistrationReady();
        expect(first.webMcpRegistrationState).toBe('registered');

        const second = new SecondElement();
        document.body.append(second);
        await expect(second.webMcpRegistrationReady()).resolves.toBeUndefined();
        expect(second.webMcpRegistrationState).toBe('failed');
        expect(failures).toHaveLength(1);
        expect(String(failures[0])).toContain("WebMCP tool 'echo' is already registered");
        expect([...host.tools.keys()]).toEqual(['echo']);
    });
});
