/**
 * MCP Apps protocol constants and message types (SEP-1865, protocol
 * `2026-01-26`). Pure browser-safe definitions — no Node or DOM imports — so
 * a UI bundle and the server share the same names and shapes.
 *
 * The host and the View exchange JSON-RPC 2.0 messages over `postMessage`.
 * The bridge in `@ndigo/mcp/apps` implements this protocol; these exports let
 * applications inspect messages or build custom bridges without hard-coding
 * method names or the protocol version.
 */
import type { UICSPConfig, UIResourcePermissions, UIVisibility } from './ui-resource.js';

/** The MCP Apps extension identifier advertised in MCP capabilities. */
export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** The SEP-1865 protocol version (`2026-01-26`) this package implements. */
export const MCP_APP_PROTOCOL_VERSION = '2026-01-26';

/**
 * Method names used by the MCP Apps host ↔ View channel. The `ui/*` methods
 * are extension-defined; `tools/call`, `ping`, and `resources/read` are the
 * standard MCP methods a View may send through the host.
 */
export const MCP_APP_METHODS = {
    /** View → Host: initialize handshake request. */
    initialize: 'ui/initialize',
    /** View → Host: initialization complete notification. */
    initialized: 'ui/notifications/initialized',
    /** Host → View: complete tool arguments notification. */
    toolInput: 'ui/notifications/tool-input',
    /** Host → View: partial/streaming tool arguments notification. */
    toolInputPartial: 'ui/notifications/tool-input-partial',
    /** Host → View: tool execution result notification. */
    toolResult: 'ui/notifications/tool-result',
    /** Host → View: tool execution cancelled notification. */
    toolCancelled: 'ui/notifications/tool-cancelled',
    /** Host → View: partial host-context update notification. */
    hostContextChanged: 'ui/notifications/host-context-changed',
    /** View → Host: view size changed notification. */
    sizeChanged: 'ui/notifications/size-changed',
    /** Host → View: graceful teardown request. */
    resourceTeardown: 'ui/resource-teardown',
    /** View → Host: request the host tear the view down. */
    requestTeardown: 'ui/notifications/request-teardown',
    /** View → Host: request a display-mode change. */
    requestDisplayMode: 'ui/request-display-mode',
    /** View → Host: open an external URL. */
    openLink: 'ui/open-link',
    /** View → Host: send a message to the host chat. */
    message: 'ui/message',
    /** View → Host: update model context without a follow-up turn. */
    updateModelContext: 'ui/update-model-context',
    /** View → Host: persist view state for the next render. */
    setViewState: 'ui/set-view-state',
    /** View → Host: request a host-mediated file download. */
    downloadFile: 'ui/download-file',
    /** View → Host (proxied): call an MCP server tool. */
    callTool: 'tools/call',
    /** View → Host (proxied): list MCP server tools. */
    listTools: 'tools/list',
    /** View → Host (proxied): read an MCP server resource. */
    readResource: 'resources/read',
    /** View ↔ Host: standard MCP connection health check. */
    ping: 'ping',
} as const;

/**
 * A method name from {@link MCP_APP_METHODS}.
 *
 * @example
 * ```ts
 * const method: MCPAppMethod = 'ui/initialize';
 * ```
 */
export type MCPAppMethod = (typeof MCP_APP_METHODS)[keyof typeof MCP_APP_METHODS];

/**
 * App or host identification (`Implementation` from MCP).
 *
 * @example
 * ```ts
 * const info: MCPAppImplementation = { name: 'orders-view', version: '1.0.0' };
 * ```
 */
export interface MCPAppImplementation {
    /** Application name. */
    readonly name: string;
    /** Application version. */
    readonly version: string;
    /** Optional human-readable title. */
    readonly title?: string;
}

/**
 * Display mode supported by the View or host.
 *
 * @example
 * ```ts
 * const mode: MCPAppDisplayMode = 'inline';
 * ```
 */
export type MCPAppDisplayMode = 'inline' | 'fullscreen' | 'pip';

/**
 * Host color theme preference.
 *
 * @example
 * ```ts
 * const theme: MCPAppTheme = 'dark';
 * ```
 */
export type MCPAppTheme = 'light' | 'dark';

/**
 * Tool visibility values (`McpUiToolVisibility`): model-visible and/or
 * callable by the app only.
 *
 * @example
 * ```ts
 * const visibility: MCPAppVisibility = 'app';
 * ```
 */
