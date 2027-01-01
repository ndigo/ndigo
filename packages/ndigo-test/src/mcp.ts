/**
 * In-process MCP transport helper: connect a real MCP SDK `Client` to an MCP
 * `Server` (for example the one `createMcpServer` returns) over the SDK's
 * `InMemoryTransport` linked pair — no port, child process, or app-level
 * `@modelcontextprotocol/sdk` dependency.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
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
 * Options for {@link connectMcpHttp}.
 *
 * @example
 * ```ts
 * const options: MCPHTTPTestClientOptions = {
 *     name: 'orders-test',
 *     headers: { Authorization: 'Bearer test-token' },
 * };
 * ```
 */
export interface MCPHTTPTestClientOptions extends MCPTestClientOptions {
    /** Headers sent on every request (for example `Cookie` or `Authorization`). */
    readonly headers?: HeadersInit;
    /** Custom `fetch` implementation, e.g. to route requests into an in-process dispatcher. */
    readonly fetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
}

/**
 * Connects an MCP SDK `Client` to a Streamable HTTP endpoint. The transport
 * handles the `Accept`/`Content-Type` contract and SSE or JSON responses, so
 * tests need neither an SDK dependency nor hand-parsed `event: message` frames.
 *
 * Pass `headers` for cookie-session or bearer-protected routes and `fetch` to
 * inject a custom transport. `close()` is idempotent.
 *
 * @param url - The MCP endpoint URL, e.g. `http://127.0.0.1:3000/mcp`.
 * @param options - Optional client identity, request headers, and fetch implementation.
 * @returns The connected client and its idempotent close handle.
 * @throws When the endpoint refuses the connection or handshake.
 *
 * @example
 * ```ts
 * import { connectMcpHttp } from '@ndigo/test';
 *
 * const { client, close } = await connectMcpHttp('http://127.0.0.1:3000/mcp', {
 *     headers: { Authorization: 'Bearer test-token' },
 * });
 * console.log((await client.listTools()).tools);
 * await close();
 * ```
 */
export async function connectMcpHttp(
    url: string | URL,
    options: MCPHTTPTestClientOptions = {}
): Promise<MCPTestConnection> {
    const transport = new StreamableHTTPClientTransport(new URL(url), {
        ...(options.headers === undefined ? {} : { requestInit: { headers: options.headers } }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    const client = new Client({
        name: options.name ?? 'ndigo-test-client',
        version: options.version ?? '0.0.1',
    });
    try {
        await client.connect(transport);
    } catch (error) {
        await Promise.allSettled([client.close(), transport.close()]);
        throw error;
    }
    let closed = false;
    const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await Promise.allSettled([client.close(), transport.close()]);
    };
    return { client, close };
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
