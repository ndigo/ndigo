/**
 * Browser-side MCP Apps bridge: the View half of the SEP-1865 `postMessage`
 * JSON-RPC channel. It runs the `ui/initialize` → `ui/notifications/initialized`
 * handshake, proxies `tools/call`, answers host `ping` and
 * `ui/resource-teardown` requests, and dispatches tool-input/result/cancelled,
 * host-context-changed, and size-changed traffic.
 *
 * Browser-safe: no Node imports and no DOM globals at module load. It posts to
 * `window.parent` by default, which is the host-or-sandbox window in a browser
 * iframe.
 */
/* oxlint-disable @ndigo/no-browser-globals -- browser-side MCP Apps bridge; window is accessed only after a typeof guard */
import {
    MCP_APP_METHODS,
    MCP_APP_PROTOCOL_VERSION,
    type MCPAppAppCapabilities,
    type MCPAppCallToolResult,
    type MCPAppHostCapabilities,
    type MCPAppHostContext,
    type MCPAppImplementation,
    type MCPAppInitializeResult,
    type MCPAppResourceTeardownParams,
    type MCPAppSizeChangedParams,
    type MCPAppToolCancelledParams,
    type MCPAppToolInputParams,
} from './mcp-apps-protocol.js';

/** Minimal `postMessage` sink; `window.parent` satisfies it. */
export interface MCPAppMessagePort {
    /**
     * Posts one message to the host window.
     *
     * @param message - JSON-RPC message to post.
     * @param targetOrigin - Origin to target (`'*'` for the sandboxed host).
     */
    postMessage(message: unknown, targetOrigin: string): void;
}

/** Minimal incoming message event the bridge reads (`MessageEvent` satisfies it). */
export interface MCPAppMessageEvent {
    /** The posted JSON-RPC payload. */
    readonly data: unknown;
}

/** Minimal window surface used by {@link MCPAppBridge}; a browser `window` satisfies it. */
export interface MCPAppMessageWindow {
    /**
     * Subscribes to `message` events.
     *
     * @param type - Event name (`'message'`).
     * @param listener - Event listener.
     */
    addEventListener(type: 'message', listener: (event: MCPAppMessageEvent) => void): void;
    /**
     * Unsubscribes from `message` events.
     *
     * @param type - Event name (`'message'`).
     * @param listener - Event listener.
     */
    removeEventListener(type: 'message', listener: (event: MCPAppMessageEvent) => void): void;
    /** The parent window, where the host/sandbox listens. */
    readonly parent?: MCPAppMessagePort;
}

/**
 * Event payloads dispatched by {@link MCPAppBridge}. The keys mirror the
 * inbound MCP Apps notifications plus the teardown request.
 *
 * @example
 * ```ts
 * const sizes: MCPAppBridgeEventMap['toolInput'][] = [{ arguments: { id: '42' } }];
 * ```
 */
export interface MCPAppBridgeEventMap {
    /** Complete tool arguments (`ui/notifications/tool-input`). */
    toolInput: MCPAppToolInputParams;
    /** Partial/streaming tool arguments (`ui/notifications/tool-input-partial`). */
    toolInputPartial: MCPAppToolInputParams;
    /** Tool execution result (`ui/notifications/tool-result`). */
    toolResult: MCPAppCallToolResult;
    /** Tool execution cancelled (`ui/notifications/tool-cancelled`). */
    toolCancelled: MCPAppToolCancelledParams;
    /** Host context changed; the payload is the merged context. */
    hostContextChanged: MCPAppHostContext;
    /** The host requested graceful teardown (`ui/resource-teardown`). */
    teardown: MCPAppResourceTeardownParams;
}

/**
 * Options for {@link MCPAppBridge}.
 *
 * @example
 * ```ts
 * const init: MCPAppBridgeInit = {
 *     appInfo: { name: 'orders-view', version: '1.0.0' },
 *     appCapabilities: { availableDisplayModes: ['inline'] },
 * };
 * ```
 */
export interface MCPAppBridgeInit {
    /** App identification sent in `ui/initialize` (default `ndigo-mcp-app` `0.0.1`). */
    readonly appInfo?: MCPAppImplementation;
    /** App capabilities sent in `ui/initialize` (default `{}`). */
    readonly appCapabilities?: MCPAppAppCapabilities;
    /** Protocol version sent in `ui/initialize` (default {@link MCP_APP_PROTOCOL_VERSION}). */
    readonly protocolVersion?: string;
    /** `postMessage` target origin (default `'*'`; set your host origin when known). */
    readonly targetOrigin?: string;
    /** Host port; defaults to the current window's `parent`. */
    readonly host?: MCPAppMessagePort;
    /** Window carrying `message` events; defaults to the browser `window`. */
    readonly window?: MCPAppMessageWindow;
    /** Per-request timeout in ms (default 15000; `0` disables the timeout). */
    readonly requestTimeoutMs?: number;
}

