/**
 * WebMCP tool declaration for browser components: feature-detected
 * `document.modelContext.registerTool`, AbortSignal lifecycle, and schema
 * projection from the same `@parameters` + `validatedBy` metadata the HTTP
 * route and MCP tool use.
 *
 * The tool shape and safety hints are the neutral agent-bridge contract from
 * `@ndigo/core`; this module is its first host adapter.
 */
import {
    type AgentTool,
    type AgentToolAnnotations,
    type AgentToolDeniedResult,
    type AgentToolHost,
    type AgentToolHostOptions,
    type AgentToolRegistration,
    type Constructable,
    type ModelContext,
    type ModelContextRegisterOptions,
    type ModelContextTool,
} from '@ndigo/core';
import { type MethodParameter, resolveParameters } from '@ndigo/dispatcher';
import { getLogger } from '@ndigo/log';
import { z } from 'zod';

const logger = getLogger('ndigo-view-webcomponent:webmcp');

/**
 * Safety hints understood by WebMCP hosts — the neutral
 * {@link AgentToolAnnotations} vocabulary.
 *
 * @example
 * ```ts
 * type _Alias = WebMCPToolAnnotations;
 * ```
 */
export type WebMCPToolAnnotations = AgentToolAnnotations;

/** A tool registered with the browser's model context — the neutral {@link AgentTool} shape. */
export type WebMCPTool = AgentTool;

/** A handler's policy-denial result — the neutral `AgentToolDeniedResult` shape. */
export type WebMCPDeniedResult = AgentToolDeniedResult;

/**
 * The browser WebMCP host contract (`ModelContext`, `ModelContextTool`,
 * `ModelContextRegisterOptions`), re-exported from `@ndigo/core` and typed on
 * `Document.modelContext`.
 *
 * @example
 * ```ts
 * import type { ModelContext, ModelContextTool } from '@ndigo/view-webcomponent';
 *
 * const tool: ModelContextTool = {
 *     name: 'echo',
 *     description: 'Echo a value.',
 *     inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *     execute: (args) => args['value'],
 * };
 * declare const context: ModelContext;
 * await context.registerTool(tool);
 * ```
 */
export type { ModelContext, ModelContextRegisterOptions, ModelContextTool };

/**
 * Builds a policy-denial result for a WebMCP handler.
 *
 * Return it from a handler when application policy refuses the request; the
 * result keeps the MCP `isError` shape (`{ isError: true, content: [...] }`)
 * so the agent can read the refusal instead of seeing a crash. Throw only for
 * bugs and validation failures. A browser host refusing registration or
 * execution is separate: registration rejects (and `AsWebMCPElement` reports
 * it via `webMcpRegistrationFailed`), while a host call refusal is returned by
 * the host itself.
 *
 * @param reason - The agent-readable refusal reason.
 * @returns The denial result.
 *
 * @example
 * ```ts
 * import { webMcpDenied } from '@ndigo/view-webcomponent';
 *
 * const denied = webMcpDenied('Order changes require approval.');
 * console.log(denied.isError); // true
 * ```
 */
export function webMcpDenied(reason: string): WebMCPDeniedResult {
    return { isError: true, content: [{ type: 'text', text: reason }] };
}

/**
 * Registration outcome — the neutral {@link AgentToolRegistration} handle.
 * `supported` is false when the browser lacks WebMCP.
 *
 * @example
 * ```ts
 * type _Alias = WebMCPRegistration;
 * ```
 */
export type WebMCPRegistration = AgentToolRegistration;

/** Options for {@link provideWebMcpTools}. */
export type WebMCPOptions = AgentToolHostOptions;

declare global {
    interface Document {
        /**
         * The browser's WebMCP model context, when the host provides it.
         * Feature-detect `document.modelContext?.registerTool` before use;
         * `@ndigo/view-webcomponent` augments `Document` because the API is
         * not in `lib.dom` yet.
         */
        readonly modelContext?: ModelContext;
    }
}

function getModelContext(): ModelContext | undefined {
    if (typeof document === 'undefined') return undefined;
    const context: unknown = document.modelContext;
    if (typeof context !== 'object' || context === null) return undefined;
    const candidate = context as { readonly registerTool?: unknown };
    if (typeof candidate.registerTool !== 'function') return undefined;
    return context as ModelContext;
}

