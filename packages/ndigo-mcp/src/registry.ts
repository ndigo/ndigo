/**
 * The MCP tool registry: visibility policy (read-only + feature gates),
 * per-call policy (`authorize`/`confirm`), result redaction, and invocation
 * through the same binding pipeline the HTTP route uses.
 */
import { REDACTED_VALUE } from '@ndigo/context';
import { authenticatedSpec, authorizedRoles, authorizedScopesSpec } from '@ndigo/auth-core';
import { toError } from '@ndigo/util';
import { randomUUID } from 'node:crypto';
import {
    createDefaultArgumentResolvers,
    MethodParameterType,
    ModelAndView,
    RouteHandlerMethod,
    type HandlerMethodArgumentResolver,
} from '@ndigo/dispatcher';
import { NODE_REQUEST_ATTRIBUTE, ResponseEntity, type NodeRequest } from '@ndigo/platform-node';
import { REQUEST_SIGNAL_ATTRIBUTE, type Route } from '@ndigo/router';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { MCPToolDeniedError } from './errors.js';
import {
    projectTools,
    type DispatcherLike,
    type MappingSource,
    type RegisteredTool,
    type ToolDescriptor,
} from './project.js';
import { IllegalStateError } from '@ndigo/core';

/**
 * Per-call context carried from the transport.
 *
 * @example
 * ```ts
 * const context: ToolCallContext = { callId: 'req-1', source: 'http' };
 * ```
 */
export interface ToolCallContext {
    /** The MCP request id, recorded as `gen_ai.tool.call.id`. */
    readonly callId?: string;
    /** The invoking transport, recorded as `gen_ai.tool.call.source`. */
    readonly source?: string;
    /**
     * Cancellation signal for the call. Forwarded to the handler route's
     * request signal (`requestSignalValue()`) so in-flight tool work can stop.
     */
    readonly signal?: AbortSignal;
}

/**
 * One tool call under registry policy evaluation.
 *
 * @example
 * ```ts
 * const call: MCPToolCall = { tool: descriptor, args: {} };
 * ```
 */
export interface MCPToolCall {
    /** The tool's descriptor as reported by `tools/list`. */
    readonly tool: ToolDescriptor;
    /** The call arguments. */
    readonly args: Record<string, unknown>;
    /** The MCP request id, when the transport supplied one. */
    readonly callId?: string;
    /**
     * The person-facing confirmation sentence, present when a `confirm`
     * policy returned one. `authorize` decides whether it is satisfied;
     * without an `authorize`, a confirmed call is refused.
     */
    readonly confirm?: string;
}

/**
 * Policy options for a registry.
 *
 * @example
 * ```ts
 * const options: MCPToolRegistryInit = { readOnly: true };
 * ```
 */
export interface MCPToolRegistryInit {
    /** Omit mutating tools from `tools/list` and reject them on call. */
    readonly readOnly?: boolean;
    /**
     * Feature-flag evaluator. A `@whenFeature` tool is omitted unless this
     * returns true; without an evaluator, gated tools stay hidden (fail closed).
     */
    readonly isFeatureEnabled?: (flag: string) => boolean | Promise<boolean>;
    /**
     * Per-call authorization. Return `false` to refuse the call — the refusal
     * is an `isError` tool result, never a protocol failure. Evaluated after
     * the visibility policy and before argument binding; read `call.confirm`
     * when the call requires a person's confirmation.
     */
    readonly authorize?: (call: MCPToolCall) => boolean | Promise<boolean>;
    /**
     * Per-call confirmation. Return a sentence describing what a person must
     * confirm; MCP has no confirmation round-trip, so the call is refused
     * with `Needs a person: <sentence>` unless an `authorize` policy accepts
     * it.
     */
    readonly confirm?: (call: MCPToolCall) => string | undefined | Promise<string | undefined>;
    /**
     * The dispatcher's argument-resolver chain (the `ARGUMENT_RESOLVERS`
     * context entry). Tool calls bind path/query/header/body arguments through
     * the same resolvers as HTTP; without them, tools that declare parameters
     * fail with a clear error. The registry appends the dispatcher's built-in
     * context resolvers (path, matrix, query, request attributes, route meta)
     * after the supplied chain when present, so request-context bindings such
     * as `routeValue()` and `requestSignalValue()` also resolve on tool calls.
     */
    readonly argumentResolvers?: readonly HandlerMethodArgumentResolver[];
}

