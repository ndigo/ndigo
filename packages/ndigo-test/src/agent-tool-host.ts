/**
 * Recording implementation of the neutral `AgentToolHost` contract. It tracks
 * active tools, every registration's options and lifecycle, and every call's
 * arguments, cancellation signal, result, or error for assertions in bridge
 * and adapter tests.
 */
import type { AgentTool, AgentToolHost, AgentToolHostOptions, AgentToolRegistration } from '@ndigo/core';

/**
 * Options for {@link RecordingAgentToolHost.call}.
 *
 * @example
 * ```ts
 * const options: AgentToolCallOptions = { signal: new AbortController().signal };
 * ```
 */
export interface AgentToolCallOptions {
    /** Cancellation signal forwarded to the tool's `execute` context. */
    readonly signal?: AbortSignal;
}

/**
 * One recorded registration attempt. `active` is `true` while the registration
 * is installed and flips to `false` when disposed or cancelled by its signal.
 *
 * @example
 * ```ts
 * declare const registration: RecordedAgentToolRegistration;
 * console.log(registration.active, registration.options.signal?.aborted);
 * ```
 */
export interface RecordedAgentToolRegistration {
    /** The tools passed to `registerTools`, in declaration order. */
    readonly tools: readonly AgentTool[];
    /** The options passed to `registerTools` (including any caller signal). */
    readonly options: AgentToolHostOptions;
    /** Whether this registration's tools are currently installed. */
    readonly active: boolean;
}

/**
 * One completed recorded tool call.
 *
 * @example
 * ```ts
 * declare const call: RecordedAgentToolCall;
 * console.log(call.name, call.args, call.result);
 * ```
 */
export interface RecordedAgentToolCall {
    /** Tool name called. */
    readonly name: string;
    /** A shallow copy of the arguments passed to the call. */
    readonly args: Readonly<Record<string, unknown>>;
    /** The cancellation signal passed to the tool's `execute` context. */
    readonly signal: AbortSignal;
    /** The resolved tool result, when the call succeeded. */
    readonly result?: unknown;
    /** The thrown error, when the call rejected. */
    readonly error?: unknown;
}

/**
 * Options for {@link RecordingAgentToolHost}.
 *
 * @example
 * ```ts
 * const init: RecordingAgentToolHostInit = {
 *     beforeRegister: async () => {
 *         await Promise.resolve();
 *     },
 * };
 * ```
 */
export interface RecordingAgentToolHostInit {
    /**
     * Awaited before a registration becomes active. Use it to model a slow
     * host or hold registration pending; if the caller's signal aborts while it
     * waits, nothing is installed and the registration resolves supported with
     * a no-op dispose.
     */
    readonly beforeRegister?: (tools: readonly AgentTool[], options: AgentToolHostOptions) => void | Promise<void>;
}

function isAborted(signal: AbortSignal | undefined): boolean {
    return signal?.aborted === true;
}

/**
 * In-memory recording `AgentToolHost` for neutral agent-tool and bridge tests.
 *
 * Duplicate active tool names are rejected (matching the strict host rule),
 * registration signals remove their tools, `dispose()` is idempotent, and the
 * caller-owned signal is never aborted by the host. Inspect {@link tools},
 * {@link registrations}, and {@link calls} directly instead of waiting on
 * timing hacks; {@link call} passes a cancellation signal to `execute` and
 * records the result or error.
 *
 * @example
 * ```ts
 * import { RecordingAgentToolHost } from '@ndigo/test';
 *
 * const host = new RecordingAgentToolHost();
 * const registration = await host.registerTools([
 *     {
 *         name: 'echo',
 *         description: 'Echo a value.',
 *         inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *         execute: (args) => args['value'],
 *     },
 * ]);
 * console.log(await host.call('echo', { value: 'ok' }), host.tools.has('echo')); // 'ok' true
 * registration.dispose();
 * console.log(host.tools.size, host.registrations[0]?.active); // 0 false
 * ```
 */
export class RecordingAgentToolHost implements AgentToolHost {
    readonly #tools = new Map<string, AgentTool>();
    readonly #registrations: RecordedAgentToolRegistration[] = [];
    readonly #calls: RecordedAgentToolCall[] = [];
    readonly #beforeRegister: RecordingAgentToolHostInit['beforeRegister'];

    /**
     * Creates a recording host.
     *
     * @param init - Optional slow-host hook.
     */
    constructor(init: RecordingAgentToolHostInit = {}) {
        this.#beforeRegister = init.beforeRegister;
    }

    /** Currently active tools keyed by name, in declaration order. */
    get tools(): ReadonlyMap<string, AgentTool> {
        return this.#tools;
    }

    /** Every registration attempt, including disposed and cancelled ones. */
    get registrations(): readonly RecordedAgentToolRegistration[] {
        return this.#registrations;
    }

    /** Completed calls, in invocation order. */
    get calls(): readonly RecordedAgentToolCall[] {
        return this.#calls;
    }

    /**
     * Registers tools with the host. Duplicate active names reject; an
     * already-aborted signal installs nothing and returns a supported no-op
     * registration; disposing or aborting removes only this registration's
     * tools and never aborts the caller signal.
     *
     * @param tools - The tools to register.
     * @param options - Optional caller-owned cancellation signal.
     * @returns The registration handle; `dispose()` is idempotent.
     */
    async registerTools(
        tools: readonly AgentTool[],
        options: AgentToolHostOptions = {}
    ): Promise<AgentToolRegistration> {
        const snapshot = [...tools];
        let active = false;
        const record: RecordedAgentToolRegistration = {
            tools: snapshot,
            options,
            get active() {
                return active;
            },
        };
        this.#registrations.push(record);

        if (isAborted(options.signal)) {
            return { supported: true, dispose: () => undefined };
        }
        if (this.#beforeRegister !== undefined) {
            await this.#beforeRegister(snapshot, options);
            if (isAborted(options.signal)) {
                return { supported: true, dispose: () => undefined };
            }
        }

        const names = new Set<string>();
        for (const tool of snapshot) {
            if (names.has(tool.name) || this.#tools.has(tool.name)) {
                throw new Error(`Agent tool '${tool.name}' is already registered`);
            }
            names.add(tool.name);
        }
        for (const tool of snapshot) this.#tools.set(tool.name, tool);
        active = true;

        let disposed = false;
        const dispose = (): void => {
            if (disposed) return;
            disposed = true;
            active = false;
            options.signal?.removeEventListener('abort', onAbort);
            for (const tool of snapshot) {
                if (this.#tools.get(tool.name) === tool) this.#tools.delete(tool.name);
            }
        };
        const onAbort = (): void => {
            dispose();
        };
        options.signal?.addEventListener('abort', onAbort, { once: true });
        return { supported: true, dispose };
    }

    /**
     * Invokes an active tool and records the call.
     *
     * @param name - Tool name.
     * @param args - Tool arguments.
     * @param options - Optional call cancellation signal.
     * @returns The tool's result.
     * @throws When the tool is not active or `execute` throws/rejects.
     */
    async call(name: string, args: Record<string, unknown> = {}, options: AgentToolCallOptions = {}): Promise<unknown> {
        const tool = this.#tools.get(name);
        if (tool === undefined) {
            throw new Error(`Agent tool '${name}' is not registered`);
        }
        const signal = options.signal ?? new AbortController().signal;
        const recordedArgs = { ...args };
        try {
            const result = await tool.execute(args, { signal });
            this.#calls.push({ name, args: recordedArgs, signal, result });
            return result;
        } catch (error) {
            this.#calls.push({ name, args: recordedArgs, signal, error });
            throw error;
        }
    }
}
