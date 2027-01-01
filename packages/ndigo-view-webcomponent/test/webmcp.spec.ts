// @vitest-environment jsdom
/**
 * WebMCP declaration: registration, element lifecycle, and handler projection.
 */
import { type AgentTool, type AgentToolHost } from '@ndigo/core';
import { ParameterConversionError, ZodValidationError, parameters, queryValue, validatedBy } from '@ndigo/dispatcher';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
    AsWebMCPElement,
    declareWebMcpTool,
    provideWebMcpTools,
    webMcpAgentHost,
    webMcpDenied,
    webMcpToolForHandler,
} from '../src/webmcp';
import type { ModelContext, WebMCPTool } from '../src/webmcp';

interface RegisterOptions {
    readonly signal?: AbortSignal;
    readonly exposedTo?: readonly string[];
}

const registered = new Map<string, RegisterOptions>();

function installFakeContext(): void {
    const context = {
        async registerTool(tool: { name: string }, options?: RegisterOptions): Promise<void> {
            registered.set(tool.name, options ?? {});
            options?.signal?.addEventListener('abort', () => registered.delete(tool.name));
        },
    };
    Object.defineProperty(document, 'modelContext', { configurable: true, value: context });
}

const ECHO: WebMCPTool = {
    name: 'echo',
    description: 'Echo a value.',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    execute: (args) => args['value'],
};

afterEach(() => {
    Reflect.deleteProperty(document, 'modelContext');
    registered.clear();
    document.body.innerHTML = '';
});

describe('provideWebMcpTools', () => {
    it('registers tools and unregisters them when disposed', async () => {
        installFakeContext();
        const typedContext: ModelContext | undefined = document.modelContext;
        expect(typedContext).toBeDefined();
        const registration = await provideWebMcpTools([ECHO, { ...ECHO, name: 'echo_two' }]);

        expect(registration.supported).toBe(true);
        expect([...registered.keys()]).toEqual(['echo', 'echo_two']);

        registration.dispose();
        expect(registered.size).toBe(0);
    });

    it('is a no-op when the browser lacks WebMCP', async () => {
        const registration = await provideWebMcpTools([ECHO]);
        expect(registration.supported).toBe(false);
        expect(() => registration.dispose()).not.toThrow();
    });

    it('declares one tool with its exposed origins', async () => {
        installFakeContext();
        const registration = await declareWebMcpTool({ ...ECHO, exposedTo: ['https://example.test'] });
        expect(registration.supported).toBe(true);
        expect(registered.get('echo')?.exposedTo).toEqual(['https://example.test']);
    });

    it('rolls back partial registrations on failure even with an external signal', async () => {
        const active = new Map<string, RegisterOptions>();
        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                async registerTool(tool: { name: string }, options?: RegisterOptions): Promise<void> {
                    if (tool.name === 'refused') {
                        throw new Error('host refused the tool');
                    }
                    active.set(tool.name, options ?? {});
                    options?.signal?.addEventListener('abort', () => active.delete(tool.name));
                },
            },
        });
        const external = new AbortController();

        await expect(
            provideWebMcpTools([ECHO, { ...ECHO, name: 'refused' }], { signal: external.signal })
        ).rejects.toThrow('host refused the tool');

        expect([...active.keys()]).toEqual([]);
        expect(external.signal.aborted).toBe(false);
    });

    it('dispose unregisters tools with an external signal without aborting the caller signal', async () => {
        installFakeContext();
        const external = new AbortController();
        const registration = await provideWebMcpTools([ECHO], { signal: external.signal });

        expect(registered.has('echo')).toBe(true);
        registration.dispose();

        expect(registered.has('echo')).toBe(false);
        expect(external.signal.aborted).toBe(false);
    });

    it('aborts the registration when the external signal aborts', async () => {
        installFakeContext();
        const external = new AbortController();
        const registration = await provideWebMcpTools([ECHO], { signal: external.signal });

        external.abort();
        expect(registered.has('echo')).toBe(false);
        // The aborted registration still returns a supported handle whose
        // dispose is a harmless no-op.
        expect(registration.supported).toBe(true);
        expect(() => registration.dispose()).not.toThrow();
    });

    it('registers nothing for an already-aborted signal but keeps the host supported', async () => {
        let calls = 0;
        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                async registerTool(): Promise<void> {
                    calls += 1;
                },
            },
        });
        const external = new AbortController();
        external.abort('cancelled before registration');

        const registration = await provideWebMcpTools([ECHO], { signal: external.signal });

        expect(registration.supported).toBe(true);
        expect(calls).toBe(0);
        expect(external.signal.aborted).toBe(true);
        expect(() => registration.dispose()).not.toThrow();
    });

    it('reports unsupported for an absent host even with an aborted signal', async () => {
        const external = new AbortController();
        external.abort();
        const registration = await provideWebMcpTools([ECHO], { signal: external.signal });
        expect(registration.supported).toBe(false);
        expect(() => registration.dispose()).not.toThrow();
    });
});

