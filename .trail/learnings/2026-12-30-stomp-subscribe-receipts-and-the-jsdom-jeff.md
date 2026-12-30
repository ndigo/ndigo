---
title: STOMP subscribe receipts and the jsdom/undici WebSocket split
author: Jeff
date: 2026-12-30
branch: main
id: l-d1db7565
scope: repo
status: active
src: agent
---

## Decided
- `STOMPClient.subscribe()` puts a `receipt` header on every SUBSCRIBE and the handle exposes `ready` (first receipt wins, fresh `sub-` receipt ids on reconnect): tests hit a subscribe-vs-mutation race because SUBSCRIBE had no server confirmation, so the receipt is the readiness barrier; the router hands a receipt to the subscription registry only when the send tracker declines the id so send receipts never leak into subscription state.
- Typed subscriptions: `subscribe<T>()` types `message.json()` via `STOMPMessage<T>` — one cast at subscribe instead of an `as` per message (every demo message needed one).
- `createWebSocketTransport(url, { headers })` passes Node upgrade headers through undici's options object in the WHATWG protocols slot because the DOM typing rejects the object form and the demo had to cast `{ headers } as unknown as string[]`; browsers cannot set WebSocket headers at all, so a `TypeError` is mapped to a clear `IllegalStateError`.

## Watch out
- Under vitest's default jsdom environment `globalThis.WebSocket` is jsdom's, which rejects undici's `{ headers }` options form with `SyntaxError: Invalid Sec-WebSocket-Protocol value` — the real Node global accepts it. Node-transport specs need `// @vitest-environment node` (see socket-transport.spec.ts).
- Socket frame handlers run OUTSIDE `runWithRequestScope` (only the HTTP dispatch path wraps), so `currentPrincipal()` returns null in STOMP/socket handlers — read `session.attributes.principal` instead.
