/**
 * In-process MCP transport helper: tools, resources, and idempotent close.
 */
// @vitest-environment node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
    CallToolRequestSchema,
    ListResourcesRequestSchema,
    ListToolsRequestSchema,
    ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, test } from 'vitest';
import { connectMcpServer } from '../src/mcp';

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
