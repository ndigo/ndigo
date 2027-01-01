// @vitest-environment node
/**
 * Streamable HTTP end to end over a real Node server, plus protected-resource
 * metadata.
 */
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { MethodParameter, MethodParameterType, toolMapping } from '@ndigo/dispatcher';
import { NODE_INCOMING_ATTRIBUTE, NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';
import { afterEach, describe, expect, it } from 'vitest';
import { getErrorMessage } from '@ndigo/util';
import { MCPHTTPEndpoint, type MCPHTTPEndpointInit, protectedResourceMetadata } from '../src/http';
import { MCPToolRegistry } from '../src/registry';
import { createUiResource, MCP_APP_MIME_TYPE } from '../src/ui-resource';
import { handlerMethod, mapping, table } from './_fixtures';

class Controller {
    @toolMapping({ name: 'get_order', readOnly: true })
    getOrder(): unknown {
        return null;
    }
}

function registry(): MCPToolRegistry {
    const parameters = [
        new MethodParameter(MethodParameterType.PATH, 'id', true, null, undefined, null, undefined, 'id'),
    ];
    return MCPToolRegistry.from(
        table([
            {
                mapping: mapping('/orders/:id'),
                handlerMethod: handlerMethod(new Controller(), 'getOrder', parameters, (route) => ({
                    id: route.params?.['id'],
                })),
            },
        ])
    );
}

let httpServer: Server | undefined;
let httpOrigin: string | undefined;
let client: Client | undefined;

const ACCEPT = 'application/json, text/event-stream';

afterEach(async () => {
    await client?.close();
    client = undefined;
    if (httpServer !== undefined) {
        await new Promise<void>((resolve) => httpServer?.close(() => resolve()));
        httpServer = undefined;
    }
    httpOrigin = undefined;
});

async function startServer(options: MCPHTTPEndpointInit = {}): Promise<string> {
    const endpoint = new MCPHTTPEndpoint(registry(), options);
    const server = createServer((req, res) => {
        void (async () => {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(Buffer.from(chunk));
            const raw = Buffer.concat(chunks).toString('utf8');
            const body = raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>);
            const route = {
                length: 0,
                id: 'http-test',
                path: req.url ?? '/mcp',
                raw: req.url ?? '/mcp',
                params: null,
                method: req.method,
                data: {},
                attributes: {
                    [NODE_INCOMING_ATTRIBUTE]: req,
                    [NODE_RESPONSE_ATTRIBUTE]: res,
                    [NODE_REQUEST_ATTRIBUTE]: {
                        headers: req.headers,
                        body,
                        cookies: {},
                        session: {},
                    },
                },
            } as unknown as Route;
            await endpoint.handle(route);
        })().catch((error: unknown) => {
            res.statusCode = 500;
            res.end(getErrorMessage(error));
        });
    });
    httpServer = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected a TCP address');
    httpOrigin = `http://127.0.0.1:${address.port}`;
    return httpOrigin;
}

