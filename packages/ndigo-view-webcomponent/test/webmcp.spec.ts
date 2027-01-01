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
        await provideWebMcpTools([ECHO], { signal: external.signal });

        external.abort();
        expect(registered.has('echo')).toBe(false);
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

        const element = document.createElement('test-webmcp-element');
        document.body.append(element);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        expect(registered.has('echo')).toBe(true);
        element.remove();
        expect(registered.has('echo')).toBe(false);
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

        const element = document.createElement('test-webmcp-failing-element');
        document.body.append(element);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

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

        const element = document.createElement('test-webmcp-pending-element');
        document.body.append(element);
        element.remove();
        release?.();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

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

    it('passes arguments positionally and forwards the execute signal as the last argument', async () => {
        class CancellableController {
            @parameters({ query: validatedBy(z.string().min(2), queryValue('query')) })
            search(query: string, signal: AbortSignal): string {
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
        controller.abort();
        expect(await tool.execute({ query: 'books' }, { signal: controller.signal })).toBe('books:true');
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