/**
 * Registers one WebMCP tool. Unsupported browsers return a no-op registration.
 *
 * @param tool - The tool definition.
 * @param options - Optional external cancellation signal.
 * @returns The registration handle.
 *
 * @example
 * ```ts
 * import { declareWebMcpTool } from '@ndigo/view-webcomponent';
 *
 * const tool = {
 *     name: 'echo',
 *     description: 'Echo a value.',
 *     inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *     execute: (args: Record<string, unknown>) => args['value'],
 * };
 * const registration = await declareWebMcpTool(tool);
 * console.log(registration.supported);
 * ```
 */
export async function declareWebMcpTool(tool: WebMCPTool, options: WebMCPOptions = {}): Promise<WebMCPRegistration> {
    return provideWebMcpTools([tool], options);
}

/**
 * Registers a set of WebMCP tools under one internal AbortController.
 *
 * An external `options.signal` is chained to the internal controller: it
 * cancels the registration when aborted, while `dispose()` aborts only the
 * internal registration (and never the caller's signal). A failed registration
 * aborts the internal controller too, so tools that registered before the
 * failure are rolled back instead of remaining active. If the host is absent
 * the result is `{ supported: false, dispose() {} }`; if the host is present
 * but `options.signal` is already aborted, nothing is registered and the
 * result is `{ supported: true, dispose() {} }`.
 *
 * @param tools - The tools to register.
 * @param options - Optional external cancellation signal.
 * @returns The registration handle; `dispose()` unregisters the tools.
 *
 * @example
 * ```ts
 * import { provideWebMcpTools } from '@ndigo/view-webcomponent';
 *
 * const tool = {
 *     name: 'echo',
 *     description: 'Echo a value.',
 *     inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *     execute: (args: Record<string, unknown>) => args['value'],
 * };
 * const registration = await provideWebMcpTools([tool]);
 * registration.dispose();
 * ```
 */
export async function provideWebMcpTools(
    tools: readonly WebMCPTool[],
    options: WebMCPOptions = {}
): Promise<WebMCPRegistration> {
    const context = getModelContext();
    if (context === undefined) {
        return { supported: false, dispose: () => {} };
    }
    const external = options.signal;
    if (external?.aborted === true) {
        // Host is present but the registration was cancelled before it began:
        // register nothing, leave the caller-owned signal untouched.
        return { supported: true, dispose: () => {} };
    }
    const controller = new AbortController();
    const abortFromExternal = (): void => controller.abort(external?.reason);
    if (external !== undefined) {
        external.addEventListener('abort', abortFromExternal, { once: true });
    }
    const detach = (): void => {
        external?.removeEventListener('abort', abortFromExternal);
    };
    try {
        await Promise.all(
            tools.map((tool) => {
                const { exposedTo, ...definition } = tool;
                return context.registerTool(definition, {
                    signal: controller.signal,
                    ...(exposedTo === undefined ? {} : { exposedTo }),
                });
            })
        );
    } catch (error) {
        controller.abort(error);
        detach();
        throw error;
    }
    let disposed = false;
    return {
        supported: true,
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            controller.abort();
            detach();
        },
    };
}

/**
 * The WebMCP adapter over the neutral {@link AgentToolHost} contract — the
 * first host adapter. Code that registers tools through this binding is
 * host-agnostic: the planned UI SDK adapter implements the same contract, so
 * the swap replaces this object and nothing else.
 */
export const webMcpAgentHost: AgentToolHost = {
    registerTools: (tools, options) => provideWebMcpTools(tools, options),
};

/** Options for {@link webMcpToolForHandler}. */
export interface WebMCPHandlerToolOptions {
    /** The handler instance (or class instance) carrying `@parameters`. */
    readonly handler: object;
    /** The decorated method name. */
    readonly method: string;
    /** WebMCP tool name. */
    readonly name: string;
    /** Tool description. */
    readonly description: string;
    /**
     * Read-only hint. When present it overwrites `annotations.readOnlyHint`;
     * when omitted, an `annotations.readOnlyHint` value passes through.
     */
    readonly readOnly?: boolean;
    /**
     * Neutral safety hints. The projected tool always carries an `annotations`
     * object: these fields pass through, `readOnly` overwrites `readOnlyHint`
     * when set, and the object is `{}` when no hint is provided.
     */
    readonly annotations?: WebMCPToolAnnotations;
    /**
     * Secure origins allowed to call this tool from a cross-origin embedding.
     * Omitted leaves the host's same-origin default; the page's own origin
     * does not need to be listed. Stripped from the tool definition and passed
     * as the `registerTool` option.
     */
    readonly exposedTo?: readonly string[];
}