describe('AsWebMCPElement', () => {
    it('registers on connect and aborts on disconnect', async () => {
        installFakeContext();
        class TestToolElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('test-webmcp-element', TestToolElement);

        const element = document.createElement('test-webmcp-element') as TestToolElement;
        document.body.append(element);
        await element.webMcpRegistrationReady();

        expect(registered.has('echo')).toBe(true);
        element.remove();
        expect(registered.has('echo')).toBe(false);
    });

    it('exposes registration state and a ready promise without timing hacks', async () => {
        installFakeContext();
        class StatefulElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('stateful-tool-element', StatefulElement);

        const element = document.createElement('stateful-tool-element') as StatefulElement;
        expect(element.webMcpRegistrationState).toBe('disconnected');
        expect(await element.webMcpRegistrationReady()).toBeUndefined();

        document.body.append(element);
        expect(element.webMcpRegistrationState).toBe('registering');
        const registration = await element.webMcpRegistrationReady();
        expect(registration?.supported).toBe(true);
        expect(element.webMcpRegistrationState).toBe('registered');
        expect(registered.has('echo')).toBe(true);

        element.remove();
        expect(element.webMcpRegistrationState).toBe('disconnected');
        expect(await element.webMcpRegistrationReady()).toBeUndefined();
        expect(registered.has('echo')).toBe(false);
    });

    it('reports unsupported when no host and failed when registration rejects', async () => {
        class NoHostElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('no-host-tool-element', NoHostElement);
        const noHost = document.createElement('no-host-tool-element') as NoHostElement;
        document.body.append(noHost);
        const unsupported = await noHost.webMcpRegistrationReady();
        expect(unsupported?.supported).toBe(false);
        expect(noHost.webMcpRegistrationState).toBe('unsupported');
        noHost.remove();

        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                async registerTool(): Promise<void> {
                    throw new Error('host refused registration');
                },
            },
        });
        const failures: unknown[] = [];
        class FailingStateElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }

            override webMcpRegistrationFailed(error: unknown): void {
                failures.push(error);
            }
        }
        customElements.define('failing-state-element', FailingStateElement);
        const failing = document.createElement('failing-state-element') as FailingStateElement;
        document.body.append(failing);
        expect(failing.webMcpRegistrationState).toBe('registering');
        expect(await failing.webMcpRegistrationReady()).toBeUndefined();
        expect(failing.webMcpRegistrationState).toBe('failed');
        expect(failures).toHaveLength(1);
        failing.remove();
        expect(failing.webMcpRegistrationState).toBe('disconnected');
    });

    it('reports a pending ready promise resolving undefined when disconnected first', async () => {
        const gate: { release?: () => void } = {};
        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                registerTool(): Promise<void> {
                    return new Promise<void>((resolve) => {
                        gate.release = resolve;
                    });
                },
            },
        });
        class PendingStateElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('pending-state-element', PendingStateElement);
        const element = document.createElement('pending-state-element') as PendingStateElement;
        document.body.append(element);
        const ready = element.webMcpRegistrationReady();
        expect(element.webMcpRegistrationState).toBe('registering');
        element.remove();
        expect(element.webMcpRegistrationState).toBe('disconnected');
        gate.release?.();
        await expect(ready).resolves.toBeUndefined();
        expect(element.webMcpRegistrationState).toBe('disconnected');
    });

    it('reports a rejected registration through webMcpRegistrationFailed', async () => {
        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                async registerTool(): Promise<void> {
                    throw new Error('host refused registration');
                },
            },
        });
        const errors: unknown[] = [];
        class FailingToolElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }

            override webMcpRegistrationFailed(error: unknown): void {
                errors.push(error);
            }
        }
        customElements.define('test-webmcp-failing-element', FailingToolElement);

        const element = document.createElement('test-webmcp-failing-element') as FailingToolElement;
        document.body.append(element);
        await element.webMcpRegistrationReady();

        expect(errors).toHaveLength(1);
        expect(String(errors[0])).toContain('host refused registration');
    });

    it('disposes a registration that resolves after the element disconnected', async () => {
        const active = new Map<string, RegisterOptions>();
        let release: (() => void) | undefined;
        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                registerTool(tool: { name: string }, options?: RegisterOptions): Promise<void> {
                    return new Promise<void>((resolve) => {
                        release = () => {
                            if (options?.signal?.aborted === true) {
                                resolve();
                                return;
                            }
                            active.set(tool.name, options ?? {});
                            options?.signal?.addEventListener('abort', () => active.delete(tool.name));
                            resolve();
                        };
                    });
                },
            },
        });
        class PendingToolElement extends AsWebMCPElement(HTMLElement) {
            override webMcpTools(): readonly WebMCPTool[] {
                return [ECHO];
            }
        }
        customElements.define('test-webmcp-pending-element', PendingToolElement);

        const element = document.createElement('test-webmcp-pending-element') as PendingToolElement;
        document.body.append(element);
        const ready = element.webMcpRegistrationReady();
        element.remove();
        release?.();
        await expect(ready).resolves.toBeUndefined();

        expect(active.size).toBe(0);
    });
});

