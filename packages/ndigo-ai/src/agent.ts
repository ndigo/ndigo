/**
 * The agent loop: drives a provider-neutral model, executes the tools the
 * model requests through an {@link AIToolSource}, and records one GenAI span
 * per run. Tool execution is deliberately outside the adapter so every
 * provider gets the same loop, telemetry, limits, and error handling.
 */
import { getErrorMessage, toError } from '@ndigo/util';
import { context, SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api';
import type { FlagEvaluator } from '@ndigo/flags';
import type { RateLimitPolicy, RateLimiter } from '@ndigo/rate-limit';
import { AIModelDisabledError, AIRateLimitError } from './errors';
import type { AIFinishReason, AIMessage, AITokenUsage, AIToolCall, AIToolResult } from './messages';
import type { AIModel, AIObjectRequest, AIObjectResult, AIStepRequest, AIStepResult, AIStepStream } from './model';
import type { AIToolDescriptor, AIToolSource } from './tools';
import { IllegalStateError, likeClientProblem } from '@ndigo/core';

/**
 * Per-run rate-limit policy. The limiter is the shared `@ndigo/rate-limit`
 * backend; the key defaults to `provider:model`.
 *
 * @example
 * ```ts
 * const value = {} as AIRateLimitOptions;
 * ```
 */
export interface AIRateLimitOptions {
    /** The shared rate-limiter backend. */
    readonly limiter: RateLimiter;
    /** The window and request budget. */
    readonly policy: RateLimitPolicy;
    /** Override the counter key (defaults to `provider:model`). */
    readonly key?: string;
}

/**
 * Model-rollout gate. The flag is evaluated as a boolean with a `false`
 * default, so a broken or missing flag disables the model (fail closed).
 *
 * @example
 * ```ts
 * const value = {} as AIRolloutOptions;
 * ```
 */
export interface AIRolloutOptions {
    /** The feature-flag evaluator. */
    readonly evaluator: FlagEvaluator;
    /** The flag key that must evaluate to `true`. */
    readonly key: string;
}

/**
 * Agent construction options.
 *
 * @example
 * ```ts
 * const value = {} as AIAgentInit;
 * ```
 */
export interface AIAgentInit {
    /** The provider-neutral model. */
    readonly model: AIModel;
    /** The tool source; omit for a chat-only agent. */
    readonly tools?: AIToolSource;
    /** Maximum model calls per run; defaults to `8`. */
    readonly maxSteps?: number;
    /** Optional per-model rate limit. */
    readonly rateLimit?: AIRateLimitOptions;
    /** Optional model-rollout flag. */
    readonly rollout?: AIRolloutOptions;
}

/**
 * One agent run request.
 *
 * @example
 * ```ts
 * const value = {} as AIRunRequest;
 * ```
 */
export interface AIRunRequest {
    /** The conversation, typically system + user messages. */
    readonly messages: readonly AIMessage[];
    /** Sampling temperature, when the provider supports it. */
    readonly temperature?: number;
    /** Output-token cap, when the provider supports it. */
    readonly maxOutputTokens?: number;
    /** Cancels the run and the in-flight provider call. */
    readonly signal?: AbortSignal;
}

/**
 * The settled result of a run.
 *
 * @example
 * ```ts
 * const value = {} as AIRunResult;
 * ```
 */
export interface AIRunResult {
    /** Assistant text from the final step. */
    readonly text: string;
    /** The full conversation, including assistant tool calls and results. */
    readonly messages: readonly AIMessage[];
    /** Every tool call the model requested, in order. */
    readonly toolCalls: readonly AIToolCall[];
    /** Every tool execution, in call order. */
    readonly toolResults: readonly AIToolResult[];
    /** Why the run ended. `max-steps` means the loop hit its bound. */
    readonly finishReason: AIFinishReason;
    /** Summed token usage across all steps. */
    readonly usage: AITokenUsage;
    /** Number of model calls made. */
    readonly steps: number;
}

/**
 * Terminal event emitted when a streamed run fails after streaming started.
 * `problemType`/`status` follow the framework's error classification (a
 * client-classified error keeps its own values; unclassified failures map to
 * `urn:ndigo:internal-error` / `500`). `detail` is a safe message, never a
 * stack trace.
 *
 * @example
 * ```ts
 * const event: AIStreamErrorEvent = {
 *     type: 'error',
 *     problemType: 'urn:ndigo:internal-error',
 *     status: 500,
 *     detail: 'provider unavailable',
 * };
 * ```
 */
export interface AIStreamErrorEvent {
    /** Discriminant. */
    readonly type: 'error';
    /** The framework problem type URI (client classification or `urn:ndigo:internal-error`). */
    readonly problemType: string;
    /** HTTP-style status code associated with the failure. */
    readonly status: number;
    /** Human-readable failure detail (never a stack trace). */
    readonly detail: string;
}

/**
 * Maps an error to the shipped {@link AIStreamErrorEvent} payload.
 *
 * @param error - The failure raised during streaming.
 * @returns The safe error event.
 *
 * @example
 * ```ts
 * toAIStreamErrorEvent(new Error('provider unavailable'));
 * // { type: 'error', problemType: 'urn:ndigo:internal-error', status: 500, detail: 'provider unavailable' }
 * ```
 */
export function toAIStreamErrorEvent(error: unknown): AIStreamErrorEvent {
    if (likeClientProblem(error)) {
        return {
            type: 'error',
            problemType: error.problemType,
            status: error.problemStatus.code,
            detail: error.message,
        };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
        type: 'error',
        problemType: 'urn:ndigo:internal-error',
        status: 500,
        detail: detail.length > 0 ? detail : 'AI stream failed',
    };
}

/**
 * Incremental events from {@link AIAgent.stream}.
 *
 * @example
 * ```ts
 * type _Alias = AIStreamEvent;
 * ```
 */
export type AIStreamEvent =
    | { readonly type: 'text-delta'; readonly text: string }
    | { readonly type: 'tool-call'; readonly call: AIToolCall }
    | { readonly type: 'tool-result'; readonly result: AIToolResult }
    | AIStreamErrorEvent
    | { readonly type: 'finish'; readonly result: AIRunResult };

/**
 * The streaming run handle: an async generator of events whose return value
 * is the settled {@link AIRunResult}.
 *
 * @example
 * ```ts
 * type _Alias = AIAgentStream;
 * ```
 */
export type AIAgentStream = AsyncGenerator<AIStreamEvent, AIRunResult, void>;

const DEFAULT_MAX_STEPS = 8;

/**
 * Drives one model through a bounded tool-calling loop.
 *
 * @example
 * ```ts
 * import { AIAgent, type AIModel } from '@ndigo/ai';
 *
 * const model: AIModel = {
 *     info: { provider: 'stub', model: 'echo' },
 *     generateStep: async () => ({ text: 'hello', toolCalls: [], finishReason: 'stop', usage: {} }),
 *     streamStep: async function* () {
 *         return { text: 'hello', toolCalls: [], finishReason: 'stop', usage: {} };
 *     },
 *     generateObject: async <T>() => ({ object: {} as T, finishReason: 'stop', usage: {} }),
 * };
 *
 * const agent = new AIAgent({ model });
 * const result = await agent.run({ messages: [{ role: 'user', content: 'hi' }] });
 * console.log(result.text); // 'hello'
 * console.log(result.steps); // 1
 * ```
 */
export class AIAgent {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AIAgent".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AIAgent]"
     */
    get [Symbol.toStringTag](): string {
        return 'AIAgent';
    }

    readonly #model: AIModel;
    readonly #tools: AIToolSource | undefined;
    readonly #maxSteps: number;
    readonly #rateLimit: AIRateLimitOptions | undefined;
    readonly #rollout: AIRolloutOptions | undefined;

    /**
     * @param init - The model, optional tool source, and policy.
     * @throws When `maxSteps` is not a positive integer.
     */
    constructor(init: AIAgentInit) {
        const maxSteps = init.maxSteps ?? DEFAULT_MAX_STEPS;
        if (!Number.isInteger(maxSteps) || maxSteps < 1) {
            throw new TypeError(`AIAgent maxSteps must be a positive integer — got ${String(maxSteps)}`);
        }
        this.#model = init.model;
        this.#tools = init.tools;
        this.#maxSteps = maxSteps;
        this.#rateLimit = init.rateLimit;
        this.#rollout = init.rollout;
    }

    /**
     * The model identity this agent drives.
     */
    get modelInfo(): AIModel['info'] {
        return this.#model.info;
    }

    /**
     * Runs the tool loop to completion.
     *
     * @param request - The conversation and sampling options.
     * @returns The settled run result.
     */
    async run(request: AIRunRequest): Promise<AIRunResult> {
        throwIfAborted(request.signal);
        await abortable(this.#enforcePolicy(), request.signal);
        throwIfAborted(request.signal);
        const tools = await abortable(this.#toolDefinitions(), request.signal);
        return this.#withSpan('chat', request, async (span) => {
            const messages: AIMessage[] = [...request.messages];
            const toolCalls: AIToolCall[] = [];
            const toolResults: AIToolResult[] = [];
            let text = '';
            let finishReason: AIFinishReason = 'other';
            let usage: AITokenUsage = {};
            let steps = 0;

            while (steps < this.#maxSteps) {
                throwIfAborted(request.signal);
                steps += 1;
                // eslint-disable-next-line no-await-in-loop -- each step depends on the previous tool results
                const step = await abortable(
                    this.#model.generateStep(this.#stepRequest(messages, tools, request)),
                    request.signal
                );
                throwIfAborted(request.signal);
                text = text.length === 0 ? step.text : `${text}\n${step.text}`;
                finishReason = step.finishReason;
                usage = addUsage(usage, step.usage);
                appendAssistant(messages, step);
                toolCalls.push(...step.toolCalls);

                if (step.toolCalls.length === 0) {
                    break;
                }

                for (const call of step.toolCalls) {
                    throwIfAborted(request.signal);
                    // eslint-disable-next-line no-await-in-loop -- tool results must be appended in call order
                    const result = await this.#execute(call, request.signal);
                    throwIfAborted(request.signal);
                    toolResults.push(result);
                    messages.push({ role: 'tool', toolCallId: call.id, name: call.name, output: result.output });
                }

                if (steps === this.#maxSteps) {
                    finishReason = 'max-steps';
                    break;
                }
            }

            throwIfAborted(request.signal);
            setUsageAttributes(span, usage);
            span.setAttribute('gen_ai.response.finish_reasons', [finishReason]);
            return {
                text,
                messages,
                toolCalls,
                toolResults,
                finishReason,
                usage,
                steps,
            };
        });
    }

    /**
     * Streams a run. Text deltas and tool calls arrive as they happen; the
     * generator returns the settled result after the loop.
     *
     * @param request - The conversation and sampling options.
     * @returns The event generator; consume it to completion.
     */
    async *stream(request: AIRunRequest): AIAgentStream {
        throwIfAborted(request.signal);
        await abortable(this.#enforcePolicy(), request.signal);
        throwIfAborted(request.signal);
        const tools = await abortable(this.#toolDefinitions(), request.signal);
        const span = this.#startSpan('chat', request);
        const spanContext = trace.setSpan(context.active(), span);
        const messages: AIMessage[] = [...request.messages];
        const toolCalls: AIToolCall[] = [];
        const toolResults: AIToolResult[] = [];
        let text = '';
        let finishReason: AIFinishReason = 'other';
        let usage: AITokenUsage = {};
        let steps = 0;
        let emitted = false;
        let partialText = '';
        let activeStepStream: AIStepStream | undefined;

        try {
            while (steps < this.#maxSteps) {
                throwIfAborted(request.signal);
                steps += 1;
                partialText = '';
                const stepStream = this.#model.streamStep(this.#stepRequest(messages, tools, request));
                activeStepStream = stepStream;
                let step: AIStepResult | undefined;
                try {
                    while (true) {
                        // eslint-disable-next-line no-await-in-loop -- the provider stream is consumed in order
                        const next = await abortable(
                            context.with(spanContext, () => stepStream.next()),
                            request.signal
                        );
                        throwIfAborted(request.signal);
                        if (next.done) {
                            step = next.value;
                            break;
                        }
                        emitted = true;
                        if (next.value.type === 'text-delta') {
                            partialText += next.value.text;
                            yield { type: 'text-delta', text: next.value.text };
                        } else {
                            yield { type: 'tool-call', call: next.value.call };
                        }
                    }
                } catch (error) {
                    closeIterator(stepStream);
                    activeStepStream = undefined;
                    throw error;
                }
                activeStepStream = undefined;

                if (step === undefined) {
                    throw new IllegalStateError('model stream ended without a settled step');
                }

                throwIfAborted(request.signal);
                text = text.length === 0 ? step.text : `${text}\n${step.text}`;
                partialText = '';
                finishReason = step.finishReason;
                usage = addUsage(usage, step.usage);
                appendAssistant(messages, step);
                toolCalls.push(...step.toolCalls);

                if (step.toolCalls.length === 0) {
                    break;
                }

                for (const call of step.toolCalls) {
                    throwIfAborted(request.signal);
                    // eslint-disable-next-line no-await-in-loop -- tool results must be appended in call order
                    const result = await context.with(spanContext, () => this.#execute(call, request.signal));
                    throwIfAborted(request.signal);
                    toolResults.push(result);
                    messages.push({ role: 'tool', toolCallId: call.id, name: call.name, output: result.output });
                    emitted = true;
                    yield { type: 'tool-result', result };
                }

                if (steps === this.#maxSteps) {
                    finishReason = 'max-steps';
                    break;
                }
            }

            throwIfAborted(request.signal);
            setUsageAttributes(span, usage);
            span.setAttribute('gen_ai.response.finish_reasons', [finishReason]);
            const result: AIRunResult = { text, messages, toolCalls, toolResults, finishReason, usage, steps };
            yield { type: 'finish', result };
            return result;
        } catch (error) {
            span.recordException(toError(error));
            span.setStatus({ code: SpanStatusCode.ERROR });
            if (request.signal?.aborted) {
                throw abortReasonOf(request.signal);
            }
            if (emitted) {
                const errorEvent = toAIStreamErrorEvent(error);
                span.setAttribute('gen_ai.response.finish_reasons', ['error']);
                yield errorEvent;
                const resultText =
                    partialText.length === 0 ? text : text.length === 0 ? partialText : `${text}\n${partialText}`;
                return {
                    text: resultText,
                    messages,
                    toolCalls,
                    toolResults,
                    finishReason: 'error',
                    usage,
                    steps,
                };
            }
            throw error;
        } finally {
            if (activeStepStream !== undefined) closeIterator(activeStepStream);
            span.end();
        }
    }

    /**
     * Generates a schema-validated object, without tools.
     *
     * @param request - The Zod schema and conversation.
     * @returns The validated object and usage.
     */
    async object<T>(request: AIObjectRequest<T>): Promise<AIObjectResult<T>> {
        await this.#enforcePolicy();
        return this.#withSpan('chat', request, async (span) => {
            const result = await this.#model.generateObject(request);
            setUsageAttributes(span, result.usage);
            span.setAttribute('gen_ai.response.finish_reasons', [result.finishReason]);
            return result;
        });
    }

    async #enforcePolicy(): Promise<void> {
        if (this.#rollout !== undefined) {
            const evaluation = await this.#rollout.evaluator.evaluate<boolean>(this.#rollout.key, false, {
                targetingKey: this.#model.info.model,
                attributes: { provider: this.#model.info.provider },
            });
            if (!evaluation.value) {
                throw new AIModelDisabledError(this.#rollout.key);
            }
        }

        if (this.#rateLimit !== undefined) {
            const key = this.#rateLimit.key ?? `${this.#model.info.provider}:${this.#model.info.model}`;
            const result = await this.#rateLimit.limiter.consume(key, this.#rateLimit.policy);
            if (!result.allowed) {
                throw new AIRateLimitError(key, result.retryAfterMs);
            }
        }
    }

    async #toolDefinitions(): Promise<readonly AIToolDescriptor[]> {
        return this.#tools === undefined ? [] : this.#tools.listTools();
    }

    #stepRequest(
        messages: readonly AIMessage[],
        tools: readonly AIToolDescriptor[],
        request: AIRunRequest
    ): AIStepRequest {
        return {
            messages,
            tools: tools.length > 0 ? tools : undefined,
            ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
            ...(request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens }),
            ...(request.signal === undefined ? {} : { signal: request.signal }),
        };
    }

    async #execute(call: AIToolCall, signal?: AbortSignal): Promise<AIToolResult> {
        throwIfAborted(signal);
        if (this.#tools === undefined) {
            return { callId: call.id, name: call.name, output: { error: `no tool source exposes '${call.name}'` } };
        }
        try {
            const output = await abortable(
                this.#tools.call(call.name, call.input, {
                    callId: call.id,
                    source: 'agent',
                    ...(signal === undefined ? {} : { signal }),
                }),
                signal
            );
            throwIfAborted(signal);
            return { callId: call.id, name: call.name, output };
        } catch (error) {
            if (signal?.aborted) throw abortReasonOf(signal);
            return {
                callId: call.id,
                name: call.name,
                output: { error: getErrorMessage(error) },
            };
        }
    }

    #startSpan(operation: string, request: { temperature?: number; maxOutputTokens?: number }): Span {
        const attributes: Attributes = {
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': this.#model.info.provider,
            'gen_ai.request.model': this.#model.info.model,
        };
        if (request.temperature !== undefined) attributes['gen_ai.request.temperature'] = request.temperature;
        if (request.maxOutputTokens !== undefined) attributes['gen_ai.request.max_tokens'] = request.maxOutputTokens;
        return trace.getTracer('@ndigo/ai').startSpan(`${operation} ${this.#model.info.model}`, { attributes });
    }

    async #withSpan<T>(
        operation: string,
        request: { temperature?: number; maxOutputTokens?: number },
        execute: (span: Span) => Promise<T>
    ): Promise<T> {
        const span = this.#startSpan(operation, request);
        return context.with(trace.setSpan(context.active(), span), async () => {
            try {
                return await execute(span);
            } catch (error) {
                span.recordException(toError(error));
                span.setStatus({ code: SpanStatusCode.ERROR });
                throw error;
            } finally {
                span.end();
            }
        });
    }
}

