/**
 * End-to-end MCP protocol over an in-memory transport.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { MethodParameter, MethodParameterType, toolMapping } from '@ndigo/dispatcher';
import { afterEach, describe, expect, it } from 'vitest';
import { MCPToolRegistry } from '../src/registry';
import { createMcpServer } from '../src/server';
import { createUiResource, MCP_APP_MIME_TYPE } from '../src/ui-resource';
import type { UIResource } from '../src/ui-resource';
import { handlerMethod, mapping, table } from './_fixtures';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
    await close?.();
    close = undefined;
});

class Controller {
    @toolMapping({ name: 'get_order', description: 'Read an order', readOnly: true })
    getOrder(): unknown {
        return null;
    }

    @toolMapping({ name: 'list_orders', readOnly: true })
    listOrders(): unknown {
        return null;
    }

    @toolMapping({ name: 'create_order' })
    createOrder(): unknown {
        return null;
    }
}

function registry(): MCPToolRegistry {
    const parameters = [
        new MethodParameter(MethodParameterType.PATH, 'id', true, null, undefined, null, undefined, 'id'),
        new MethodParameter(
            MethodParameterType.QUERY,
            'verbose',
            false,
            null,
            { source: String, target: Boolean },
            null,
            undefined,
            'verbose'
        ),
    ];
    return MCPToolRegistry.from(
        table([
            {
                mapping: mapping('/orders/:id'),
                handlerMethod: handlerMethod(new Controller(), 'getOrder', parameters, (route) => ({
                    id: route.params?.['id'],
                    verbose: route.data?.['verbose'] === true,
                })),
            },
            {
                mapping: mapping('/orders'),
                handlerMethod: handlerMethod(new Controller(), 'listOrders', [], () => []),
            },
            {
                mapping: mapping('/orders', 'POST'),
                handlerMethod: handlerMethod(new Controller(), 'createOrder', [], () => ({ created: true })),
            },
        ])
    );
}

async function connect(
    options: { registry?: MCPToolRegistry; uiResources?: readonly UIResource[] } = {}
): Promise<Client> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer(
        options.registry ?? registry(),
        options.uiResources === undefined ? {} : { uiResources: options.uiResources }
    );
    const client = new Client({ name: 'ndigo-mcp-test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    close = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

describe('createMcpServer', () => {
    it('lists tools with their JSON Schema', async () => {
        const client = await connect();
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).toEqual(['get_order', 'list_orders', 'create_order']);
        expect(tools.find((tool) => tool.name === 'get_order')).toEqual({
            name: 'get_order',
            description: 'Read an order',
            inputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string' },
                    verbose: { type: 'boolean' },
                },
                required: ['id'],
            },
            annotations: { readOnlyHint: true },
        });
        expect(tools.find((tool) => tool.name === 'list_orders')?.annotations).toEqual({ readOnlyHint: true });
        expect(tools.find((tool) => tool.name === 'create_order')?.annotations).toEqual({ readOnlyHint: false });
    });

    it('calls a tool and serializes the result', async () => {
        const client = await connect();
        const result = CallToolResultSchema.parse(
            await client.callTool({ name: 'get_order', arguments: { id: '42', verbose: true } }, CallToolResultSchema)
        );
        const block = result.content.find((entry) => entry.type === 'text');
        const text = block?.type === 'text' ? block.text : '';
        expect(JSON.parse(text)).toEqual({ id: '42', verbose: true });
    });

    it('serves MCP Apps resources and advertises the extension', async () => {
        class UIController {
            @toolMapping({
                name: 'render_orders',
                readOnly: true,
                ui: { resourceUri: 'ui://orders', visibility: ['model', 'app'] },
            })
            render(): unknown {
                return null;
            }
        }
        const uiRegistry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/ui'),
                    handlerMethod: handlerMethod(new UIController(), 'render', [], () => ({ rendered: true })),
                },
            ])
        );
        const resource = createUiResource({
            uri: 'ui://orders',
            name: 'Orders app',
            body: '<main>Orders</main>',
            css: 'main { color: red; }',
            script: 'console.log("orders");',
            csp: { connectDomains: ['https://api.example.test'] },
            permissions: { clipboardWrite: {} },
        });
        const client = await connect({ registry: uiRegistry, uiResources: [resource] });

        expect(client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/ui']).toEqual({});

        const tools = (await client.listTools()).tools;
        expect(tools[0]?._meta).toEqual({
            ui: { resourceUri: 'ui://orders', visibility: ['model', 'app'] },
        });

        const resources = (await client.listResources()).resources;
        const listed = resources.find((entry) => entry.uri === 'ui://orders');
        expect(listed?.mimeType).toBe(MCP_APP_MIME_TYPE);
        expect(listed?._meta).toEqual({
            ui: {
                csp: { connectDomains: ['https://api.example.test'] },
                permissions: { clipboardWrite: {} },
            },
        });

        const read = await client.readResource({ uri: 'ui://orders' });
        const block = read.contents[0];
        expect(block?.mimeType).toBe(MCP_APP_MIME_TYPE);
        expect(block !== undefined && 'text' in block ? block.text : '').toContain('<style>');
        expect(block?._meta).toEqual({
            ui: {
                csp: { connectDomains: ['https://api.example.test'] },
                permissions: { clipboardWrite: {} },
            },
        });
    });

    it('rejects a tool linking a UI resource that was not supplied', () => {
        class MissingUIController {
            @toolMapping({
                name: 'render_missing',
                readOnly: true,
                ui: { resourceUri: 'ui://missing', visibility: ['app'] },
            })
            render(): unknown {
                return null;
            }
        }
        const missingRegistry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/missing/ui'),
                    handlerMethod: handlerMethod(new MissingUIController(), 'render', [], () => ({ rendered: true })),
                },
            ])
        );
        expect(() => createMcpServer(missingRegistry)).toThrow(/ui:\/\/missing/u);
        expect(() => createMcpServer(missingRegistry)).toThrow(/not among uiResources/u);
        const unrelated = createUiResource({ uri: 'ui://orders', name: 'Orders', body: '' });
        expect(() => createMcpServer(missingRegistry, { uiResources: [unrelated] })).toThrow(
            /render_missing.*ui:\/\/missing/u
        );
    });

    it('reports tool failures as isError results', async () => {
        const client = await connect();
        const result = CallToolResultSchema.parse(
            await client.callTool({ name: 'missing', arguments: {} }, CallToolResultSchema)
        );
        expect(result.isError).toBe(true);
        const block = result.content.find((entry) => entry.type === 'text');
        expect(block?.type === 'text' ? block.text : '').toContain("unknown or unavailable MCP tool 'missing'");
    });

    it('returns policy denials as isError results, not protocol failures', async () => {
        class DeniedController {
            @toolMapping({ name: 'delete_order' })
            deleteOrder(): unknown {
                return null;
            }
        }
        const denied = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/:id', 'DELETE'),
                    handlerMethod: handlerMethod(new DeniedController(), 'deleteOrder', [], () => ({ deleted: true })),
                },
            ]),
            { authorize: () => false }
        );
        const client = await connect({ registry: denied });
        const result = CallToolResultSchema.parse(
            await client.callTool({ name: 'delete_order', arguments: {} }, CallToolResultSchema)
        );
        expect(result.isError).toBe(true);
        const block = result.content.find((entry) => entry.type === 'text');
        expect(block?.type === 'text' ? block.text : '').toContain("MCP tool 'delete_order' denied by policy");
    });
});
