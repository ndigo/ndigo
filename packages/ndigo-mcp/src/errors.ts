/**
 * Registry policy errors: a tool call refused by `authorize`, or withheld
 * pending a person's confirmation (`confirm`).
 */

/**
 * Options for {@link MCPToolDeniedError}.
 *
 * @example
 * ```ts
 * const options: MCPToolDeniedInit = { confirm: 'Ask the person before sending.' };
 * ```
 */
export interface MCPToolDeniedInit {
    /** The person-facing confirmation sentence that withheld the call. */
    readonly confirm?: string;
    /** Why the registry withheld the tool (a disabled surface), when no policy function decided. */
    readonly reason?: string;
}

/**
 * Thrown when a registry policy refuses a tool call. Transports render it as
 * an `isError` tool result, never as a protocol failure.
 *
 * @example
 * ```ts
 * import { MCPToolDeniedError } from '@ndigo/mcp';
 *
 * const error = new MCPToolDeniedError('send_email', { confirm: 'Ask the person before sending.' });
 *
 * console.log(error.message); // 'Needs a person: Ask the person before sending.'
 * console.log(error.tool); // 'send_email'
 * ```
 */
export class MCPToolDeniedError extends Error {
    /** The refused tool's name. */
    readonly tool: string;
    /** The required confirmation sentence, when the refusal is a pending confirmation. */
    readonly confirm?: string;
    /** Why the tool is unavailable, when a disabled surface (not a policy function) withheld it. */
    readonly reason?: string;

    /**
     * Creates the error.
     *
     * @param tool - The refused tool's name.
     * @param init - The confirmation sentence or the surface reason, when there is one.
     */
    constructor(tool: string, init: MCPToolDeniedInit = {}) {
        super(
            init.confirm !== undefined
                ? `Needs a person: ${init.confirm}`
                : init.reason !== undefined
                  ? `MCP tool '${tool}' is unavailable: ${init.reason}`
                  : `MCP tool '${tool}' denied by policy`
        );
        this.name = 'MCPToolDeniedError';
        this.tool = tool;
        if (init.confirm !== undefined) this.confirm = init.confirm;
        if (init.reason !== undefined) this.reason = init.reason;
    }
}
