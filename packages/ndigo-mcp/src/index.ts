/**
 * Public API of `@ndigo/mcp` — MCP tools projected from Ndigo dispatch
 * metadata, with stdio and Streamable HTTP transports.
 *
 * @example
 * ```ts
 * import { MCPToolRegistry, createMcpServer } from '@ndigo/mcp';
 * import { Client } from '@modelcontextprotocol/sdk/client/index.js';
 * import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
 *
 * const registry = MCPToolRegistry.from({ getMappingEntries: () => [] });
 * const server = createMcpServer(registry, { name: 'docs', version: '1.0.0' });
 * const client = new Client({ name: 'probe', version: '1.0.0' });
 * const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
 *
 * await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
 *
 * console.log(await client.listTools()); // { tools: [] }
 * ```
 */
export * from './errors.js';
export * from './project.js';
export * from './registry.js';
export * from './server.js';
export * from './http.js';
export * from './mcp-apps-protocol.js';
export * from './mcp-apps-bridge.js';
export * from './ui-resource.js';
