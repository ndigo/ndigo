/**
 * Streamable HTTP endpoint for a tool registry, mounted on an ordinary
 * dispatcher route. The route participates in the normal interceptor chain,
 * so auth, rate limiting, CSRF, and feature gates apply before the transport
 * sees the request.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { InspectManifest } from '@ndigo/inspect';
import { getNodeRequest, NODE_INCOMING_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';
import type { MCPToolRegistry } from './registry.js';
import { createMcpServer } from './server.js';
import type { UIResource } from './ui-resource.js';
import { FrameworkError } from '@ndigo/core';

/**
 * Options for {@link MCPHTTPEndpoint}.
 *
 * @example
 * ```ts
 * const options: MCPHTTPEndpointInit = { source: 'http' };
 * ```
 */
export interface MCPHTTPEndpointInit {
    /** Server name reported in the `initialize` result's `serverInfo`; defaults to `'ndigo'`. */
    readonly name?: string;
    /** Server version reported in the `initialize` result's `serverInfo`; defaults to `'0.0.1'`. */
    readonly version?: string;
    /** The application manifest, exposed as MCP resources. */
    readonly inspect?: InspectManifest;
    /** MCP Apps `ui://` resources served as `text/html;profile=mcp-app`. */
    readonly uiResources?: readonly UIResource[];
    /**
     * The transport label recorded on tool-call spans as
     * `gen_ai.tool.call.source`; the endpoint defaults to `'http'`.
     */
    readonly source?: string;
    /**
     * Answer POST JSON-RPC requests with `application/json` instead of the
     * default `text/event-stream`; defaults to `false`. Notifications still
     * answer `202` with an empty body.
     */
    readonly enableJsonResponse?: boolean;
}

/**
 * A stateless Streamable HTTP MCP endpoint.
 *
 * Wire it into an application with a methodless route:
 *
 * ```ts
 * @requestMapping({ value: '/mcp' })
 * async mcp(route: Route) { await endpoint.handle(route); }
 * ```
 *
 * Each request gets a fresh transport (no session, and no `initialize`
 * handshake is required). POST requires
 * `Accept: application/json, text/event-stream` and
 * `Content-Type: application/json`; DELETE returns an empty `200`. GET and
 * other methods are refused with `405` (`Allow: POST, DELETE`) because a
 * stateless endpoint has no server-initiated SSE stream to offer.
 *
 * @example
 * ```ts
 * import { MCPHTTPEndpoint, MCPToolRegistry } from '@ndigo/mcp';
 *
 * const endpoint = new MCPHTTPEndpoint(MCPToolRegistry.from({ getMappingEntries: () => [] }));
 *
 * // `handle` reads the raw Node request/response a dispatcher route carries.
 * try {
 *     await endpoint.handle({ attributes: {} } as never);
 * } catch (error) {
 *     console.log((error as Error).message); // '@ndigo/mcp HTTP transport requires the Node platform adapter'
 * }
 * ```
 */
export class MCPHTTPEndpoint {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MCPHTTPEndpoint".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MCPHTTPEndpoint]"
     */
    get [Symbol.toStringTag](): string {
        return 'MCPHTTPEndpoint';
    }

    readonly #registry: MCPToolRegistry;
    readonly #config: MCPHTTPEndpointInit;

    /**
     * Creates the endpoint.
     *
     * @param registry - The projected tools.
     * @param init - Endpoint options.
     */
    constructor(registry: MCPToolRegistry, init: MCPHTTPEndpointInit = {}) {
        this.#registry = registry;
        this.#config = init;
    }

    /**
     * Handles one HTTP request from a dispatcher route.
     *
     * @param route - The route carrying the raw Node request and response.
     * @returns A promise that resolves once the transport finished.
     */
    async handle(route: Route): Promise<void> {
        const req = route.attributes[NODE_INCOMING_ATTRIBUTE] as IncomingMessage | undefined;
        const res = route.attributes[NODE_RESPONSE_ATTRIBUTE] as ServerResponse | undefined;
        if (req === undefined || res === undefined) {
            throw new FrameworkError('@ndigo/mcp HTTP transport requires the Node platform adapter');
        }
        if (req.method !== 'POST' && req.method !== 'DELETE') {
            res.writeHead(405, {
                Allow: 'POST, DELETE',
                'Content-Type': 'application/json',
            });
            res.end(
                JSON.stringify({
                    jsonrpc: '2.0',
                    error: {
                        code: -32000,
                        message: 'Method not allowed. Stateless MCP endpoint accepts POST and DELETE only.',
                    },
                    id: null,
                })
            );
            return;
        }
        const { enableJsonResponse = false, source = 'http', ...serverInit } = this.#config;
        const server = createMcpServer(this.#registry, { ...serverInit, source });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse });
        const close = (): void => {
            void transport.close();
            void server.close();
        };
        res.once('close', close);
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, getNodeRequest(route)?.body);
        } catch (error) {
            res.off('close', close);
            close();
            throw error;
        }
    }
}

/**
 * Options for {@link protectedResourceMetadata}.
 *
 * @example
 * ```ts
 * const options: ProtectedResourceMetadataOptions = {
 *     resource: 'https://mcp.example.com/mcp',
 *     authorizationServers: ['https://auth.example.com'],
 * };
 * ```
 */
export interface ProtectedResourceMetadataOptions {
    /** The protected resource identifier (the MCP endpoint URL). */
    readonly resource: string;
    /** Authorization server issuer URLs. */
    readonly authorizationServers: readonly string[];
    /** Scopes the resource accepts. */
    readonly scopesSupported?: readonly string[];
}

/**
 * Builds RFC 9728 protected-resource metadata for an MCP endpoint.
 *
 * @param options - Resource identifier and authorization servers.
 * @returns The metadata document.
 *
 * @example
 * ```ts
 * const metadata = protectedResourceMetadata({
 *     resource: 'https://mcp.example.com/mcp',
 *     authorizationServers: ['https://auth.example.com'],
 * });
 * ```
 */
export function protectedResourceMetadata(options: ProtectedResourceMetadataOptions): Record<string, unknown> {
    return {
        resource: options.resource,
        authorization_servers: [...options.authorizationServers],
        ...(options.scopesSupported === undefined ? {} : { scopes_supported: [...options.scopesSupported] }),
        bearer_methods_supported: ['header'],
    };
}
