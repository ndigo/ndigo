/**
 * Public API of `@ndigo/ai` — provider-neutral messages, the language-model
 * contract, a bounded tool-calling loop over `@ndigo/mcp`-compatible tool
 * sources, and SSE framing.
 *
 * @example
 * ```ts
 * import { toServerSentEvents, type AIStreamEvent } from '@ndigo/ai';
 *
 * async function* events(): AsyncGenerator<AIStreamEvent, void, void> {
 *     yield { type: 'text-delta', text: 'hello' };
 *     yield { type: 'tool-call', call: { id: 'call-1', name: 'lookup', input: {} } };
 * }
 *
 * for await (const frame of toServerSentEvents(events())) {
 *     console.log(frame.event); // 'text-delta', then 'tool-call'
 * }
 * ```
 */
export {
    AIAgent,
    toAIStreamErrorEvent,
    type AIAgentInit,
    type AIAgentStream,
    type AIRateLimitOptions,
    type AIRolloutOptions,
    type AIRunRequest,
    type AIRunResult,
    type AIStreamErrorEvent,
    type AIStreamEvent,
} from './agent';
export { AIModelDisabledError, AIRateLimitError } from './errors';
export { type AIFinishReason, type AIMessage, type AITokenUsage, type AIToolCall, type AIToolResult } from './messages';
export {
    type AIModel,
    type AIModelInfo,
    type AIObjectRequest,
    type AIObjectResult,
    type AIStepRequest,
    type AIStepResult,
    type AIStepStream,
    type AIStepStreamEvent,
} from './model';
export { type AIServerSentEvent, toServerSentEvents } from './stream';
export { type AIToolCallContext, type AIToolDescriptor, type AIToolSource } from './tools';