export type MCPAppVisibility = UIVisibility;

/**
 * Capabilities the View declares in `ui/initialize`.
 *
 * @example
 * ```ts
 * const capabilities: MCPAppAppCapabilities = { availableDisplayModes: ['inline'] };
 * ```
 */
export interface MCPAppAppCapabilities {
    /** Experimental feature flags. */
    readonly experimental?: Readonly<Record<string, object>>;
    /** App-exposed tools. */
    readonly tools?: {
        /** App supports `tools/list_changed` notifications. */
        readonly listChanged?: boolean;
    };
    /** Display modes the View supports. */
    readonly availableDisplayModes?: readonly MCPAppDisplayMode[];
}

/**
 * Capabilities the host returns in `ui/initialize`.
 *
 * @example
 * ```ts
 * const capabilities: MCPAppHostCapabilities = { serverTools: { listChanged: true } };
 * ```
 */
export interface MCPAppHostCapabilities {
    /** Experimental feature flags. */
    readonly experimental?: Readonly<Record<string, object>>;
    /** Host supports opening external URLs. */
    readonly openLinks?: Readonly<Record<string, never>>;
    /** Host supports host-mediated file downloads. */
    readonly downloadFile?: Readonly<Record<string, never>>;
    /** Host can proxy tool calls to the MCP server. */
    readonly serverTools?: {
        /** Host supports `tools/list_changed` notifications. */
        readonly listChanged?: boolean;
    };
    /** Host can proxy resource reads to the MCP server. */
    readonly serverResources?: {
        /** Host supports `resources/list_changed` notifications. */
        readonly listChanged?: boolean;
    };
    /** Host accepts `notifications/message` log messages. */
    readonly logging?: Readonly<Record<string, never>>;
    /** Sandbox configuration applied by the host. */
    readonly sandbox?: {
        /** Permissions granted by the host. */
        readonly permissions?: UIResourcePermissions;
        /** CSP domains approved by the host. */
        readonly csp?: UICSPConfig;
    };
    /** Host accepts `ui/update-model-context` updates. */
    readonly updateModelContext?: Readonly<Record<string, unknown>>;
    /** Host supports `ui/set-view-state` persistence. */
    readonly viewState?: {
        /** Largest state accepted, in UTF-8 bytes. */
        readonly maxBytes: number;
        /** View sees the saved state but cannot change it. */
        readonly readOnly?: boolean;
    };
    /** Host supports receiving `ui/message` content. */
    readonly message?: Readonly<Record<string, unknown>>;
    /** Host supports LLM sampling from the View. */
    readonly sampling?: {
        /** Host supports tool use during sampling. */
        readonly tools?: Readonly<Record<string, never>>;
    };
}

/**
 * Host environment context passed in `ui/initialize` and updated through
 * `ui/notifications/host-context-changed`. Unknown fields are preserved.
 *
 * @example
 * ```ts
 * const context: MCPAppHostContext = { theme: 'dark', displayMode: 'inline' };
 * ```
 */
export interface MCPAppHostContext {
    /** Unknown/future host fields. */
    readonly [key: string]: unknown;
    /** Metadata of the tool call that instantiated the View. */
    readonly toolInfo?: {
        /** JSON-RPC id of the instantiating `tools/call`. */
        readonly id?: string | number;
        /** Tool definition (`name`, `inputSchema`, …). */
        readonly tool?: unknown;
    };
    /** Current color theme preference. */
    readonly theme?: MCPAppTheme;
    /** Theming variables and font CSS from the host. */
    readonly styles?: {
        /** CSS custom-property values keyed by `--*` variable name. */
        readonly variables?: Readonly<Record<string, string | undefined>>;
        /** Injectable CSS blocks. */
        readonly css?: {
            /** Font-loading CSS (`@font-face` / `@import`). */
            readonly fonts?: string;
        };
    };
    /** How the View is currently displayed. */
    readonly displayMode?: MCPAppDisplayMode;
    /** Display modes the host supports. */
    readonly availableDisplayModes?: readonly MCPAppDisplayMode[];
    /** Container dimensions (`width`/`height` fixed, or `maxWidth`/`maxHeight`). */
    readonly containerDimensions?: Readonly<Record<string, number | undefined>>;
    /** User's language and region in BCP 47 format. */
    readonly locale?: string;
    /** User's IANA timezone. */
    readonly timeZone?: string;
    /** Host application identifier. */
    readonly userAgent?: string;
    /** Platform type. */
    readonly platform?: 'web' | 'desktop' | 'mobile';
    /** Device input capabilities. */
    readonly deviceCapabilities?: {
        /** Device supports touch input. */
        readonly touch?: boolean;
        /** Device supports hover interactions. */
        readonly hover?: boolean;
    };
    /** Mobile safe-area boundaries in pixels. */
    readonly safeAreaInsets?: {
        /** Top inset. */
        readonly top: number;
        /** Right inset. */
        readonly right: number;
        /** Bottom inset. */
        readonly bottom: number;
        /** Left inset. */
        readonly left: number;
    };
    /** Saved View state (`ui/set-view-state`), or `null`. */
    readonly viewState?: Readonly<Record<string, unknown>> | null;
}

