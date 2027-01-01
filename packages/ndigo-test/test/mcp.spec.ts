/**
 * In-process MCP transport helper: tools, resources, and idempotent close.
 */
// @vitest-environment node
import { createServer, type Server as HTTPServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
    CallToolRequestSchema,
    ListResourcesRequestSchema,
    ListToolsRequestSchema,
    ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, test } from 'vitest';
import { connectMcpHttp, connectMcpServer } from '../src/mcp';

function fixtureServer(): Server {
    const server = new Server(
        { name: 'fixture', version: '1.0.0' },
        { capabilities: { tools: {}, resources: { listChanged: false } } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
            {
                name: 'echo',
                description: 'Echo a value.',
                inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
            },
        ],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
        const value = (request.params.arguments as { value?: unknown } | undefined)?.value;
        return { content: [{ type: 'text' as const, text: String(value ?? '') }] };
    });
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
        resources: [
            {
                uri: 'ui://orders/catalogue',
                name: 'Orders',
                mimeType: 'text/html;profile=mcp-app',
            },
        ],
    }));
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => ({
        contents: [
            {
                uri: request.params.uri,
                mimeType: 'text/html;profile=mcp-app',
                text: '<!doctype html><html><body><main id="orders"></main></body></html>',
            },
        ],
    }));
    return server;
}

describe('connectMcpServer', () => {
    test('connects an MCP client to a server over the in-memory transport', async () => {
        const { client, close } = await connectMcpServer(fixtureServer(), {
            name: 'orders-test',
            version: '2.0.0',
        });
        try {
            const { tools } = await client.listTools();
            expect(tools.map((tool) => tool.name)).toEqual(['echo']);

            const result = await client.callTool({ name: 'echo', arguments: { value: 'ok' } });
            expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);

            const { resources } = await client.listResources();
            expect(resources).toEqual([
                {
                    uri: 'ui://orders/catalogue',
                    name: 'Orders',
                    mimeType: 'text/html;profile=mcp-app',
                },
            ]);

            const read = await client.readResource({ uri: 'ui://orders/catalogue' });
            const block = read.contents[0];
            expect(block?.mimeType).toBe('text/html;profile=mcp-app');
            expect(block !== undefined && 'text' in block ? block.text : '').toContain('<main id="orders">');
        } finally {
            await close();
        }
    });

    test('close is idempotent', async () => {
        const { close } = await connectMcpServer(fixtureServer());
        await close();
        await expect(close()).resolves.toBeUndefined();
    });
});

describe('connectMcpHttp', () => {
    test('connects through SSE with headers and a custom fetch, then closes idempotently', async () => {
        let seenHeader: string | undefined;
        let fetchCalls = 0;
        const server = createServer((req, res) => {
            void (async () => {
                if (req.method === 'GET') {
                    res.writeHead(405, { Allow: 'POST, DELETE' });
                    res.end();
                    return;
                }
                if (req.method === 'DELETE') {
                    res.writeHead(200);
                    res.end();
                    return;
                }
                const chunks: Buffer[] = [];
                for await (const chunk of req) chunks.push(Buffer.from(chunk));
                const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                    id?: number;
                    method?: string;
                };
                const header = req.headers['x-test'];
                seenHeader ??= Array.isArray(header) ? header[0] : header;
                if (message.method === 'notifications/initialized') {
                    res.writeHead(202);
                    res.end();
                    return;
                }
                const result =
                    message.method === 'initialize'
                        ? {
                              protocolVersion: '2024-11-05',
                              capabilities: { tools: {}, resources: {} },
                              serverInfo: { name: 'fixture', version: '1.0.0' },
                          }
                        : message.method === 'tools/list'
                          ? {
                                tools: [
                                    {
                                        name: 'echo',
                                        description: 'Echo a value.',
                                        inputSchema: { type: 'object' },
                                        annotations: { readOnlyHint: true },
                                    },
                                ],
                            }
                          : message.method === 'tools/call'
                            ? { content: [{ type: 'text', text: 'ok' }] }
                            : message.method === 'resources/list'
                              ? { resources: [] }
                              : undefined;
                if (result === undefined) {
                    res.writeHead(404);
                    res.end();
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
            })().catch(() => {
                res.writeHead(500);
                res.end();
            });
        });
        await listen(server);
        try {
            const address = server.address();
            if (address === null || typeof address === 'string') throw new Error('expected a TCP address');
            const baseFetch = globalThis.fetch;
            const { client, close } = await connectMcpHttp(`http://127.0.0.1:${address.port}/mcp`, {
                name: 'http-test',
                version: '2.0.0',
                headers: { 'X-Test': 'header-value' },
                fetch: (input, init) => {
                    fetchCalls += 1;
                    return baseFetch(input, init);
                },
            });
            try {
                expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['echo']);
                expect(await client.callTool({ name: 'echo', arguments: {} })).toMatchObject({
                    content: [{ type: 'text', text: 'ok' }],
                });
                expect(seenHeader).toBe('header-value');
                expect(fetchCalls).toBeGreaterThan(0);
            } finally {
                await close();
            }
            await expect(close()).resolves.toBeUndefined();
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});

async function listen(server: HTTPServer): Promise<void> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
}