/**
 * Projects a handler method and its `@parameters`/`validatedBy` metadata into
 * a WebMCP tool. Arguments are validated with the same extractor converters
 * the HTTP route uses, then passed to the method as positional arguments in
 * declaration order. The execute context's `AbortSignal` is appended as the
 * final argument, so a trailing undeclared `signal: AbortSignal` parameter can
 * observe cancellation (handlers without one ignore the extra argument).
 *
 * `required` combines the extractor's `required` flag with whether the Zod
 * schema's input projection marks the property required (`z.string()` does;
 * `.optional()` and `.default(...)` do not).
 *
 * Schemas are converted to draft 2020-12 input JSON Schema; the top-level
 * `$schema` is stripped, and constructs `z.toJSONSchema` cannot represent
 * (for example `z.date()` or `z.custom()`) throw when the tool is built.
 * Extractor `defaultValue` is neither projected nor applied here — declare
 * `.default(...)` on the Zod schema so it appears in the schema and runs at
 * call time.
 *
 * The method does not need `@routeMapping`: `@parameters` alone resolves as
 * the dispatcher's `'route'` mapping kind. Parameter names come from the
 * method signature (`function.toString()`), so minification or renaming
 * parameters breaks projection — keep tool handlers' parameter names intact.
 *
 * A `validatedBy` argument failure throws `ParameterConversionError` (its
 * `cause` is a `ZodValidationError`) synchronously before the handler runs.
 * For a policy refusal, return `webMcpDenied(reason)` instead of throwing.
 *
 * Cancellation: `execute` calls `context.signal.throwIfAborted()` before
 * validation and again after a synchronous or asynchronous handler returns,
 * so an already-aborted call never runs the validation or handler and an abort
 * during an async handler rejects with the signal's reason instead of
 * returning stale data. The handler still receives `context.signal` as its
 * trailing argument and can call `signal.throwIfAborted()` at its own await
 * boundaries.
 *
 * @param options - Handler, method, and tool description.
 * @returns The WebMCP tool.
 * @throws When the method does not exist or a schema cannot be projected to JSON Schema.
 *
 * @example
 * ```ts
 * import { parameters, queryValue, validatedBy } from '@ndigo/dispatcher';
 * import { webMcpToolForHandler } from '@ndigo/view-webcomponent';
 * import { z } from 'zod';
 *
 * class CatalogueController {
 *     @parameters({ query: validatedBy(z.string().min(2), queryValue('query', { required: true })) })
 *     search(query: string, signal: AbortSignal): string[] {
 *         return signal.aborted ? [] : [query];
 *     }
 * }
 *
 * const tool = webMcpToolForHandler({
 *     handler: new CatalogueController(),
 *     method: 'search',
 *     name: 'search_catalogue',
 *     description: 'Search the catalogue.',
 *     readOnly: true,
 * });
 * console.log(tool.inputSchema.required); // ['query']
 * ```
 */
