---
title: "SSE streaming ergonomics, AI stream errors/abort, and real-HTTP test port precedence"
author: Jeff
date: 2026-12-31
branch: chore/trail-learning-sse-ai-streaming
id: l-f825451f
scope: repo
status: active
src: agent
---

## Decided
- `ServerSentEventView(source, { headers, signal, eager })`: headers merge over SSE defaults (case-insensitive override), external/route request signal + response close abort an internal controller, race pending `iterator.next()` and close the source; `eager: true` pulls/encodes the first event before returning 200 so pre-stream errors reject `renderTo` and render a problem document (default remains lazy/immediate headers).
- `AIAgent.stream` emits terminal `{ type:'error', problemType, status, detail }` (via `toAIStreamErrorEvent`) only after it has emitted an event, returning a partial `AIRunResult` with `finishReason: 'error'`; failures before the first event still throw so eager views produce non-200 problem docs. `toServerSentEvents` converts post-first-frame throws into the same error frame (no duplicate when agent already emitted one).
- `request.signal` is raced around policy, model calls/stream reads, and tool calls; `AIToolCallContext.signal` and MCP `ToolCallContext.signal` forward it to the synthetic tool route's `requestSignalValue()`. Abort throws the abort reason (not a tool error) and skips queued tools.
- `parseServerSentEvents` accepts strings or UTF-8 `Uint8Array` chunks with a streaming `TextDecoder`.

## Tried and ruled out
- Defaulting `ServerSentEventView` to eager first-pull: long-lived push streams must flush headers before the first event.
- Catching pre-first-event errors in `toServerSentEvents`: would hide HTTP problem-document responses and defeat eager views.

## Watch out
- `NodeAutoConfiguration.httpServer` reads `process.env.PORT` before `server.port`; real-HTTP tests with `port: 0` must set `PORT=0` (and restore it), use `shutdown: false`, `configFiles: false`, close the app before removing temp DB dirs, and use `app.port`.
- Async-generator tracing needs `startSpan` + `trace.setSpan` + `context.with(spanContext, () => iterator.next())`; `startActiveSpan` cannot span yields.
- Pre-existing MCP parity test fails on `additionalProperties: false` mismatch between MCP tool schemas and OpenAPI request schemas (unrelated to streaming changes).