interface PendingRequest {
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
    readonly timeout: ReturnType<typeof setTimeout> | undefined;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Browser-side MCP Apps client for a View document.
 *
 * Register listeners before calling {@link MCPAppBridge.connect} so a host
 * message sent immediately after initialization is not missed. The bridge
 * merges `ui/notifications/host-context-changed` updates into
 * {@link MCPAppBridge.hostContext} and answers the host's `ping` and
 * `ui/resource-teardown` requests itself.
 *
 * @example
 * ```ts
 * import { MCPAppBridge } from '@ndigo/mcp/apps';
 *
 * const bridge = new MCPAppBridge({ appInfo: { name: 'orders-view', version: '1.0.0' } });
 * bridge.onToolResult((result) => {
 *     console.log(result.content?.[0]?.text);
 * });
 * const initialized = await bridge.connect();
 * console.log(initialized.protocolVersion); // '2026-01-26'
 * ```
 */
export class MCPAppBridge {
    readonly #options: MCPAppBridgeInit;
    readonly #toolInputListeners = new Set<(params: MCPAppToolInputParams) => void>();
    readonly #toolInputPartialListeners = new Set<(params: MCPAppToolInputParams) => void>();
    readonly #toolResultListeners = new Set<(result: MCPAppCallToolResult) => void>();
    readonly #toolCancelledListeners = new Set<(params: MCPAppToolCancelledParams) => void>();
    readonly #hostContextListeners = new Set<(context: MCPAppHostContext) => void>();
    readonly #teardownListeners = new Set<(params: MCPAppResourceTeardownParams) => void | Promise<void>>();
    readonly #pending = new Map<string, PendingRequest>();
    #window: MCPAppMessageWindow | undefined;
    #host: MCPAppMessagePort | undefined;
    #nextId = 1;
    #connectPromise: Promise<MCPAppInitializeResult> | undefined;
    #initialized: MCPAppInitializeResult | undefined;
    #hostContext: MCPAppHostContext = {};

    /**
     * Creates a bridge for one View document. Nothing is posted until
     * {@link MCPAppBridge.connect} runs.
     *
     * @param init - App identity, capabilities, and optional test seams.
     */
    constructor(init: MCPAppBridgeInit = {}) {
        this.#options = init;
    }

    /** Whether the initialize handshake completed and the bridge is attached. */
    get connected(): boolean {
        return this.#initialized !== undefined;
    }

    /** The negotiated protocol version after connect, or the requested version before it. */
    get protocolVersion(): string {
        return this.#initialized?.protocolVersion ?? this.#options.protocolVersion ?? MCP_APP_PROTOCOL_VERSION;
    }

    /** Host identification from `ui/initialize`, once connected. */
    get hostInfo(): MCPAppImplementation | undefined {
        return this.#initialized?.hostInfo;
    }

    /** Host capabilities from `ui/initialize`, once connected. */
    get hostCapabilities(): MCPAppHostCapabilities | undefined {
        return this.#initialized?.hostCapabilities;
    }

    /** The current host context, updated by `host-context-changed` notifications. */
    get hostContext(): MCPAppHostContext {
        return this.#hostContext;
    }

    /**
     * Runs the `ui/initialize` handshake and sends the initialized
     * notification. Calling it twice returns the same promise/result.
     *
     * @returns The host's initialize result.
     * @throws When no window/host is available, the host returns an error, or
     *   the initialize request times out.
     */
    async connect(): Promise<MCPAppInitializeResult> {
        if (this.#connectPromise !== undefined) return this.#connectPromise;
        this.#connectPromise = this.#initialize().catch((error: unknown) => {
            this.#connectPromise = undefined;
            this.#detach();
            throw error;
        });
        return this.#connectPromise;
    }

    /**
     * Calls an MCP server tool through the host's `tools/call` proxy.
     *
     * @param name - Tool name.
     * @param args - Tool arguments.
     * @returns The MCP `CallToolResult` returned by the host.
     * @throws When the bridge is not connected, the host returns an error, or
     *   the request times out.
     */
    callTool(name: string, args: Readonly<Record<string, unknown>> = {}): Promise<MCPAppCallToolResult> {
        return this.#request<MCPAppCallToolResult>(MCP_APP_METHODS.callTool, { name, arguments: args });
    }

    /**
     * Sends `ui/notifications/size-changed` so a flexible host can resize the
     * iframe to the View's content.
     *
     * @param size - Current width/height in pixels.
     * @throws When the bridge is not connected.
     */
    sendSizeChanged(size: MCPAppSizeChangedParams): void {
        this.#notification(MCP_APP_METHODS.sizeChanged, size);
    }

