/**
 * Public API of `@ndigo/mcp` — MCP tools projected from Ndigo dispatch
 * metadata, with stdio and Streamable HTTP transports.
 *
 * Test a server in-process with `connectMcpServer` from `@ndigo/test`; an
 * application needs no direct `@modelcontextprotocol/sdk` dependency.
 *
 * @example
 * ```ts
 * import { MCPToolRegistry, createMcpServer } from '@ndigo/mcp';
 *
 * const registry = MCPToolRegistry.from({ getMappingEntries: () => [] });
 * const server = createMcpServer(registry, { name: 'docs', version: '1.0.0' });
 * console.log(server); // Server ready to connect to a transport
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