/**
 * JSON-RPC 2.0 request envelope.
 *
 * @example
 * ```ts
 * const request: MCPAppJSONRPCRequest = { jsonrpc: '2.0', id: 1, method: 'ping' };
 * ```
 */
export interface MCPAppJSONRPCRequest<TMethod extends string = string, TParams = unknown> {
    /** JSON-RPC version marker. */
    readonly jsonrpc: '2.0';
    /** Request id echoed in the response. */
    readonly id: string | number;
    /** Method name. */
    readonly method: TMethod;
    /** Method parameters, when present. */
    readonly params?: TParams;
}

/**
 * JSON-RPC 2.0 notification envelope.
 *
 * @example
 * ```ts
 * const notification: MCPAppJSONRPCNotification = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/initialized',
 * };
 * ```
 */
export interface MCPAppJSONRPCNotification<TMethod extends string = string, TParams = unknown> {
    /** JSON-RPC version marker. */
    readonly jsonrpc: '2.0';
    /** Method name. */
    readonly method: TMethod;
    /** Method parameters, when present. */
    readonly params?: TParams;
}

/**
 * JSON-RPC 2.0 success response envelope.
 *
 * @example
 * ```ts
 * const response: MCPAppJSONRPCSuccessResponse = { jsonrpc: '2.0', id: 1, result: {} };
 * ```
 */
export interface MCPAppJSONRPCSuccessResponse<TResult = unknown> {
    /** JSON-RPC version marker. */
    readonly jsonrpc: '2.0';
    /** The request id being answered. */
    readonly id: string | number;
    /** Method result. */
    readonly result: TResult;
}

/**
 * JSON-RPC 2.0 error response envelope.
 *
 * @example
 * ```ts
 * const response: MCPAppJSONRPCErrorResponse = {
 *     jsonrpc: '2.0',
 *     id: 1,
 *     error: { code: -32601, message: 'Method not found' },
 * };
 * ```
 */
export interface MCPAppJSONRPCErrorResponse {
    /** JSON-RPC version marker. */
    readonly jsonrpc: '2.0';
    /** The request id being answered, or `null` when unknown. */
    readonly id?: string | number | null;
    /** Error details. */
    readonly error: {
        /** Numeric JSON-RPC error code. */
        readonly code: number;
        /** Short error message. */
        readonly message: string;
        /** Optional structured error data. */
        readonly data?: unknown;
    };
}

/**
 * Any JSON-RPC 2.0 response envelope.
 *
 * @example
 * ```ts
 * const response: MCPAppJSONRPCResponse = { jsonrpc: '2.0', id: 1, result: {} };
 * ```
 */
export type MCPAppJSONRPCResponse = MCPAppJSONRPCSuccessResponse | MCPAppJSONRPCErrorResponse;

/**
 * `ui/initialize` request parameters.
 *
 * @example
 * ```ts
 * const params: MCPAppInitializeParams = {
 *     appInfo: { name: 'orders-view', version: '1.0.0' },
 *     appCapabilities: {},
 *     protocolVersion: MCP_APP_PROTOCOL_VERSION,
 * };
 * ```
 */
export interface MCPAppInitializeParams {
    /** App identification. */
    readonly appInfo: MCPAppImplementation;
    /** App capabilities. */
    readonly appCapabilities: MCPAppAppCapabilities;
    /** Protocol version the app supports. */
    readonly protocolVersion: string;
}

/**
 * `ui/initialize` result returned by the host.
 *
 * @example
 * ```ts
 * const result = {} as MCPAppInitializeResult;
 * console.log(result.protocolVersion);
 * ```
 */