    /**
     * Sends `ui/notifications/request-teardown`, asking the host to begin
     * graceful teardown. The host answers with `ui/resource-teardown`.
     *
     * @throws When the bridge is not connected.
     */
    requestTeardown(): void {
        this.#notification(MCP_APP_METHODS.requestTeardown, {});
    }

    /**
     * Registers a listener for complete tool arguments.
     *
     * @param listener - Receives `{ arguments }`.
     * @returns An unsubscribe function.
     */
    onToolInput(listener: (params: MCPAppToolInputParams) => void): () => void {
        return subscribe(this.#toolInputListeners, listener);
    }

    /**
     * Registers a listener for partial/streaming tool arguments.
     *
     * @param listener - Receives the partial `{ arguments }`.
     * @returns An unsubscribe function.
     */
    onToolInputPartial(listener: (params: MCPAppToolInputParams) => void): () => void {
        return subscribe(this.#toolInputPartialListeners, listener);
    }

    /**
     * Registers a listener for the tool execution result.
     *
     * @param listener - Receives the standard MCP `CallToolResult`.
     * @returns An unsubscribe function.
     */
    onToolResult(listener: (result: MCPAppCallToolResult) => void): () => void {
        return subscribe(this.#toolResultListeners, listener);
    }

    /**
     * Registers a listener for tool cancellation.
     *
     * @param listener - Receives `{ reason }`.
     * @returns An unsubscribe function.
     */
    onToolCancelled(listener: (params: MCPAppToolCancelledParams) => void): () => void {
        return subscribe(this.#toolCancelledListeners, listener);
    }

    /**
     * Registers a listener for host-context changes. The listener receives
     * the merged context, which is also available as
     * {@link MCPAppBridge.hostContext}.
     *
     * @param listener - Receives the merged host context.
     * @returns An unsubscribe function.
     */
    onHostContextChanged(listener: (context: MCPAppHostContext) => void): () => void {
        return subscribe(this.#hostContextListeners, listener);
    }

    /**
     * Registers an asynchronous teardown hook. The bridge awaits every hook
     * before answering `ui/resource-teardown`; a thrown error becomes a
     * JSON-RPC error response so the host knows cleanup failed.
     *
     * @param listener - Cleanup callback; may return a promise.
     * @returns An unsubscribe function.
     */
    onTeardown(listener: (params: MCPAppResourceTeardownParams) => void | Promise<void>): () => void {
        return subscribe(this.#teardownListeners, listener);
    }

    /**
     * Removes the message listener, rejects pending requests, and resets the
     * session so the bridge can be connected again if needed.
     */
    close(): void {
        this.#detach();
        const error = new Error('MCPAppBridge closed before the host answered');
        for (const pending of this.#pending.values()) {
            if (pending.timeout !== undefined) clearTimeout(pending.timeout);
            pending.reject(error);
        }
        this.#pending.clear();
        this.#connectPromise = undefined;
        this.#initialized = undefined;
        this.#host = undefined;
        this.#hostContext = {};
    }

    readonly #messageListener = (event: MCPAppMessageEvent): void => {
        const data = event.data;
        if (!isRecord(data) || data['jsonrpc'] !== '2.0') return;
        const id = data['id'];
        const method = data['method'];
        if (typeof method === 'string') {
            if (typeof id === 'string' || typeof id === 'number') {
                void this.#handleRequest(id, method, data['params']);
            } else {
                this.#handleNotification(method, data['params']);
            }
            return;
        }
        if (typeof id === 'string' || typeof id === 'number') {
            this.#handleResponse(id, data);
        }
    };

    async #initialize(): Promise<MCPAppInitializeResult> {
        const scope = this.#options.window ?? defaultWindow();
        if (scope === undefined) {
            throw new Error(
                'MCPAppBridge requires a browser window — run it in the MCP App document or pass init.window.'
            );
        }
        const host = this.#options.host ?? scope.parent;
        if (host === undefined) {
            throw new Error('MCPAppBridge requires a host window — the MCP App iframe has no parent window.');
        }
        this.#window = scope;
        this.#host = host;
        scope.addEventListener('message', this.#messageListener);
        const result = await this.#request<MCPAppInitializeResult>(MCP_APP_METHODS.initialize, {
            appInfo: this.#options.appInfo ?? { name: 'ndigo-mcp-app', version: '0.0.1' },
            appCapabilities: this.#options.appCapabilities ?? {},
            protocolVersion: this.#options.protocolVersion ?? MCP_APP_PROTOCOL_VERSION,
        });
        this.#initialized = result;
        this.#hostContext = { ...result.hostContext };
        this.#notification(MCP_APP_METHODS.initialized, {});
        return result;
    }

    #detach(): void {
        if (this.#window !== undefined) {
            this.#window.removeEventListener('message', this.#messageListener);
            this.#window = undefined;
        }
        this.#host = undefined;
    }

    #request<TResult>(method: string, params: unknown): Promise<TResult> {
        if (this.#host === undefined) {
            return Promise.reject(new Error(`MCPAppBridge cannot send '${method}' before connect()`));
        }
        const id = this.#nextId;
        this.#nextId += 1;
        const timeoutMs = this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        return new Promise<TResult>((resolve, reject) => {
            const key = String(id);
            const timeout =
                timeoutMs > 0
                    ? setTimeout(() => {
                          this.#pending.delete(key);
                          reject(new Error(`MCP App host did not answer '${method}' within ${timeoutMs} ms`));
                      }, timeoutMs)
                    : undefined;
            this.#pending.set(key, {
                resolve: (value: unknown) => resolve(value as TResult),
                reject,
                timeout,
            });
            try {
                this.#post({
                    jsonrpc: '2.0',
                    id,
                    method,
                    ...(params === undefined ? {} : { params }),
                });
            } catch (error) {
                this.#pending.delete(key);
                if (timeout !== undefined) clearTimeout(timeout);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    #notification(method: string, params: unknown): void {
        if (this.#host === undefined) {
            throw new Error(`MCPAppBridge cannot send '${method}' before connect()`);
        }
        this.#post({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
    }