describe('webMcpAgentHost', () => {
    it('registers through the neutral host contract and preserves annotations', async () => {
        const tools = new Map<string, AgentTool>();
        Object.defineProperty(document, 'modelContext', {
            configurable: true,
            value: {
                async registerTool(tool: AgentTool): Promise<void> {
                    tools.set(tool.name, tool);
                },
            },
        });
        const host: AgentToolHost = webMcpAgentHost;
        const annotations = {
            readOnlyHint: true,
            untrustedContentHint: true,
            consequentialHint: false,
            debugging: true,
        };
        const registration = await host.registerTools([{ ...ECHO, annotations }]);

        expect(registration.supported).toBe(true);
        expect(tools.get('echo')?.annotations).toEqual(annotations);

        registration.dispose();
    });
});

describe('webMcpToolForHandler', () => {
    class Controller {
        @parameters({ query: validatedBy(z.string().min(2), queryValue('query')) })
        search(query: string): string {
            return query;
        }
    }

    it('projects the validatedBy schema and validates at execution', async () => {
        const tool = webMcpToolForHandler({
            handler: new Controller(),
            method: 'search',
            name: 'search',
            description: 'Search the catalogue.',
            readOnly: true,
        });

        expect(tool.inputSchema).toEqual({
            type: 'object',
            properties: { query: { type: 'string', minLength: 2 } },
            required: ['query'],
        });
        expect(tool.annotations).toEqual({ readOnlyHint: true });
        expect(await tool.execute({ query: 'books' }, { signal: new AbortController().signal })).toBe('books');
        const untrusted: unknown = { query: 'x' };
        await expect(
            Promise.resolve().then(() =>
                tool.execute(untrusted as unknown as Record<string, unknown>, { signal: new AbortController().signal })
            )
        ).rejects.toThrow();
    });

    it('marks an optional schema optional and an explicit required fallback required', () => {
        class OptionalController {
            @parameters({ query: validatedBy(z.string().optional(), queryValue('query')) })
            search(query?: string): string {
                return query ?? '';
            }
        }
        class RequiredFallbackController {
            @parameters({ limit: queryValue('limit', { required: true }) })
            search(limit: string): string {
                return limit;
            }
        }

        const optional = webMcpToolForHandler({
            handler: new OptionalController(),
            method: 'search',
            name: 'optional_search',
            description: 'Optional query.',
        });
        expect(optional.inputSchema).toEqual({
            type: 'object',
            properties: { query: { type: 'string' } },
        });

        const fallback = webMcpToolForHandler({
            handler: new RequiredFallbackController(),
            method: 'search',
            name: 'required_fallback',
            description: 'Required limit.',
        });
        expect(fallback.inputSchema).toEqual({
            type: 'object',
            properties: { limit: { type: 'string' } },
            required: ['limit'],
        });
    });

    it('returns policy denials as isError data distinct from thrown validation errors', async () => {
        class PolicyController {
            @parameters({ id: validatedBy(z.string().min(1), queryValue('id', { required: true })) })
            update(id: string): unknown {
                return webMcpDenied(`Updating order ${id} requires approval.`);
            }
        }
        const tool = webMcpToolForHandler({
            handler: new PolicyController(),
            method: 'update',
            name: 'update_order',
            description: 'Update an order.',
            readOnly: false,
        });
        const signal = new AbortController().signal;

        const denied = await tool.execute({ id: '42' }, { signal });
        expect(denied).toEqual({
            isError: true,
            content: [{ type: 'text', text: 'Updating order 42 requires approval.' }],
        });
        expect(webMcpDenied('Forbidden')).toEqual({
            isError: true,
            content: [{ type: 'text', text: 'Forbidden' }],
        });
        await expect(Promise.resolve().then(() => tool.execute({ id: '' }, { signal }))).rejects.toThrow(
            /Failed to convert/u
        );
    });

    it('passes arguments positionally, forwards the signal, and aborts before validation', async () => {
        let calls = 0;
        class CancellableController {
            @parameters({ query: validatedBy(z.string().min(2), queryValue('query')) })
            search(query: string, signal: AbortSignal): string {
                calls += 1;
                return `${query}:${signal.aborted}`;
            }
        }
        const tool = webMcpToolForHandler({
            handler: new CancellableController(),
            method: 'search',
            name: 'search_cancellable',
            description: 'Search with cancellation.',
        });
        const controller = new AbortController();

        expect(await tool.execute({ query: 'books' }, { signal: controller.signal })).toBe('books:false');
        expect(calls).toBe(1);

        controller.abort();
        let aborted: unknown;
        try {
            tool.execute({ query: 'x' }, { signal: controller.signal });
        } catch (error) {
            aborted = error;
        }
        expect(aborted).toMatchObject({ name: 'AbortError' });
        expect(calls).toBe(1); // neither validation nor handler ran after abort
    });

    it('rejects an async handler result when the signal aborts while it is pending', async () => {
        class SlowController {
            callCount = 0;
            async load(): Promise<string> {
                this.callCount += 1;
                return 'loaded';
            }
        }
        const handler = new SlowController();
        const tool = webMcpToolForHandler({
            handler,
            method: 'load',
            name: 'load_slow',
            description: 'Load slowly.',
        });
        const controller = new AbortController();
        const pending = tool.execute({}, { signal: controller.signal }) as Promise<unknown>;
        controller.abort();

        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(handler.callCount).toBe(1);
    });

    it('throws ParameterConversionError with structured Zod issues for invalid arguments', () => {
        const tool = webMcpToolForHandler({
            handler: new Controller(),
            method: 'search',
            name: 'search_invalid',
            description: 'Search with validation.',
        });
        let thrown: unknown;
        try {
            tool.execute({ query: 'x' }, { signal: new AbortController().signal });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(ParameterConversionError);
        const error = thrown as ParameterConversionError;
        expect(error.message).toContain("Failed to convert validated parameter 'query'");
        expect(error.cause).toBeInstanceOf(ZodValidationError);
        expect((error.cause as ZodValidationError).issues.length).toBeGreaterThan(0);
    });

    it('merges annotations with readOnly precedence, always emits annotations, and keeps exposedTo', () => {
        class SimpleController {
            ping(): string {
                return 'pong';
            }
        }
        const options = {
            handler: new SimpleController(),
            method: 'ping',
            name: 'ping',
            description: 'Ping.',
        };
        const explicit = webMcpToolForHandler({
            ...options,
            readOnly: false,
            annotations: { readOnlyHint: true, debugging: true },
            exposedTo: ['https://example.test'],
        });
        expect(explicit.annotations).toEqual({ readOnlyHint: false, debugging: true });
        expect(explicit.exposedTo).toEqual(['https://example.test']);

        const defaulted = webMcpToolForHandler(options);
        expect(defaulted.annotations).toEqual({});
        expect(defaulted.exposedTo).toBeUndefined();
    });

    it('projects Zod defaults and ignores extractor defaultValue', async () => {
        class DefaultsController {
            @parameters({
                limit: validatedBy(z.string().default('20'), queryValue('limit')),
                raw: queryValue('raw', { defaultValue: 'ignored' }),
            })
            list(limit: string, raw?: string): string {
                return `${limit}:${raw ?? 'none'}`;
            }
        }
        const tool = webMcpToolForHandler({
            handler: new DefaultsController(),
            method: 'list',
            name: 'list_defaults',
            description: 'List with defaults.',
        });

        expect(tool.inputSchema).toEqual({
            type: 'object',
            properties: {
                limit: { type: 'string', default: '20' },
                raw: { type: 'string' },
            },
        });
        expect(await tool.execute({}, { signal: new AbortController().signal })).toBe('20:none');
    });

    it('throws at construction when a Zod schema cannot be projected to JSON Schema', () => {
        class UnconvertibleController {
            @parameters({ at: validatedBy(z.date(), queryValue('at')) })
            at(at: Date): Date {
                return at;
            }
        }

        expect(() =>
            webMcpToolForHandler({
                handler: new UnconvertibleController(),
                method: 'at',
                name: 'at',
                description: 'Unconvertible schema.',
            })
        ).toThrow(/Date cannot be represented in JSON Schema/u);
    });
});