/**
 * Whether a mapping source is a dispatcher (rather than a single table or a
 * table array).
 *
 * @param source - The mapping source.
 * @returns `true` for dispatcher-shaped sources.
 */
function isDispatcherSource(source: MappingSource): source is DispatcherLike {
    return !Array.isArray(source) && 'handlerMappings' in source;
}

/**
 * A registry of tools projected from dispatch metadata.
 *
 * @example
 * ```ts
 * import { MCPToolRegistry } from '@ndigo/mcp';
 *
 * // A mapping table with no @toolMapping handlers projects no tools.
 * const registry = MCPToolRegistry.from({ getMappingEntries: () => [] });
 *
 * console.log(await registry.listTools()); // []
 *
 * try {
 *     await registry.call('send_email');
 * } catch (error) {
 *     console.log((error as Error).message); // "unknown or unavailable MCP tool 'send_email'"
 * }
 * ```
 */
export class MCPToolRegistry {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MCPToolRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MCPToolRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'MCPToolRegistry';
    }

    readonly #tools: readonly RegisteredTool[];
    readonly #readOnly: boolean;
    readonly #isFeatureEnabled: ((flag: string) => boolean | Promise<boolean>) | undefined;
    readonly #authorize: ((call: MCPToolCall) => boolean | Promise<boolean>) | undefined;
    readonly #confirm: ((call: MCPToolCall) => string | undefined | Promise<string | undefined>) | undefined;

    private constructor(tools: readonly RegisteredTool[], init: MCPToolRegistryInit) {
        this.#tools = tools;
        this.#readOnly = init.readOnly === true;
        this.#isFeatureEnabled = init.isFeatureEnabled;
        this.#authorize = init.authorize;
        this.#confirm = init.confirm;
    }

    /**
     * Projects tools from a dispatcher or mapping table.
     *
     * @param source - The mapping source.
     * @param options - Read-only and feature policy.
     * @returns The registry.
     */
    static from(source: MappingSource, options: MCPToolRegistryInit = {}): MCPToolRegistry {
        const projected = projectTools(source);
        const providedResolvers =
            options.argumentResolvers ?? (isDispatcherSource(source) ? source.argumentResolvers : undefined);
        const resolvers = providedResolvers === undefined ? undefined : withDefaultArgumentResolvers(providedResolvers);
        // Rebind onto a per-registry copy instead of assigning onto the
        // dispatcher's shared handler methods: the same handler serves HTTP,
        // and a registry-specific resolver chain must not leak into it.
        const tools =
            resolvers === undefined
                ? projected
                : projected.map((tool) => ({
                      ...tool,
                      handlerMethod: withArgumentResolvers(tool.handlerMethod, resolvers),
                  }));
        if (options.authorize === undefined) {
            for (const tool of tools) {
                // Only tools this registry can actually expose are policy
                // relevant: a read-only registry never admits a mutating tool.
                if (options.readOnly === true && !tool.readOnly) continue;
                assertPolicyGated(tool);
            }
        }
        return new MCPToolRegistry(tools, options);
    }

    /**
     * Lists the tools visible under the current policy.
     *
     * @returns The descriptors reported by `tools/list`.
     */
    async listTools(): Promise<ToolDescriptor[]> {
        return (await this.#visibleTools()).map((tool) => tool.descriptor);
    }

    /**
     * Asserts every projected tool's `_meta.ui.resourceUri` names a declared
     * UI resource, so a typo cannot advertise a missing `ui://` document.
     *
     * @param resourceUris - The URIs served by the transport's `uiResources`.
     * @throws `IllegalStateError` naming the tool and missing resource URI.
     */
    validateUiResources(resourceUris: readonly string[]): void {
        const declared = new Set(resourceUris);
        for (const tool of this.#tools) {
            const resourceUri = tool.descriptor._meta?.ui?.resourceUri;
            if (resourceUri === undefined || declared.has(resourceUri)) continue;
            throw new IllegalStateError(
                `MCP tool '${tool.descriptor.name}' links UI resource '${resourceUri}', which is not among uiResources — ` +
                    'add the resource to createMcpServer/startStdioServer/MCPHTTPEndpoint or fix the @toolMapping ui URI.'
            );
        }
    }

    /**
     * Invokes one tool through the handler's normal binding pipeline.
     *
     * @param name - The tool name.
     * @param args - The tool arguments.
     * @param context - Transport context (request id and source).
     * @returns The normalized handler result, with declared secret fields redacted.
     * @throws When the tool is unknown, hidden by policy, refused by
     *   `authorize`/`confirm`, or the handler fails.
     */
    async call(name: string, args: Record<string, unknown> = {}, context: ToolCallContext = {}): Promise<unknown> {
        const tool = (await this.#visibleTools()).find((candidate) => candidate.descriptor.name === name);
        if (tool === undefined) {
            // A tool this registry holds but does not expose is a policy
            // outcome, not a typo: report it distinctly from an unknown name.
            const known = this.#tools.find((candidate) => candidate.descriptor.name === name);
            if (known !== undefined) {
                throw new MCPToolDeniedError(name, {
                    reason:
                        this.#readOnly && !known.readOnly
                            ? 'the registry is read-only'
                            : known.feature !== undefined
                              ? `feature '${known.feature}' is disabled`
                              : 'hidden by policy',
                });
            }
            throw new IllegalStateError(`unknown or unavailable MCP tool '${name}'`);
        }
        if (
            tool.handlerMethod instanceof RouteHandlerMethod &&
            (tool.handlerMethod.parameters?.length ?? 0) > 0 &&
            tool.handlerMethod.argumentResolvers === undefined
        ) {
            throw new IllegalStateError(
                `MCP tool '${name}' declares parameters but the registry has no argument resolvers — ` +
                    'pass `argumentResolvers` to MCPToolRegistry.from()'
            );
        }
        const tracer = trace.getTracer('@ndigo/mcp');
        return tracer.startActiveSpan(
            `execute_tool ${name}`,
            {
                attributes: {
                    'gen_ai.tool.name': name,
                    ...(context.callId === undefined ? {} : { 'gen_ai.tool.call.id': context.callId }),
                    ...(context.source === undefined ? {} : { 'gen_ai.tool.call.source': context.source }),
                },
            },
            async (span) => {
                try {
                    if (context.signal?.aborted) throw abortReasonOf(context.signal);
                    await this.#enforceCallPolicy(tool, args, context);
                    if (context.signal?.aborted) throw abortReasonOf(context.signal);
                    const route = toolRoute(tool, args, context.signal);
                    return redactSecrets(normalizeResult(await tool.handlerMethod.invoke(route)), tool);
                } catch (error) {
                    if (error instanceof MCPToolDeniedError) {
                        // A policy refusal is an expected outcome, not a fault:
                        // the attribute is the trace signal.
                        span.setAttribute('gen_ai.tool.call.denied', true);
                    } else {
                        span.recordException(toError(error));
                        span.setStatus({ code: SpanStatusCode.ERROR });
                    }
                    throw error;
                } finally {
                    span.end();
                }
            }
        );
    }

    async #enforceCallPolicy(
        tool: RegisteredTool,
        args: Record<string, unknown>,
        context: ToolCallContext
    ): Promise<void> {
        const base: MCPToolCall = {
            tool: tool.descriptor,
            args,
            ...(context.callId === undefined ? {} : { callId: context.callId }),
        };
        let confirm: string | undefined;
        if (this.#confirm !== undefined) {
            const sentence = await this.#confirm(base);
            if (typeof sentence === 'string' && sentence.length > 0) confirm = sentence;
        }
        const evaluated: MCPToolCall = confirm === undefined ? base : { ...base, confirm };
        if (this.#authorize !== undefined) {
            if (!(await this.#authorize(evaluated))) {
                throw new MCPToolDeniedError(tool.descriptor.name);
            }
            return;
        }
        if (confirm !== undefined) {
            throw new MCPToolDeniedError(tool.descriptor.name, { confirm });
        }
    }

    async #visibleTools(): Promise<RegisteredTool[]> {
        const evaluated = await Promise.all(
            this.#tools.map(async (tool) => {
                if (this.#readOnly && !tool.readOnly) return null;
                if (tool.feature !== undefined) {
                    const enabled =
                        this.#isFeatureEnabled === undefined ? false : await this.#isFeatureEnabled(tool.feature);
                    if (!enabled) return null;
                }
                return tool;
            })
        );
        return evaluated.filter((tool): tool is RegisteredTool => tool !== null);
    }
}