/** Normalizes an aborted signal's reason into an Error. */
function abortReasonOf(signal: AbortSignal): Error {
    const reason: unknown = signal.reason;
    if (reason instanceof Error) return reason;
    const error = new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'The operation was aborted.');
    error.name = 'AbortError';
    return error;
}

/** Throws the abort reason when the signal is already aborted. */
function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw abortReasonOf(signal);
}

/** Races a promise against an abort signal without leaving unhandled rejections. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal === undefined) return promise;
    if (signal.aborted) {
        void promise.catch(() => undefined);
        return Promise.reject(abortReasonOf(signal));
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => reject(abortReasonOf(signal));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            }
        );
    });
}

/** Requests cancellation of an underlying stream without blocking on it. */
function closeIterator(iterator: AIStepStream): void {
    try {
        const result: unknown = iterator.return(undefined as never);
        if (result !== null && typeof result === 'object' && 'catch' in result) {
            void (result as Promise<unknown>).catch(() => undefined);
        }
    } catch {
        // Closing an already-failed iterator must not mask the original error.
    }
}

/**
 * Appends the assistant message for a settled step. Tool-only steps still
 * contribute an assistant message containing their tool calls.
 *
 * @param messages - The conversation to append to.
 * @param step - The settled model step.
 */
function appendAssistant(messages: AIMessage[], step: AIStepResult): void {
    messages.push(
        step.toolCalls.length === 0
            ? { role: 'assistant', content: step.text }
            : { role: 'assistant', content: step.text, toolCalls: step.toolCalls }
    );
}