export interface MCPAppInitializeResult {
    /** Negotiated protocol version. */
    readonly protocolVersion: string;
    /** Host identification. */
    readonly hostInfo: MCPAppImplementation;
    /** Host capabilities. */
    readonly hostCapabilities: MCPAppHostCapabilities;
    /** Initial host context. */
    readonly hostContext: MCPAppHostContext;
    /** Additional host fields preserved for forward compatibility. */
    readonly [key: string]: unknown;
}

/**
 * `ui/initialize` request message (View → Host).
 *
 * @example
 * ```ts
 * const message = {} as MCPAppInitializeRequest;
 * console.log(message.method);
 * ```
 */
export type MCPAppInitializeRequest = MCPAppJSONRPCRequest<typeof MCP_APP_METHODS.initialize, MCPAppInitializeParams>;

/**
 * `ui/notifications/initialized` notification (View → Host).
 *
 * @example
 * ```ts
 * const message: MCPAppInitializedNotification = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/initialized',
 * };
 * ```
 */
export type MCPAppInitializedNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.initialized,
    Readonly<Record<string, never>>
>;

/**
 * Parameters of `ui/notifications/tool-input` and
 * `ui/notifications/tool-input-partial`.
 *
 * @example
 * ```ts
 * const params: MCPAppToolInputParams = { arguments: { id: '42' } };
 * ```
 */
export interface MCPAppToolInputParams {
    /** Tool call arguments (or a partial recovery while streaming). */
    readonly arguments?: Readonly<Record<string, unknown>>;
}

/**
 * `ui/notifications/tool-input` notification (Host → View).
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/tool-input',
 *     params: { arguments: { id: '42' } },
 * } satisfies MCPAppToolInputNotification;
 * ```
 */
export type MCPAppToolInputNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.toolInput,
    MCPAppToolInputParams
>;

/**
 * `ui/notifications/tool-input-partial` notification (Host → View).
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/tool-input-partial',
 *     params: { arguments: { id: '4' } },
 * } satisfies MCPAppToolInputPartialNotification;
 * ```
 */
export type MCPAppToolInputPartialNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.toolInputPartial,
    MCPAppToolInputParams
>;

/**
 * One content block inside a `CallToolResult`.
 *
 * @example
 * ```ts
 * const block: MCPAppToolContentBlock = { type: 'text', text: '{"ok":true}' };
 * ```
 */
export interface MCPAppToolContentBlock {
    /** Block kind (`text`, `image`, `resource`, …). */
    readonly type: string;
    /** Text payload for `text` blocks. */
    readonly text?: string;
    /** Additional MCP content-block fields. */
    readonly [key: string]: unknown;
}

/**
 * Standard MCP `CallToolResult`, delivered as `ui/notifications/tool-result`
 * and returned by `tools/call`.
 *
 * @example
 * ```ts
 * const result: MCPAppCallToolResult = { content: [{ type: 'text', text: '[]' }] };
 * ```
 */
export interface MCPAppCallToolResult {
    /** Result content blocks. */
    readonly content?: readonly MCPAppToolContentBlock[];
    /** `true` when the tool call failed. */
    readonly isError?: boolean;
    /** Optional structured result. */
    readonly structuredContent?: Readonly<Record<string, unknown>>;
    /** Additional MCP result fields. */
    readonly [key: string]: unknown;
}

/**
 * `ui/notifications/tool-result` notification (Host → View).
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/tool-result',
 *     params: { content: [{ type: 'text', text: '{}' }] },
 * } satisfies MCPAppToolResultNotification;
 * ```
 */
export type MCPAppToolResultNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.toolResult,
    MCPAppCallToolResult
>;

/**
 * Parameters of `ui/notifications/tool-cancelled`.
 *
 * @example
 * ```ts
 * const params: MCPAppToolCancelledParams = { reason: 'user action' };
 * ```
 */
export interface MCPAppToolCancelledParams {
    /** Optional cancellation reason. */
    readonly reason?: string;
}

/**
 * `ui/notifications/tool-cancelled` notification (Host → View).
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/tool-cancelled',
 *     params: { reason: 'timeout' },
 * } satisfies MCPAppToolCancelledNotification;
 * ```
 */
export type MCPAppToolCancelledNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.toolCancelled,
    MCPAppToolCancelledParams
>;