async function start(options: MCPHTTPEndpointInit = {}): Promise<Client> {
    const origin = await startServer(options);
    const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`));
    const mcp = new Client({ name: 'ndigo-http-client', version: '1.0.0' });
    client = mcp;
    await mcp.connect(transport);
    return mcp;
}

function initializeRequest(id = 1): Record<string, unknown> {
    return {
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'ndigo-http-test', version: '1.0.0' },
        },
    };
}

async function postJson(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
    if (httpOrigin === undefined) throw new Error('expected a running HTTP server');
    return fetch(`${httpOrigin}/mcp`, {
        method: 'POST',
        headers: {
            Accept: ACCEPT,
            'Content-Type': 'application/json',
            ...headers,
        },
        body: JSON.stringify(body),
    });
}

async function sseMessages(response: Response): Promise<unknown[]> {
    const text = await response.text();
    return text
        .split('\n\n')
        .filter((block) => block.includes('data: '))
        .map((block) => {
            const data = block
                .split('\n')
                .filter((line) => line.startsWith('data: '))
                .map((line) => line.slice('data: '.length))
                .join('\n');
            return JSON.parse(data) as unknown;
        });
}

describe('MCPHTTPEndpoint', () => {
    it('serves tools/list and tools/call over Streamable HTTP', async () => {
        const mcp = await start();
        expect(mcp.getServerVersion()).toEqual({ name: 'ndigo', version: '0.0.1' });
        const { tools } = await mcp.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(['get_order']);

        const result = CallToolResultSchema.parse(
            await mcp.callTool({ name: 'get_order', arguments: { id: '42' } }, CallToolResultSchema)
        );
        const block = result.content.find((entry) => entry.type === 'text');
        expect(block?.type === 'text' ? JSON.parse(block.text) : null).toEqual({ id: '42' });
    });

    it('reports the configured server name and version', async () => {
        const mcp = await start({ name: 'relay', version: '2.0.0' });
        expect(mcp.getServerVersion()).toEqual({ name: 'relay', version: '2.0.0' });
    });

    it('answers stateless POST requests without an initialize handshake', async () => {
        await startServer();
        const list = await postJson(
            { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
            { 'Mcp-Protocol-Version': '2025-06-18' }
        );
        expect(list.status).toBe(200);
        expect(list.headers.get('content-type')).toBe('text/event-stream');
        const messages = await sseMessages(list);
        expect(messages[0]).toMatchObject({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'get_order' }] } });

        const unknown = await postJson({ jsonrpc: '2.0', id: 2, method: 'unknown/method', params: {} });
        expect(await sseMessages(unknown)).toEqual([
            { jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'Method not found' } },
        ]);

        const notification = await postJson({ jsonrpc: '2.0', method: 'notifications/initialized' });
        expect(notification.status).toBe(202);
        expect(await notification.text()).toBe('');
    });

    it('returns JSON responses when enableJsonResponse is true', async () => {
        await startServer({ enableJsonResponse: true });
        const response = await postJson(initializeRequest());
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('application/json');
        await expect(response.json()).resolves.toMatchObject({
            jsonrpc: '2.0',
            id: 1,
            result: { serverInfo: { name: 'ndigo', version: '0.0.1' } },
        });
    });

    it('enforces Accept, Content-Type, and protocol-version headers', async () => {
        await startServer();
        const wrongAccept = await postJson(initializeRequest(), { Accept: 'application/json' });
        expect(wrongAccept.status).toBe(406);
        expect(wrongAccept.headers.get('content-type')).toBe('application/json');
        await expect(wrongAccept.json()).resolves.toMatchObject({
            jsonrpc: '2.0',
            error: {
                code: -32000,
                message: 'Not Acceptable: Client must accept both application/json and text/event-stream',
            },
            id: null,
        });

        const wrongType = await postJson(initializeRequest(), { 'Content-Type': 'text/plain' });
        expect(wrongType.status).toBe(415);
        await expect(wrongType.json()).resolves.toMatchObject({
            error: { code: -32000, message: 'Unsupported Media Type: Content-Type must be application/json' },
        });

        const badVersion = await postJson(
            { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
            { 'Mcp-Protocol-Version': '1999-01-01' }
        );
        expect(badVersion.status).toBe(400);
        await expect(badVersion.json()).resolves.toMatchObject({
            error: { code: -32000, message: expect.stringContaining('Unsupported protocol version') },
        });
    });

    it('refuses GET and other unsupported methods without opening an SSE stream', async () => {
        await startServer();
        expect(httpOrigin).toBeDefined();
        const getWithAccept = await fetch(`${httpOrigin}/mcp`, {
            method: 'GET',
            headers: { Accept: 'text/event-stream' },
        });
        expect(getWithAccept.status).toBe(405);
        expect(getWithAccept.headers.get('allow')).toBe('POST, DELETE');
        await expect(getWithAccept.json()).resolves.toMatchObject({
            jsonrpc: '2.0',
            error: { code: -32000, message: expect.stringContaining('Method not allowed') },
            id: null,
        });

        const getPlain = await fetch(`${httpOrigin}/mcp`, { method: 'GET' });
        expect(getPlain.status).toBe(405);
        expect(getPlain.headers.get('allow')).toBe('POST, DELETE');

        const expectMethodNotAllowed = async (method: string): Promise<void> => {
            const response = await fetch(`${httpOrigin}/mcp`, {
                method,
                headers: { Accept: ACCEPT, 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            expect(response.status).toBe(405);
            expect(response.headers.get('allow')).toBe('POST, DELETE');
        };
        await expectMethodNotAllowed('PUT');
        await expectMethodNotAllowed('PATCH');

        const deleted = await fetch(`${httpOrigin}/mcp`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);
        expect(await deleted.text()).toBe('');
    });

    it('serves MCP Apps UI resources over Streamable HTTP', async () => {
        const orders = createUiResource({
            uri: 'ui://orders',
            name: 'Orders',
            body: '<main>Orders</main>',
            trustedMarkup: true,
        });
        const mcp = await start({ uiResources: [orders] });

        expect(mcp.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/ui']).toEqual({});

        const { resources } = await mcp.listResources();
        expect(resources.map((resource) => resource.uri)).toContain('ui://orders');

        const read = await mcp.readResource({ uri: 'ui://orders' });
        expect(read.contents[0]).toMatchObject({ uri: 'ui://orders', mimeType: MCP_APP_MIME_TYPE });
        const content = read.contents[0];
        expect(content !== undefined && 'text' in content ? content.text : '').toContain('<main>Orders</main>');
    });
});

describe('protectedResourceMetadata', () => {
    it('describes the resource and authorization servers', () => {
        expect(
            protectedResourceMetadata({
                resource: 'https://example.test/mcp',
                authorizationServers: ['https://auth.example.test'],
                scopesSupported: ['tools.read'],
            })
        ).toEqual({
            resource: 'https://example.test/mcp',
            authorization_servers: ['https://auth.example.test'],
            scopes_supported: ['tools.read'],
            bearer_methods_supported: ['header'],
        });
    });
});