/**
 * Refuses to project a tool whose handler carries auth metadata unless an
 * `authorize` policy owns the call.
 *
 * MCP tool invocation runs the handler method directly: the dispatcher's
 * route interceptor chain — `AuthRouteGuard`, route rate limiting — never
 * runs for a tool call, so `@authenticated`/`@authorized`/`@authorizedScopes`
 * on a tool handler would silently not apply. Building a registry with no
 * `authorize` policy while such a handler is projected is therefore refused
 * at construction, where the misconfiguration surfaces; with an `authorize`
 * policy the application has explicitly taken responsibility for the call.
 *
 * @param tool - The projected tool to inspect.
 * @throws `IllegalStateError` naming the tool and the options that fix it.
 */
function assertPolicyGated(tool: RegisteredTool): void {
    const shaped = likeHandlerMethod(tool.handlerMethod);
    if (shaped === null) return;
    // The same instance/method reads the HTTP route guard uses, so class- and
    // method-level decorators are both observed.
    const target = shaped.handler;
    const methodName = shaped.method;
    const requiresAuth =
        authenticatedSpec.has(target) || (methodName !== null && authenticatedSpec.has(target, methodName));
    const roles = [
        ...(authorizedRoles.of(target) ?? []),
        ...(methodName === null ? [] : (authorizedRoles.of(target, methodName) ?? [])),
    ];
    const scopes = [
        ...(authorizedScopesSpec.of(target) ?? []),
        ...(methodName === null ? [] : (authorizedScopesSpec.of(target, methodName) ?? [])),
    ];
    if (!requiresAuth && roles.length === 0 && scopes.length === 0) return;
    throw new IllegalStateError(
        `MCP tool '${tool.descriptor.name}' is declared on an @authenticated/@authorized/@authorizedScopes handler, ` +
            'but tool calls run the handler directly and never execute the dispatcher route guards. ' +
            'Pass an `authorize` policy to MCPToolRegistry.from() (the application then owns each call), ' +
            'or stop projecting the guarded handler as a tool.'
    );
}

