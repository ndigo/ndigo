# AI Agents & Streaming

You want an LLM to call your application's own functions — look up an order, create a ticket, query a database. Ndigo gives you a provider-neutral tool-calling loop: define tools once, serve them over HTTP and MCP, run them against a local or hosted model, and stream the result over SSE.

**Use for:** adding AI agent capabilities that call your application's handlers.

**Not for:** simple chat without tool calls; use a direct provider SDK. For agent-facing surfaces (MCP, OpenAPI, A2UI), see [Agent-Facing Surfaces](agent-facing-surfaces.md).

The loop is provider-neutral: `@ndigo/ai` separates the agent from the adapter, and `@ndigo/ai-sdk` is the only package that imports the Vercel AI SDK.

**Audience:** Node · **Prerequisites:** Guides [Building a Node API](building-a-node-api.md), [Typed Service Clients & SSE](typed-service-clients-and-sse.md), [Telemetry](telemetry.md), [The Ndigo CLI](ndigo-cli.md) · **Reference app (monorepo only):** [apps/20-ndigo-agent-lab](https://github.com/ndigo/ndigo/tree/main/apps/20-ndigo-agent-lab)

## What you'll learn

- How `@ndigo/ai` separates the agent loop from the provider adapter.
- How `MCPToolRegistry` doubles as the agent's tool source with no adapter.
- How to generate a schema-validated object and implement the `AIModel` contract.
- How to stream agent events over the existing SSE write path.
- How rate limits, rollout flags, secrets, and resilience apply to model calls.

## 1. The pieces

| Package          | Role                                                              |
| :--------------- | :---------------------------------------------------------------- |
| `@ndigo/ai`      | `AIMessage`, `AIModel`, `AIAgent`, stream events, SSE framing.    |
| `@ndigo/ai-sdk`  | The only package that imports the Vercel AI SDK.                  |
| `@ndigo/mcp`     | Projects `@toolMapping` handlers into an `MCPToolRegistry`.       |
| provider package | App-owned, e.g. `@ai-sdk/openai-compatible` for LM Studio/Ollama. |

The loop is deliberately outside the adapter. A model step returns text, tool
calls, a finish reason, and usage; `AIAgent` executes the calls through an
`AIToolSource`, appends the results, and repeats until the model stops or
`maxSteps` is reached.

## 2. Define a tool once

```ts
import { getMapping, parameters, pathVariable, requestMapping, toolMapping } from '@ndigo/dispatcher';

@requestMapping('/')
export class OrderTools {
    @getMapping('/tools/orders/:id')
    @parameters({ id: pathVariable('id') })
    @toolMapping({ name: 'lookup_order', readOnly: true, description: 'Read one order by id.' })
    lookupOrder(id: string) {
        return this.orders.find(id) ?? { error: `order '${id}' not found` };
    }
}
```

The HTTP route and `tools/list` share the same JSON Schema. There is no second
tool description to keep in sync.

## 3. Build the agent

```ts
import { AIAgent } from '@ndigo/ai';
import { aiSdkModel } from '@ndigo/ai-sdk';
import { MCPToolRegistry } from '@ndigo/mcp';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

const provider = createOpenAICompatible({
    name: 'lmstudio',
    baseURL: 'http://127.0.0.1:1234/v1',
    apiKey: config.apiKey,
    includeUsage: true,
});
const tools = MCPToolRegistry.from(dispatcher, {
    readOnly: true,
    argumentResolvers: context.getValue(ARGUMENT_RESOLVERS),
});
const agent = new AIAgent({
    model: aiSdkModel(provider.chatModel(config.model), { provider: 'lmstudio', model: config.model }),
    tools,
    maxSteps: 6,
});
```

`MCPToolRegistry` satisfies `AIToolSource` structurally: `listTools` supplies
the descriptors and `call(name, args, { callId })` executes them through the
normal dispatcher binding pipeline.

## 4. Structured output and the adapter contract

`AIAgent.object` runs a schema-validated generation without tools:

```ts
const result = await agent.object({
    schema: z.object({ orderId: z.string(), reason: z.string() }),
    messages: [{ role: 'user', content: 'Which order should be refunded?' }],
});
result.object.orderId;
```

The loop never touches provider SDKs. An adapter implements one contract:

```ts
export interface AIModel {
    readonly info: AIModelInfo;
    generateStep(request: AIStepRequest): Promise<AIStepResult>;
    streamStep(request: AIStepRequest): AIStepStream;
    generateObject<T>(request: AIObjectRequest<T>): Promise<AIObjectResult<T>>;
}
```

- `AIModel.info` supplies `provider` and `model` for telemetry and the
  rate-limit key.
- Adapters declare tools but never execute them; `AIAgent` does.
- `signal` on `AIStepRequest` / `AIObjectRequest` cancels the provider call;
  the same signal passed to `AIAgent.run`/`stream` also aborts pending steps
  and in-flight/queued tool calls promptly (tools receive it as
  `AIToolCallContext.signal` and MCP tool handlers see it through
  `requestSignalValue()`).
- Typed failures surface before the provider is reached: `AIModelDisabledError`
  (rollout flag) and `AIRateLimitError` (`retryAfterMs`).
- `@ndigo/ai-sdk` is the only package that imports the Vercel AI SDK; follow the
  same integration-layer rule for any other adapter.

## 5. Stream over SSE

`AIAgent.stream` is an async generator of `text-delta`, `tool-call`,
`tool-result`, and `finish` events. `toServerSentEvents` maps each event to the
`{ event, data }` envelope `ServerSentEventView` already understands.

```ts
import { requestSignalValue } from '@ndigo/dispatcher';

@postMapping('/api/chat')
@parameters({
    request: validatedBy(chatRequestSchema, bodyValue()),
    signal: requestSignalValue(),
})
chat(request: ChatRequest, signal: AbortSignal) {
    return new ServerSentEventView(
        toServerSentEvents(agent.stream({ messages: [{ role: 'user', content: request.prompt }], signal })),
        {
            headers: { 'X-Accel-Buffering': 'no' },
            signal,
            eager: true,
        }
    );
}
```

Clients consume it with the existing reader. A `fetch` response body is a
`ReadableStream<Uint8Array>`, so decode it with `TextDecoderStream` (or pass the
UTF-8 byte chunks directly — `parseServerSentEvents` accepts both strings and
bytes):

```ts
import { parseServerSentEvents } from '@ndigo/service';

const body = response.body!.pipeThrough(new TextDecoderStream());
for await (const event of parseServerSentEvents(body)) {
    if (event.event === 'text-delta') {
        write(event.data.text);
    } else if (event.event === 'error') {
        showError(event.data); // { type: 'error', problemType, status, detail }
    }
}
```

The generator's return value is the settled `AIRunResult` (final text, full
conversation, every tool call/result, usage, and step count) when consumed
manually; the SSE writer ignores it.

