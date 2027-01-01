/**
 * The browser WebMCP host contract: the `document.modelContext` API a
 * supporting host exposes. It is not in `lib.dom` yet, so the framework types
 * it here; `@ndigo/view-webcomponent` augments `Document` and `@ndigo/test`
 * ships a recording implementation.
 */
import type { AgentTool } from './agent-bridge.js';

/**
 * A tool definition handed to {@link ModelContext.registerTool}.
 *
 * The neutral {@link AgentTool} shape without the host-scoped `exposedTo`
 * field: origin scoping travels in the register options instead.
 *
 * @example
 * ```ts
 * import type { ModelContextTool } from '@ndigo/core';
 *
 * const tool: ModelContextTool = {
 *     name: 'echo',
 *     description: 'Echo a value.',
 *     inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *     execute: (args) => args['value'],
 * };
 * ```
 */
export type ModelContextTool = Omit<AgentTool, 'exposedTo'>;

/**
 * Options for {@link ModelContext.registerTool}.
 *
 * @example
 * ```ts
 * import type { ModelContextRegisterOptions } from '@ndigo/core';
 *
 * const options: ModelContextRegisterOptions = { exposedTo: ['https://partner.example'] };
 * ```
 */
export interface ModelContextRegisterOptions {
    /** Cancels the registration when aborted; the host removes the tool. */
    readonly signal?: AbortSignal;
    /** Secure origins allowed to call the tool from a cross-origin embedding. */
    readonly exposedTo?: readonly string[];
}

/**
 * The browser's WebMCP model context (`document.modelContext`), when the host
 * provides one. Feature-detect `registerTool` before registering.
 *
 * @example
 * ```ts
 * import type { ModelContext } from '@ndigo/core';
 *
 * const context: ModelContext = {
 *     registerTool: async (tool) => {
 *         console.log(tool.name);
 *     },
 * };
 * ```
 */
export interface ModelContext {
    /**
     * Registers one tool with the host. The host removes the tool when
     * `options.signal` aborts and rejects a duplicate or refused tool.
     *
     * @param tool - The tool definition to register.
     * @param options - Registration cancellation and origin-scope options.
     * @returns Resolves once the tool is active.
     */
    registerTool(tool: ModelContextTool, options?: ModelContextRegisterOptions): Promise<void>;
}