    #post(message: unknown): void {
        if (this.#host === undefined) {
            throw new Error('MCPAppBridge is not connected; call connect() first.');
        }
        this.#host.postMessage(message, this.#options.targetOrigin ?? '*');
    }

    #handleResponse(id: string | number, data: Readonly<Record<string, unknown>>): void {
        const key = String(id);
        const pending = this.#pending.get(key);
        if (pending === undefined) return;
        this.#pending.delete(key);
        if (pending.timeout !== undefined) clearTimeout(pending.timeout);
        const error = data['error'];
        if (isRecord(error)) {
            const message = typeof error['message'] === 'string' ? error['message'] : 'MCP App host returned an error';
            const failure = new Error(message);
            if (typeof error['code'] === 'number') {
                Object.assign(failure, { code: error['code'] });
            }
            pending.reject(failure);
            return;
        }
        pending.resolve(data['result']);
    }

    async #handleRequest(id: string | number, method: string, params: unknown): Promise<void> {
        if (method === MCP_APP_METHODS.ping) {
            this.#post({ jsonrpc: '2.0', id, result: {} });
            return;
        }
        if (method === MCP_APP_METHODS.resourceTeardown) {
            const teardown = isRecord(params) ? (params as MCPAppResourceTeardownParams) : {};
            try {
                await Promise.all(
                    [...this.#teardownListeners].map(async (listener) => {
                        await listener(teardown);
                    })
                );
                this.#post({ jsonrpc: '2.0', id, result: {} });
            } catch (error) {
                this.#post({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
                });
            }
            return;
        }
        this.#post({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
        });
    }

    #handleNotification(method: string, params: unknown): void {
        switch (method) {
            case MCP_APP_METHODS.toolInput: {
                const payload = isRecord(params) ? (params as MCPAppToolInputParams) : {};
                for (const listener of this.#toolInputListeners) listener(payload);
                return;
            }
            case MCP_APP_METHODS.toolInputPartial: {
                const payload = isRecord(params) ? (params as MCPAppToolInputParams) : {};
                for (const listener of this.#toolInputPartialListeners) listener(payload);
                return;
            }
            case MCP_APP_METHODS.toolResult: {
                const payload = isRecord(params) ? (params as MCPAppCallToolResult) : { content: [] };
                for (const listener of this.#toolResultListeners) listener(payload);
                return;
            }
            case MCP_APP_METHODS.toolCancelled: {
                const payload = isRecord(params) ? (params as MCPAppToolCancelledParams) : {};
                for (const listener of this.#toolCancelledListeners) listener(payload);
                return;
            }
            case MCP_APP_METHODS.hostContextChanged: {
                const update = isRecord(params) ? (params as MCPAppHostContext) : {};
                this.#hostContext = { ...this.#hostContext, ...update };
                for (const listener of this.#hostContextListeners) listener(this.#hostContext);
                return;
            }
            default:
                return;
        }
    }
}

function defaultWindow(): MCPAppMessageWindow | undefined {
    if (typeof window === 'undefined') return undefined;
    // Browser Window's MessageEvent carries `data`; the bridge reads only that
    // field and assigns the parent port structurally.
    return window as unknown as MCPAppMessageWindow;
}

function subscribe<T>(listeners: Set<(payload: T) => void>, listener: (payload: T) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
