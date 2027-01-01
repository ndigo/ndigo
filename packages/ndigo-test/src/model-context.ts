/**
 * Recording `document.modelContext` double for WebMCP tests.
 */
/* oxlint-disable @ndigo/no-browser-globals -- jsdom-only fixture: installModelContext requires a DOM and throws before touching globals when none is installed */
import { IllegalStateError } from '@ndigo/core';
import type { ModelContext, ModelContextRegisterOptions, ModelContextTool } from '@ndigo/core';

/** One active tool registered with the recording model context. */
export interface RecordedModelContextTool {
    /** The tool definition the code registered (without `exposedTo`). */
    readonly tool: ModelContextTool;
    /** The options passed to `registerTool` (`signal` and `exposedTo`). */
    readonly options: ModelContextRegisterOptions;
}

/**
 * Options for {@link ModelContextRecorder.call}.
 *
 * @example
 * ```ts
 * const call: ModelContextCallOptions = { origin: 'https://partner.example' };
 * ```
 */
export interface ModelContextCallOptions {
    /** Cancellation signal forwarded to the tool's execute context. */
    readonly signal?: AbortSignal;
    /**
     * Caller origin. Omit it (or pass the page's own origin) for a same-origin
     * call; a cross-origin caller needs an `origin` listed in the tool's
     * `exposedTo` registration option.
     */
    readonly origin?: string;
}

/**
 * A recording `document.modelContext` installed by
 * {@link installModelContext}. It records active tools, removes them when
 * their registration signal aborts, and invokes them on demand.
 *
 * @example
 * ```ts
 * import { installModelContext } from '@ndigo/test';
 *
 * const modelContext = installModelContext();
 * const registration = await modelContext.registerTool({
 *     name: 'echo',
 *     description: 'Echo a value.',
 *     inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *     execute: (args) => args['value'],
 * });
 * const result = await modelContext.call('echo', { value: 'ok' });
 * console.log(result, modelContext.tools.has('echo')); // 'ok' true
 * modelContext.restore();
 * ```
 */
export interface ModelContextRecorder extends ModelContext {
    /** Active tools by name; aborted registrations are absent. */
    readonly tools: ReadonlyMap<string, RecordedModelContextTool>;
    /**
     * Invokes an active tool by name.
     *
     * @param name - The registered tool name.
     * @param args - The tool arguments.
     * @param options - Caller origin and cancellation signal.
     * @returns The tool's result.
     * @throws When the tool is not active or a cross-origin caller is not in
     *   the tool's `exposedTo` list.
     */
    call(name: string, args?: Record<string, unknown>, options?: ModelContextCallOptions): Promise<unknown>;
    /** Restores the previous `document.modelContext` descriptor. Idempotent. */
    restore(): void;
}

/**
 * Installs a recording `document.modelContext` (the WebMCP host surface is not
 * in `lib.dom` yet) and returns it for assertions and tool calls. Aborting the
 * registration signal removes the tool, a duplicate active name rejects, and
 * `call` enforces `exposedTo` for cross-origin callers.
 *
 * Call `restore()` when the test finishes (or use
 * `bootBrowserEntry({ modelContext: true })` /
 * `bootWebApplication(..., { modelContext: true })`, which install and restore
 * one for you).
 *
 * @returns The installed recorder and its `restore` method.
 * @throws IllegalStateError Without a DOM (run under `// @vitest-environment jsdom`).
 *
 * @example
 * ```ts
 * import { installModelContext } from '@ndigo/test';
 *
 * const modelContext = installModelContext();
 * // define/append the element; registration is asynchronous
 * const result = await modelContext.call('search_items', { query: 'tea' });
 * console.log(result, modelContext.tools.size);
 * modelContext.restore();
 * ```
 */
export function installModelContext(): ModelContextRecorder {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
        throw new IllegalStateError(
            'installModelContext requires a DOM — run the test under // @vitest-environment jsdom.'
        );
    }

    const previousDescriptor = Object.getOwnPropertyDescriptor(document, 'modelContext');
    const pageOrigin = window.location.origin;
    const tools = new Map<string, RecordedModelContextTool>();
    const stopListening = new Set<() => void>();
    let restored = false;

    const registerTool = async (tool: ModelContextTool, options: ModelContextRegisterOptions = {}): Promise<void> => {
        if (tools.has(tool.name)) {
            throw new Error(`WebMCP tool '${tool.name}' is already registered`);
        }
        if (options.signal?.aborted === true) {
            return;
        }
        const record: RecordedModelContextTool = { tool, options };
        tools.set(tool.name, record);
        if (options.signal !== undefined) {
            const signal = options.signal;
            const onAbort = (): void => {
                if (tools.get(tool.name) === record) {
                    tools.delete(tool.name);
                }
                signal.removeEventListener('abort', onAbort);
                stopListening.delete(stop);
            };
            const stop = (): void => {
                signal.removeEventListener('abort', onAbort);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            stopListening.add(stop);
        }
    };

    const call = async (
        name: string,
        args: Record<string, unknown> = {},
        options: ModelContextCallOptions = {}
    ): Promise<unknown> => {
        const record = tools.get(name);
        if (record === undefined) {
            throw new Error(`WebMCP tool '${name}' is not registered`);
        }
        const origin = options.origin;
        if (origin !== undefined && origin !== pageOrigin) {
            const exposedTo = record.options.exposedTo;
            if (exposedTo === undefined || !exposedTo.includes(origin)) {
                throw new Error(`WebMCP tool '${name}' is not exposed to origin '${origin}'`);
            }
        }
        return record.tool.execute(args, { signal: options.signal ?? new AbortController().signal });
    };

    const restore = (): void => {
        if (restored) {
            return;
        }
        restored = true;
        for (const stop of stopListening) {
            stop();
        }
        stopListening.clear();
        if (previousDescriptor === undefined) {
            Reflect.deleteProperty(document, 'modelContext');
        } else {
            Object.defineProperty(document, 'modelContext', previousDescriptor);
        }
    };

    const recorder: ModelContextRecorder = {
        tools,
        registerTool,
        call,
        restore,
    };
    Object.defineProperty(document, 'modelContext', {
        configurable: true,
        enumerable: true,
        value: recorder,
    });
    return recorder;
}