/**
 * The structural handler read the projection guard uses: the registry's own
 * fixture stubs are not `instanceof RouteHandlerMethod`, and real handlers
 * and stubs alike carry `handler`/`method`.
 *
 * @param method - The projected handler method.
 * @returns The handler instance and method name, or null when the shape is
 *   not a bound handler.
 */
function likeHandlerMethod(method: object): { handler: object; method: string | null } | null {
    const candidate = method as { handler?: unknown; method?: unknown };
    if (typeof candidate.handler !== 'object' || candidate.handler === null) return null;
    return {
        handler: candidate.handler,
        method: typeof candidate.method === 'string' ? candidate.method : null,
    };
}

/**
 * Completes a supplied resolver chain with the dispatcher's built-in context
 * resolvers. Tool handlers may bind server-owned context (`routeValue()`,
 * `requestSignalValue()`, attributes, route meta) that the caller's platform
 * chain does not itself provide; appending the defaults lets those bind while
 * a custom resolver earlier in the chain still wins for its parameter.
 *
 * @param resolvers - The caller-supplied resolver chain.
 * @returns A new chain with missing default resolvers appended.
 */
function withDefaultArgumentResolvers(
    resolvers: readonly HandlerMethodArgumentResolver[]
): HandlerMethodArgumentResolver[] {
    const chain = [...resolvers];
    for (const fallback of createDefaultArgumentResolvers()) {
        if (!chain.some((resolver) => resolver.constructor === fallback.constructor)) {
            chain.push(fallback);
        }
    }
    return chain;
}