A failure after streaming has started is represented by the shipped terminal
`error` event (`{ type: 'error', problemType, status, detail }`); a failure
before the first event propagates so an eager `ServerSentEventView` can render
a non-200 problem document. Pass the request's `requestSignalValue()` as
`signal` to the agent and pass the view options `{ eager: true, signal,
headers: { 'X-Accel-Buffering': 'no' } }` (see the platform-node README) for
pre-stream error documents, proxy-unbuffered SSE, and prompt cancellation.

## 6. One trace

Every run opens `chat <model>` with GenAI attributes; MCP tool executions are
child spans with `gen_ai.tool.name` and `gen_ai.tool.call.id`. The demo exports
traces to the console, so one request prints a single trace containing the root
span and each tool span. Point `traceExporter` at OTLP in production.

### Tracing an async generator

`startActiveSpan` cannot wrap an async generator: its callback returns when the
generator is created rather than when it finishes, and an active context does
not stay active across a `yield`. `AIAgent.stream` therefore creates a span
with `startSpan`, builds `spanContext = trace.setSpan(context.active(), span)`,
runs every `iterator.next()` (and tool execution) inside
`context.with(spanContext, ...)`, and ends the span in `finally`. Wrap a
streaming service the same way so its inner spans nest under the stream's span:

```ts
import { context, SpanStatusCode, trace } from '@opentelemetry/api';

async function* tracedStream<T, R>(name: string, source: AsyncGenerator<T, R, void>): AsyncGenerator<T, R, void> {
    const span = trace.getTracer('my-app').startSpan(name);
    const spanContext = trace.setSpan(context.active(), span);
    try {
        for (;;) {
            const next = await context.with(spanContext, () => source.next());
            if (next.done) return next.value;
            yield next.value;
        }
    } catch (error) {
        span.recordException(error as Error);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
    } finally {
        span.end();
    }
}
```