export function webMcpToolForHandler(options: WebMCPHandlerToolOptions): WebMCPTool {
    const handler = options.handler as Record<string, unknown>;
    const method = handler[options.method];
    if (typeof method !== 'function') {
        throw new TypeError(`webMcpToolForHandler: '${options.method}' is not a method on the handler.`);
    }
    const parameters = resolveParameters(options.handler, options.method, method as (...args: unknown[]) => unknown);
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const parameter of parameters) {
        const key = parameterKey(parameter);
        if (key === '') continue;
        properties[key] = parameter.schema === undefined ? fallbackSchema(parameter) : jsonSchema(parameter.schema);
        if (parameter.required || (parameter.schema !== undefined && schemaRequiresValue(parameter.schema))) {
            required.push(key);
        }
    }
    return {
        name: options.name,
        description: options.description,
        inputSchema: {
            type: 'object',
            properties,
            ...(required.length === 0 ? {} : { required: [...new Set(required)] }),
        },
        annotations: {
            ...options.annotations,
            ...(options.readOnly === undefined ? {} : { readOnlyHint: options.readOnly }),
        },
        ...(options.exposedTo === undefined ? {} : { exposedTo: options.exposedTo }),
        execute: (args, context) => {
            context.signal.throwIfAborted();
            const values = parameters.map((parameter) => {
                const key = parameterKey(parameter);
                if (key === '') return undefined;
                const value = args[key];
                const converted = parameter.convert === undefined ? value : parameter.convert(value);
                if (parameter.schema === undefined) return converted;
                const result = parameter.schema.safeParse(converted);
                if (result.success) return result.data;
                const issues = result.error.issues
                    .map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}`)
                    .join(', ');
                throw new TypeError(`WebMCP argument '${key}' does not match its schema: ${issues}`);
            });
            const result = (method as (...args: unknown[]) => unknown).apply(options.handler, [
                ...values,
                context.signal,
            ]);
            if (likePromise(result)) {
                return Promise.resolve(result).then((value) => {
                    context.signal.throwIfAborted();
                    return value;
                });
            }
            context.signal.throwIfAborted();
            return result;
        },
    };
}

/**
 * Lifecycle state of an {@link AsWebMCPElement}'s WebMCP registration.
 *
 * - `disconnected`: not connected (initial state or disconnected).
 * - `registering`: connected and the async registration is pending.
 * - `registered`: a supported host accepted the tools.
 * - `unsupported`: the browser host has no `document.modelContext`.
 * - `failed`: the last registration rejected (reported via `webMcpRegistrationFailed`).
 *
 * @example
 * ```ts
 * const state: WebMCPRegistrationState = 'registered';
 * ```
 */
export type WebMCPRegistrationState = 'disconnected' | 'registering' | 'registered' | 'unsupported' | 'failed';

/**
 * The element base contract the WebMCP mixin requires: a host element with the
 * optional custom-element lifecycle callbacks the mixin chains into.
 *
 * @example
 * ```ts
 * const value = {} as WebMCPElementBase;
 * ```
 */
export interface WebMCPElementBase extends HTMLElement {
    /** Custom-element connect hook, when the base class defines one. */
    connectedCallback?(): void;
    /** Custom-element disconnect hook, when the base class defines one. */
    disconnectedCallback?(): void;
}

/**
 * Mixin that registers an element's WebMCP tools on connect and aborts them on
 * disconnect. Subclasses implement {@link WebMCPElement.webMcpTools}. The
 * base may be a plain `HTMLElement`; `this.applicationContext` exists only on
 * `AbstractWebComponent` mounted through a view target that sets it.
 *
 * Registration is asynchronous: `connectedCallback` starts it and does not
 * await it, and `disconnectedCallback` disposes the installed handle (or the
 * resolved registration is disposed immediately if the element disconnected
 * first). Observe it with {@link WebMCPElement.webMcpRegistrationState} and
 * await {@link WebMCPElement.webMcpRegistrationReady} instead of sleeping on
 * macrotasks. Registration follows DOM connectivity, not CSS/route visibility:
 * a hidden element stays registered, and removing it unregisters. Failures are
 * routed to {@link WebMCPElement.webMcpRegistrationFailed} instead of becoming
 * unhandled rejections; the default hook logs a warning.
 *
 * @param superclass - The element base class.
 * @returns A subclass with the WebMCP lifecycle.
 *
 * @example
 * ```ts
 * import { AsWebMCPElement, type WebMCPTool } from '@ndigo/view-webcomponent';
 *
 * class EchoElement extends AsWebMCPElement(HTMLElement) {
 *     override webMcpTools(): readonly WebMCPTool[] {
 *         return [
 *             {
 *                 name: 'echo',
 *                 description: 'Echo a value.',
 *                 inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
 *                 execute: (args) => args['value'],
 *             },
 *         ];
 *     }
 * }
 * customElements.define('echo-element', EchoElement);
 * ```
 */

export function AsWebMCPElement<T extends Constructable<WebMCPElementBase>>(
    superclass: T
): T & Constructable<WebMCPElementBase & WebMCPElement> {
    return class extends superclass implements WebMCPElement {
        #registration: WebMCPRegistration | undefined;
        #state: WebMCPRegistrationState = 'disconnected';
        #attempt = 0;
        #ready: Promise<WebMCPRegistration | undefined> = Promise.resolve(undefined);

        /** The tools this element exposes while connected. */
        webMcpTools(): readonly WebMCPTool[] {
            return [];
        }

        /**
         * Reports an asynchronous registration failure. Override to surface
         * the failure differently; the default logs a warning.
         *
         * @param error - The registration error.
         */
        webMcpRegistrationFailed(error: unknown): void {
            logger.warn(`WebMCP registration failed: ${String(error)}`);
        }

        /** Current registration lifecycle state. */
        get webMcpRegistrationState(): WebMCPRegistrationState {
            return this.#state;
        }

        /**
         * Resolves when the current connected registration attempt settles:
         * with the registration handle (including `supported: false` when the
         * host is missing), or `undefined` when disconnected before settling
         * or when the registration failed. Calling it while disconnected
         * resolves `undefined` immediately.
         *
         * @returns The settled registration handle, or `undefined`.
         */
        webMcpRegistrationReady(): Promise<WebMCPRegistration | undefined> {
            return this.#state === 'disconnected' ? Promise.resolve(undefined) : this.#ready;
        }

        override connectedCallback(): void {
            super.connectedCallback?.();
            const attempt = ++this.#attempt;
            this.#state = 'registering';
            this.#ready = this.#register(attempt).catch((error: unknown) => {
                if (attempt !== this.#attempt) return undefined;
                this.#state = 'failed';
                try {
                    this.webMcpRegistrationFailed(error);
                } catch (reportError) {
                    logger.warn(`WebMCP registration failure hook threw: ${String(reportError)}`);
                }
                return undefined;
            });
        }

        override disconnectedCallback(): void {
            this.#attempt += 1;
            this.#registration?.dispose();
            this.#registration = undefined;
            this.#state = 'disconnected';
            super.disconnectedCallback?.();
        }

        async #register(attempt: number): Promise<WebMCPRegistration | undefined> {
            const registration = await provideWebMcpTools(this.webMcpTools());
            if (attempt !== this.#attempt || !this.isConnected) {
                registration.dispose();
                if (attempt === this.#attempt) this.#state = 'disconnected';
                return undefined;
            }
            this.#registration?.dispose();
            this.#registration = registration;
            this.#state = registration.supported ? 'registered' : 'unsupported';
            return registration;
        }
    };
}

/** The element contract added by {@link AsWebMCPElement}. */
export interface WebMCPElement {
    /** The tools this element exposes while connected. */
    webMcpTools(): readonly WebMCPTool[];
    /**
     * Handles a rejected {@link webMcpTools} registration. Override to report
     * the failure; the default implementation logs a warning.
     *
     * @param error - The registration error.
     */
    webMcpRegistrationFailed(error: unknown): void;
    /** Current registration lifecycle state (`disconnected` when removed). */
    readonly webMcpRegistrationState: WebMCPRegistrationState;
    /**
     * Resolves when the current connected registration attempt settles.
     *
     * @returns The registration handle, or `undefined` when disconnected or failed.
     */
    webMcpRegistrationReady(): Promise<WebMCPRegistration | undefined>;
}

function likePromise(value: unknown): value is PromiseLike<unknown> {
    return (
        (typeof value === 'object' || typeof value === 'function') &&
        value !== null &&
        typeof (value as { then?: unknown }).then === 'function'
    );
}

function parameterKey(parameter: MethodParameter): string {
    return parameter.parameterName.length > 0 ? parameter.parameterName : parameter.name;
}

function jsonSchema(schema: z.ZodType<unknown>): Record<string, unknown> {
    const converted = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
    const { $schema: _schema, ...embedded } = converted;
    return embedded;
}

function schemaRequiresValue(schema: z.ZodType<unknown>): boolean {
    const holder = z.toJSONSchema(z.object({ value: schema }), { target: 'draft-2020-12', io: 'input' }) as {
        readonly required?: readonly string[];
    };
    return holder.required?.includes('value') === true;
}

function fallbackSchema(parameter: MethodParameter): Record<string, unknown> {
    const target = parameter.convertType?.target;
    if (target === Number) return { type: 'number' };
    if (target === Boolean) return { type: 'boolean' };
    if (target === Date) return { type: 'string', format: 'date-time' };
    if (target === Array) return { type: 'array', items: { type: 'string' } };
    return { type: 'string' };
}