/**
 * Returns a handler method bound to `resolvers` without mutating the
 * dispatcher's shared instance.
 *
 * The dispatcher hands every consumer the same `RouteHandlerMethod`, so
 * assigning `argumentResolvers` on it changes HTTP binding too (and
 * invalidates its resolver-selection cache). Only the plain class is rebuilt:
 * a subclass may override `invoke`, and a duck-typed stub owns its own
 * invocation, so both are returned unchanged.
 *
 * @param handlerMethod - The projected handler method.
 * @param resolvers - The resolver chain the registry should bind with.
 * @returns A handler method carrying `resolvers`.
 */
function withArgumentResolvers(
    handlerMethod: RouteHandlerMethod,
    resolvers: readonly HandlerMethodArgumentResolver[]
): RouteHandlerMethod {
    if (!(handlerMethod instanceof RouteHandlerMethod) || handlerMethod.constructor !== RouteHandlerMethod) {
        return handlerMethod;
    }
    const rebound = new RouteHandlerMethod(
        handlerMethod.handler,
        handlerMethod.method,
        ...(handlerMethod.parameters ?? [])
    );
    rebound.argumentResolvers = [...resolvers];
    return rebound;
}

/**
 * Writes `value` at a dotted keypath, creating intermediate objects.
 *
 * Mirrors `readDottedValue` in `@ndigo/dispatcher` so each MCP body parameter
 * contributes to the body object the Node resolver walks.
 *
 * @param target - The body object to write into.
 * @param key - The dotted keypath (`address.city`).
 * @param value - The value to store.
 */
function assignDotted(target: Record<string, unknown>, key: string, value: unknown): void {
    const segments = key.split('.');
    let node = target;
    for (let index = 0; index < segments.length - 1; index++) {
        const segment = segments[index];
        const next = node[segment];
        if (typeof next !== 'object' || next === null || Array.isArray(next)) {
            node[segment] = {};
        }
        node = node[segment] as Record<string, unknown>;
    }
    node[segments[segments.length - 1]] = value;
}

