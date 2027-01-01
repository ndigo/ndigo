/**
 * In-process MCP transport helper: connect a real MCP SDK `Client` to an MCP
 * `Server` (for example the one `createMcpServer` returns) over the SDK's
 * `InMemoryTransport` linked pair — no port, child process, or app-level
 * `@modelcontextprotocol/sdk` dependency.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';

/**
 * Client identity options for {@link connectMcpServer}.
 *
 * @example
 * ```ts
 * const options: MCPTestClientOptions = { name: 'orders-test', version: '1.0.0' };
 * ```
 */
export interface MCPTestClientOptions {
    /** Client name reported to the server (default `ndigo-test-client`). */
    readonly name?: string;
    /** Client version reported to the server (default `0.0.1`). */
    readonly version?: string;
}

/**
 * A connected in-process MCP client and its close handle.
 *
 * @example
 * ```ts
 * declare const connection: MCPTestConnection;
 * console.log(connection.client.isConnected());
 * await connection.close();
 * ```
 */
export interface MCPTestConnection {
    /** The connected MCP SDK client, for `listTools`, `callTool`, `listResources`, `readResource`, … */
    readonly client: Client;
    /** Closes both sides of the linked transport pair; idempotent. */
    close(): Promise<void>;
}

/**
 * Connects an MCP SDK `Client` to `server` over `InMemoryTransport`.
 *
 * Pass the server from `createMcpServer(...)` to exercise `tools/list`,
 * `tools/call`, `resources/list`, and `resources/read` in-process. The helper
 * carries the SDK dependency, so an application test needs no direct
 * `@modelcontextprotocol/sdk` import; `close()` is safe to call more than once.
 *
 * @param server - The MCP server to connect.
 * @param options - Optional client name/version.
 * @returns The connected client and its idempotent close handle.
 * @throws When either side fails to connect; both sides are closed first.
 *
 * @example
 * ```ts
 * import { connectMcpServer } from '@ndigo/test';
 * import { Server } from '@modelcontextprotocol/sdk/server/index.js';
 * import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
 *
 * const server = new Server({ name: 'docs', version: '1.0.0' }, { capabilities: { tools: {} } });
 * server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
 *
 * const { client, close } = await connectMcpServer(server);
 * console.log((await client.listTools()).tools); // []
 * await close();
 * ```
 */
export async function connectMcpServer(server: Server, options: MCPTestClientOptions = {}): Promise<MCPTestConnection> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({
        name: options.name ?? 'ndigo-test-client',
        version: options.version ?? '0.0.1',
    });
    try {
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    } catch (error) {
        await Promise.allSettled([client.close(), server.close()]);
        throw error;
    }
    let closed = false;
    const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await Promise.allSettled([client.close(), server.close()]);
    };
    return { client, close };
}
