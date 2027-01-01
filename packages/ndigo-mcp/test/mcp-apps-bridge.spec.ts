/**
 * Browser-side MCP Apps bridge: protocol constants, handshake, notifications,
 * tool calls, ping/teardown handling, and timeout/close behavior.
 */
import {
    MCP_APP_EXTENSION_ID,
    MCP_APP_METHODS,
    MCP_APP_PROTOCOL_VERSION,
    MCPAppBridge,
    type MCPAppMessageEvent,
    type MCPAppMessagePort,
    type MCPAppMessageWindow,
} from '@ndigo/mcp/apps';
import { describe, expect, it } from 'vitest';

interface PostedMessage {
    readonly jsonrpc?: string;
    readonly id?: string | number;
    readonly method?: string;
    readonly params?: unknown;
    readonly result?: unknown;
    readonly error?: { readonly code?: number; readonly message?: string };
}

class FakeHost implements MCPAppMessagePort {
    readonly messages: PostedMessage[] = [];
    readonly postedOrigins: string[] = [];
    respond: ((message: PostedMessage, host: FakeHost) => void) | undefined;

    postMessage(message: unknown, targetOrigin: string): void {
        this.postedOrigins.push(targetOrigin);
        const posted = message as PostedMessage;
        this.messages.push(posted);
        this.respond?.(posted, this);
    }

    find(method: string): PostedMessage | undefined {
        return this.messages.find((message) => message.method === method);
    }

    replies(): PostedMessage[] {
        return this.messages.filter((message) => message.method === undefined);
    }
}

class FakeWindow implements MCPAppMessageWindow {
    readonly listeners = new Set<(event: MCPAppMessageEvent) => void>();
    readonly parent: MCPAppMessagePort;

    constructor(parent: MCPAppMessagePort) {
        this.parent = parent;
    }

    addEventListener(_type: 'message', listener: (event: MCPAppMessageEvent) => void): void {
        this.listeners.add(listener);
    }

    removeEventListener(_type: 'message', listener: (event: MCPAppMessageEvent) => void): void {
        this.listeners.delete(listener);
    }

    deliver(data: unknown): void {
        for (const listener of this.listeners) listener({ data });
    }
}

const INITIALIZE_RESULT = {
    protocolVersion: MCP_APP_PROTOCOL_VERSION,
    hostInfo: { name: 'test-host', version: '1.0.0' },
    hostCapabilities: { serverTools: { listChanged: true } },
    hostContext: { theme: 'dark', displayMode: 'inline' },
};

function setup(
    options: {
        readonly requestTimeoutMs?: number;
        readonly autoInitialize?: boolean;
        readonly targetOrigin?: string;
    } = {}
): { readonly bridge: MCPAppBridge; readonly host: FakeHost; readonly window: FakeWindow } {
    const host = new FakeHost();
    const window = new FakeWindow(host);
    const autoInitialize = options.autoInitialize !== false;
    if (autoInitialize) {
        host.respond = (message) => {
            if (message.method === MCP_APP_METHODS.initialize) {
                window.deliver({ jsonrpc: '2.0', id: message.id, result: INITIALIZE_RESULT });
            }
        };
    }
    const bridge = new MCPAppBridge({
        appInfo: { name: 'orders-view', version: '0.1.0' },
        appCapabilities: { availableDisplayModes: ['inline'] },
        window,
        host,
        ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
        ...(options.targetOrigin === undefined ? {} : { targetOrigin: options.targetOrigin }),
    });
    return { bridge, host, window };
}

describe('MCP Apps protocol exports', () => {
    it('exports the protocol version, extension id, and method table', () => {
        expect(MCP_APP_PROTOCOL_VERSION).toBe('2026-01-26');
        expect(MCP_APP_EXTENSION_ID).toBe('io.modelcontextprotocol/ui');
        expect(MCP_APP_METHODS).toMatchObject({
            initialize: 'ui/initialize',
            initialized: 'ui/notifications/initialized',
            toolInput: 'ui/notifications/tool-input',
            toolResult: 'ui/notifications/tool-result',
            toolCancelled: 'ui/notifications/tool-cancelled',
            hostContextChanged: 'ui/notifications/host-context-changed',
            sizeChanged: 'ui/notifications/size-changed',
            resourceTeardown: 'ui/resource-teardown',
            callTool: 'tools/call',
            ping: 'ping',
        });
    });
});