/**
 * `ui/notifications/host-context-changed` notification (Host → View). Params
 * are a partial context update to merge into the current host context.
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/host-context-changed',
 *     params: { theme: 'light' },
 * } satisfies MCPAppHostContextChangedNotification;
 * ```
 */
export type MCPAppHostContextChangedNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.hostContextChanged,
    MCPAppHostContext
>;

/**
 * Parameters of `ui/notifications/size-changed`.
 *
 * @example
 * ```ts
 * const params: MCPAppSizeChangedParams = { width: 420, height: 300 };
 * ```
 */
export interface MCPAppSizeChangedParams {
    /** Viewport width in pixels. */
    readonly width?: number;
    /** Viewport height in pixels. */
    readonly height?: number;
}

/**
 * `ui/notifications/size-changed` notification (View → Host).
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/size-changed',
 *     params: { width: 420, height: 300 },
 * } satisfies MCPAppSizeChangedNotification;
 * ```
 */
export type MCPAppSizeChangedNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.sizeChanged,
    MCPAppSizeChangedParams
>;

/**
 * Parameters of the host's `ui/resource-teardown` request.
 *
 * @example
 * ```ts
 * const params: MCPAppResourceTeardownParams = { reason: 'user closed the view' };
 * ```
 */
export interface MCPAppResourceTeardownParams {
    /** Optional reason the host is tearing the View down. */
    readonly reason?: string;
    /** Additional host fields. */
    readonly [key: string]: unknown;
}

/**
 * `ui/resource-teardown` request (Host → View).
 *
 * @example
 * ```ts
 * const message = { jsonrpc: '2.0', id: 7, method: 'ui/resource-teardown', params: {} } satisfies MCPAppResourceTeardownRequest;
 * ```
 */
export type MCPAppResourceTeardownRequest = MCPAppJSONRPCRequest<
    typeof MCP_APP_METHODS.resourceTeardown,
    MCPAppResourceTeardownParams
>;

/**
 * Success result for `ui/resource-teardown`.
 *
 * @example
 * ```ts
 * const result: MCPAppResourceTeardownResult = {};
 * ```
 */
export type MCPAppResourceTeardownResult = Readonly<Record<string, unknown>>;

/**
 * `ui/notifications/request-teardown` notification (View → Host).
 *
 * @example
 * ```ts
 * const message: MCPAppRequestTeardownNotification = {
 *     jsonrpc: '2.0',
 *     method: 'ui/notifications/request-teardown',
 * };
 * ```
 */
export type MCPAppRequestTeardownNotification = MCPAppJSONRPCNotification<
    typeof MCP_APP_METHODS.requestTeardown,
    Readonly<Record<string, never>>
>;

/**
 * Parameters of a View's `tools/call` request.
 *
 * @example
 * ```ts
 * const params: MCPAppCallToolParams = { name: 'list_orders', arguments: {} };
 * ```
 */
export interface MCPAppCallToolParams {
    /** Tool name. */
    readonly name: string;
    /** Tool arguments. */
    readonly arguments?: Readonly<Record<string, unknown>>;
}

/**
 * `tools/call` request sent by the View through the host.
 *
 * @example
 * ```ts
 * const message = {
 *     jsonrpc: '2.0',
 *     id: 3,
 *     method: 'tools/call',
 *     params: { name: 'list_orders', arguments: {} },
 * } satisfies MCPAppCallToolRequest;
 * ```
 */
export type MCPAppCallToolRequest = MCPAppJSONRPCRequest<typeof MCP_APP_METHODS.callTool, MCPAppCallToolParams>;

/**
 * `ping` request (View ↔ Host).
 *
 * @example
 * ```ts
 * const message = { jsonrpc: '2.0', id: 9, method: 'ping' } satisfies MCPAppPingRequest;
 * ```
 */
export type MCPAppPingRequest = MCPAppJSONRPCRequest<typeof MCP_APP_METHODS.ping, Readonly<Record<string, never>>>;

/**
 * Incoming message shape handled by the bridge: a JSON-RPC request,
 * notification, or response.
 *
 * @example
 * ```ts
 * const message = {} as MCPAppInboundMessage;
 * console.log('jsonrpc' in message ? message.jsonrpc : undefined);
 * ```
 */
export type MCPAppInboundMessage =
    | MCPAppJSONRPCRequest
    | MCPAppJSONRPCNotification
    | MCPAppJSONRPCSuccessResponse
    | MCPAppJSONRPCErrorResponse;