/**
 * Sums two usage records, ignoring missing counters.
 *
 * @param left - The accumulated usage.
 * @param right - The step usage.
 * @returns The summed usage.
 */
function addUsage(left: AITokenUsage, right: AITokenUsage): AITokenUsage {
    return {
        ...(addToken(left.inputTokens, right.inputTokens) === undefined
            ? {}
            : { inputTokens: addToken(left.inputTokens, right.inputTokens) }),
        ...(addToken(left.outputTokens, right.outputTokens) === undefined
            ? {}
            : { outputTokens: addToken(left.outputTokens, right.outputTokens) }),
        ...(addToken(left.totalTokens, right.totalTokens) === undefined
            ? {}
            : { totalTokens: addToken(left.totalTokens, right.totalTokens) }),
    };
}

/**
 * Adds an optional token counter pair.
 *
 * @param left - The accumulated value.
 * @param right - The step value.
 * @returns The sum, or `undefined` when both are absent.
 */
function addToken(left: number | undefined, right: number | undefined): number | undefined {
    if (left === undefined && right === undefined) return undefined;
    return (left ?? 0) + (right ?? 0);
}

/**
 * Records usage counters on a span, omitting unreported counters.
 *
 * @param span - The run span.
 * @param usage - The summed usage.
 */
function setUsageAttributes(span: Span, usage: AITokenUsage): void {
    if (usage.inputTokens !== undefined) span.setAttribute('gen_ai.usage.input_tokens', usage.inputTokens);
    if (usage.outputTokens !== undefined) span.setAttribute('gen_ai.usage.output_tokens', usage.outputTokens);
}