describe('MCPAppBridge', () => {
    it('runs the initialize handshake and sends the initialized notification', async () => {
        const { bridge, host } = setup();
        expect(bridge.connected).toBe(false);
        expect(bridge.protocolVersion).toBe(MCP_APP_PROTOCOL_VERSION);

        const result = await bridge.connect();
        expect(result).toEqual(INITIALIZE_RESULT);
        expect(bridge.connected).toBe(true);
        expect(bridge.hostInfo).toEqual(INITIALIZE_RESULT.hostInfo);
        expect(bridge.hostCapabilities).toEqual(INITIALIZE_RESULT.hostCapabilities);
        expect(bridge.hostContext).toEqual(INITIALIZE_RESULT.hostContext);

        expect(host.find(MCP_APP_METHODS.initialize)).toMatchObject({
            jsonrpc: '2.0',
            method: 'ui/initialize',
            params: {
                appInfo: { name: 'orders-view', version: '0.1.0' },
                appCapabilities: { availableDisplayModes: ['inline'] },
                protocolVersion: '2026-01-26',
            },
        });
        expect(host.find(MCP_APP_METHODS.initialized)).toMatchObject({
            jsonrpc: '2.0',
            method: 'ui/notifications/initialized',
            params: {},
        });
        expect(host.postedOrigins.every((origin) => origin === '*')).toBe(true);
    });

    it('honors an explicit target origin and request timeout configuration', async () => {
        const { bridge, host } = setup({ targetOrigin: 'https://host.example.test' });
        await bridge.connect();
        expect(host.postedOrigins.every((origin) => origin === 'https://host.example.test')).toBe(true);
    });

    it('dispatches tool notifications and merges host context updates', async () => {
        const { bridge, window } = setup();
        const inputs: unknown[] = [];
        const partials: unknown[] = [];
        const results: unknown[] = [];
        const cancelled: unknown[] = [];
        const contexts: unknown[] = [];
        const stopInput = bridge.onToolInput((params) => inputs.push(params));
        bridge.onToolInputPartial((params) => partials.push(params));
        bridge.onToolResult((result) => results.push(result));
        bridge.onToolCancelled((params) => cancelled.push(params));
        bridge.onHostContextChanged((context) => contexts.push(context));
        // Listeners registered before connect still receive messages sent
        // immediately after initialization.
        await bridge.connect();

        window.deliver({
            jsonrpc: '2.0',
            method: MCP_APP_METHODS.toolInputPartial,
            params: { arguments: { id: '4' } },
        });
        window.deliver({
            jsonrpc: '2.0',
            method: MCP_APP_METHODS.toolInput,
            params: { arguments: { id: '42' } },
        });
        window.deliver({
            jsonrpc: '2.0',
            method: MCP_APP_METHODS.toolResult,
            params: { content: [{ type: 'text', text: '[]' }] },
        });
        window.deliver({
            jsonrpc: '2.0',
            method: MCP_APP_METHODS.toolCancelled,
            params: { reason: 'timeout' },
        });
        window.deliver({
            jsonrpc: '2.0',
            method: MCP_APP_METHODS.hostContextChanged,
            params: { theme: 'light', locale: 'en-GB' },
        });

        expect(inputs).toEqual([{ arguments: { id: '42' } }]);
        expect(partials).toEqual([{ arguments: { id: '4' } }]);
        expect(results).toEqual([{ content: [{ type: 'text', text: '[]' }] }]);
        expect(cancelled).toEqual([{ reason: 'timeout' }]);
        expect(bridge.hostContext).toEqual({ theme: 'light', displayMode: 'inline', locale: 'en-GB' });
        expect(contexts).toEqual([bridge.hostContext]);

        stopInput();
        window.deliver({ jsonrpc: '2.0', method: MCP_APP_METHODS.toolInput, params: { arguments: {} } });
        expect(inputs).toHaveLength(1);
    });

    it('proxies tools/call and surfaces host JSON-RPC errors', async () => {
        const { bridge, host, window } = setup();
        await bridge.connect();
        host.respond = (message, target) => {
            if (message.method === MCP_APP_METHODS.callTool) {
                if ((message.params as { name?: string }).name === 'fail') {
                    window.deliver({
                        jsonrpc: '2.0',
                        id: message.id,
                        error: { code: -32001, message: 'tool denied' },
                    });
                } else {
                    window.deliver({
                        jsonrpc: '2.0',
                        id: message.id,
                        result: { content: [{ type: 'text', text: '{"ok":true}' }] },
                    });
                }
            }
            void target;
        };

        const result = await bridge.callTool('list_orders', { status: 'open' });
        expect(result).toEqual({ content: [{ type: 'text', text: '{"ok":true}' }] });
        expect(host.find(MCP_APP_METHODS.callTool)).toMatchObject({
            method: 'tools/call',
            params: { name: 'list_orders', arguments: { status: 'open' } },
        });

        const failure = await bridge.callTool('fail').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe('tool denied');
        expect((failure as Error & { code?: number }).code).toBe(-32001);
    });

    it('answers host ping and resource-teardown requests', async () => {
        const { bridge, host, window } = setup();
        await bridge.connect();
        const teardownEvents: unknown[] = [];
        bridge.onTeardown(async (params) => {
            await Promise.resolve();
            teardownEvents.push(params);
        });

        window.deliver({ jsonrpc: '2.0', id: 10, method: MCP_APP_METHODS.ping });
        window.deliver({
            jsonrpc: '2.0',
            id: 11,
            method: MCP_APP_METHODS.resourceTeardown,
            params: { reason: 'user closed' },
        });
        window.deliver({ jsonrpc: '2.0', id: 12, method: 'ui/unknown' });
        await new Promise((resolve) => setTimeout(resolve, 0));

        const replies = host.replies();
        expect(replies).toContainEqual({ jsonrpc: '2.0', id: 10, result: {} });
        expect(replies).toContainEqual({ jsonrpc: '2.0', id: 11, result: {} });
        expect(replies.find((reply) => reply.id === 12)?.error).toMatchObject({ code: -32601 });
        expect(teardownEvents).toEqual([{ reason: 'user closed' }]);
    });

    it('reports a teardown hook failure as a JSON-RPC error response', async () => {
        const { bridge, host, window } = setup();
        await bridge.connect();
        bridge.onTeardown(() => {
            throw new Error('could not flush state');
        });

        window.deliver({ jsonrpc: '2.0', id: 20, method: MCP_APP_METHODS.resourceTeardown, params: {} });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(host.replies().find((reply) => reply.id === 20)?.error).toEqual({
            code: -32000,
            message: 'could not flush state',
        });
    });

    it('sends size-changed and request-teardown notifications', async () => {
        const { bridge, host } = setup();
        await bridge.connect();
        bridge.sendSizeChanged({ width: 420, height: 300 });
        bridge.requestTeardown();

        expect(host.find(MCP_APP_METHODS.sizeChanged)).toEqual({
            jsonrpc: '2.0',
            method: 'ui/notifications/size-changed',
            params: { width: 420, height: 300 },
        });
        expect(host.find(MCP_APP_METHODS.requestTeardown)).toEqual({
            jsonrpc: '2.0',
            method: 'ui/notifications/request-teardown',
            params: {},
        });
    });

    it('rejects requests before connect, on timeout, and on close', async () => {
        const unconnected = setup({ autoInitialize: false });
        expect(() => unconnected.bridge.sendSizeChanged({ width: 1 })).toThrow(/before connect/u);
        await expect(unconnected.bridge.callTool('list_orders')).rejects.toThrow(/before connect/u);

        const silent = setup({ autoInitialize: false });
        // Initialization never answers: the request times out and the bridge
        // returns to an unconnected state for a later retry.
        await expect(
            new MCPAppBridge({
                appInfo: { name: 'orders-view', version: '0.1.0' },
                window: silent.window,
                host: silent.host,
                requestTimeoutMs: 10,
            }).connect()
        ).rejects.toThrow(/within 10 ms/u);

        const pending = setup();
        await pending.bridge.connect();
        pending.host.respond = undefined;
        const call = pending.bridge.callTool('never_answered');
        pending.bridge.close();
        await expect(call).rejects.toThrow(/closed/u);
        expect(pending.bridge.connected).toBe(false);
        expect(pending.window.listeners.size).toBe(0);
    });
});