function toolRoute(tool: RegisteredTool, args: Record<string, unknown>, signal?: AbortSignal): Route {
    const pattern = [...(tool.info.patternsCondition?.patterns ?? [])][0];
    if (pattern === undefined) {
        throw new IllegalStateError(`tool '${tool.descriptor.name}' has no route pattern`);
    }
    const params: Record<string, string> = {};
    const path = fillPath(pattern, args, params);
    const headers: Record<string, string | string[]> = {};
    const cookies: Record<string, string> = {};
    const body: Record<string, unknown> = {};

    for (const parameter of tool.handlerMethod.parameters ?? []) {
        const key = parameter.parameterName.length > 0 ? parameter.parameterName : parameter.name;
        const value = args[key];
        if (MethodParameterType.HEADER.equals(parameter.type) && value !== undefined) {
            headers[parameter.name] = String(value);
        } else if (MethodParameterType.COOKIE.equals(parameter.type) && value !== undefined) {
            cookies[parameter.name] = String(value);
        } else if (MethodParameterType.BODY.equals(parameter.type) && value !== undefined) {
            if (parameter.name === '') {
                // Whole-body parameter: the resolver hands the body object
                // itself to the handler, so a primitive cannot be represented.
                if (typeof value !== 'object' || value === null || Array.isArray(value)) {
                    throw new IllegalStateError(
                        `tool '${tool.descriptor.name}' declares a non-object whole-body argument; ` +
                            'declare a named body field or pass an object'
                    );
                }
                Object.assign(body, value);
            } else {
                // Named body field: rebuild the nested body the resolver walks,
                // so every body parameter contributes instead of the last one
                // overwriting the rest.
                assignDotted(body, parameter.name, value);
            }
        }
    }

    const nodeRequest: NodeRequest = {
        headers,
        body,
        cookies,
        session: {},
        remoteAddress: 'mcp',
        ...(signal === undefined ? {} : { signal }),
    };
    // `Route` is ArrayLike<RouteSegment>; argument resolvers read only
    // `data`, `params`, and `attributes`, so a zero-length route is enough.
    return {
        length: 0,
        id: randomUUID(),
        path,
        raw: path,
        data: args as Record<string, unknown>,
        params,
        method: tool.info.methodCondition?.method,
        attributes: {
            [NODE_REQUEST_ATTRIBUTE]: nodeRequest,
            ...(signal === undefined ? {} : { [REQUEST_SIGNAL_ATTRIBUTE]: signal }),
        },
        // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
    } as unknown as Route;
}

/** Normalizes an aborted signal's reason into an Error. */
function abortReasonOf(signal: AbortSignal): Error {
    const reason: unknown = signal.reason;
    if (reason instanceof Error) return reason;
    const error = new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'The operation was aborted.');
    error.name = 'AbortError';
    return error;
}

function fillPath(pattern: string, args: Record<string, unknown>, params: Record<string, string>): string {
    const substitute = (_match: string, name: string): string => {
        const value = args[name];
        if (value === undefined || value === null) {
            throw new IllegalStateError(`missing path argument '${name}'`);
        }
        const text = String(value);
        params[name] = text;
        return encodeURIComponent(text);
    };
    const path = pattern.replace(/:([A-Za-z0-9_]+)/gu, substitute).replace(/\{\*([A-Za-z0-9_]+)\}/gu, substitute);
    return path.startsWith('/') ? path : `/${path}`;
}

function normalizeResult(result: unknown): unknown {
    if (result instanceof ModelAndView) return result.model ?? null;
    // Brand check, not key sniffing: a tool result that happens to carry
    // `status` and `body` is a legitimate payload and must not be unwrapped.
    if (result instanceof ResponseEntity) return result.body;
    return result ?? null;
}

/**
 * Replaces the tool's declared secret result paths with the shared
 * `<redacted>` sentinel — the same value `@ndigo/context` substitutes for a
 * resolved secret in diagnostics.
 *
 * @param result - The normalized tool result.
 * @param tool - The registered tool carrying `secretFields`.
 * @returns The result with secret fields redacted.
 */
function redactSecrets(result: unknown, tool: RegisteredTool): unknown {
    const paths = tool.secretFields;
    if (paths === undefined || paths.length === 0) return result;
    return redactAt(result, paths, '');
}

function redactAt(value: unknown, paths: readonly string[], path: string): unknown {
    if (path !== '' && paths.includes(path)) return REDACTED_VALUE;
    if (Array.isArray(value)) return value.map((item) => redactAt(item, paths, path));
    if (typeof value === 'object' && value !== null) {
        const clone: Record<string, unknown> = {};
        for (const [key, child] of Object.entries(value)) {
            clone[key] = redactAt(child, paths, path === '' ? key : `${path}.${key}`);
        }
        return clone;
    }
    return value;
}