Passing `tracedStream('relay.copilot.summarize', agent.stream(...))` as the
stream source makes the inner `chat <model>` and tool spans children of
`relay.copilot.summarize` instead of siblings.

## 7. Limits, rollout, and resilience

```ts
const agent = new AIAgent({
    model,
    tools,
    rateLimit: {
        limiter: new FixedWindowRateLimiter(),
        policy: { limit: 20, windowMs: 60_000 },
    },
    rollout: { evaluator: flags, key: 'ai.chat' },
});
```

- The rate-limit key defaults to `provider:model` and throws
  `AIRateLimitError` with `retryAfterMs`.
- The rollout flag is a boolean with a `false` default — a missing flag fails
  closed.
- Put `@circuitBreaker` / `@retry` on the controller method that calls the
  agent so a provider outage trips the existing interceptor chain instead of
  surfacing raw SDK errors.

## 8. Secrets

Provider keys travel through ordinary configuration. A `{cipher:…}` value in
any property source decrypts at lookup time when the app registers a cipher:

```ts
await createNodeApplication([AgentLabConfiguration, AgentLabConfig], {
    configureBuilder: (builder) => builder.secrets(new AESGCMCipher(getEnv('NDIGO_SECRET_KEY')!)),
});
```

Never commit a key, and never place one in a client-bound file.

## 9. Run the reference app

```bash
pnpm --filter @ndigo/agent-lab start
curl -N -X POST localhost:3210/api/chat \
  -H 'content-type: application/json' \
  -d '{"prompt":"What did Ada order? Use the tools."}'
```

The same tools over MCP:

```bash
pnpm --filter @ndigo/agent-lab mcp
```

Configuration lives under `ai.*`: `baseURL`, `model`, `apiKey`, `maxSteps`, and
`modelFlag`. The app defaults to LM Studio on port 1234.

## 10. Testing

- Fake `AIModel` implementations prove loop behavior without a provider.
- `MockLanguageModelV4` from `ai/test` proves adapter mapping.
- The demo's MCP smoke test lists `lookup_order` and `list_orders` with the same
  schemas the agent receives.
- **Real HTTP SSE:** `MockHTTP` proves the pipeline in-process but buffers the
  response, so it cannot show the first frame arriving before the run ends.
  Boot the real server on an ephemeral port (`PORT=0`, since the Node preset
  reads `PORT` before `server.port`), read `response.body` progressively, and
  clean up a temp database directory after `app.close()` — see
  [Testing § Real HTTP streaming](testing.md#real-http-streaming-sse-and-ephemeral-ports).
  Use a deterministic fake `AIModel` that waits on a gate after its first
  `text-delta` to assert incremental delivery reliably.

## See also

- [`@ndigo/ai` README](../../packages/ndigo-ai/README.md), [`@ndigo/ai-sdk` README](../../packages/ndigo-ai-sdk/README.md)
- [`@ndigo/mcp` README](../../packages/ndigo-mcp/README.md)
- [Agent-Facing Surfaces](agent-facing-surfaces.md) — the
  app→agent direction: `@toolMapping`, MCP Apps, A2UI, WebMCP.
- [Typed Service Clients & SSE](typed-service-clients-and-sse.md) — SSE transport
- [Telemetry](telemetry.md) — observability and metrics
- [Feature Flags](feature-flags.md) — runtime switches and rollout
- [Resilience & Retries](method-interception-and-resilience.md) — advice and resilience
- [The Ndigo CLI](ndigo-cli.md) — scaffolding and inspection
- [apps/20-ndigo-agent-lab](https://github.com/ndigo/ndigo/tree/main/apps/20-ndigo-agent-lab)
