# STOMP & Cross-Node Fan-Out

If you need a standard messaging protocol over WebSockets, or multiple nodes to share subscriptions, STOMP 1.2 gives you destinations, receipts, transactions, and user-scoped queues. Ndigo layers it over its socket contracts, with optional Redis fan-out for multi-node deployments.

**Use for:** standard broker-protocol messaging, cross-node subscription fan-out.

**Not for:** simple point-to-point WebSocket messages; use [WebSockets](websockets.md) for that. Use HTTP for request/response.

The socket guide covers transport, sessions, rooms, and the client; this guide covers the protocol and cross-node path.

**Audience:** Node and browser application developers · **Prerequisites:** Guides [WebSockets](websockets.md) and [Persistence & Shared Stores](persistence-and-shared-stores.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/16-ndigo-redis-fanout](https://github.com/ndigo/ndigo/tree/main/apps/16-ndigo-redis-fanout)

## What you'll learn

- Run a STOMP broker over the socket session contract.
- Use destinations, subscriptions, receipts, transactions, and ack modes.
- Secure a STOMP endpoint: upgrade-time session auth, `@authenticated`,
  destination `authorize`, and the refusal-vs-denial wire shapes.
- Apply `/user` scoping and bounded `/queue` store-and-forward.
- Add Redis fan-out and shut the resources down in order.
- Know the protocol's resource caps and deliberate limits.

## 1. The protocol layer

The same sessions speak the industry-standard STOMP 1.2 broker protocol:
destinations, subscriptions, receipts — interop with reference STOMP clients
(`SimpMessagingTemplate`), RabbitMQ/Artemis STOMP, and @stomp/stompjs
clients. It is a protocol layer over the socket contracts, so it is
isomorphic (`@ndigo/socket`) and transport-agnostic:

```ts
// server: a broker owns the destination namespace; the handler runs the
// protocol for each connection
const broker = new STOMPBroker();   // app-scoped entry

@stompMapping('/chat')
@parameters({ session: socketSessionValue('session') })
async chat(session: SocketSession) {
    await broker.handleSocket(session);   // CONNECT/SUBSCRIBE/SEND/ACK/RECEIPT
}

// any service: scheduler → destination (SimpMessagingTemplate parity)
@scheduled('*/2 * * * * *')
async tick() {
    await broker.publish('/topic/chat', JSON.stringify({ at: Date.now() }));
}
```

```ts
// client: STOMP over the isomorphic WebSocketClient
const stomp = new STOMPClient(new WebSocketClient('ws://host/stomp/chat'));
const sub = stomp.subscribe('/topic/chat');
for await (const message of sub.messages) {
    applyMessage(message.json());
}
await stomp.send('/topic/chat', { text: 'hello' }); // resolves on RECEIPT
```

### The client: typed messages, readiness, and cookies

`STOMPClient.subscribe<T>(destination, { id?, ack? })` types the
subscription: every `message.json()` reads as `T` with no per-message cast.
The returned handle also carries **`ready`** — a promise that resolves when
the broker **receipts** the SUBSCRIBE (the client puts a `receipt` header on
every SUBSCRIBE), i.e. the subscription is registered server-side. Await it
before triggering work that publishes to the subscription:

```ts
interface IncidentEvent {
    kind: string;
    id: string;
}

const sub = stomp.subscribe<IncidentEvent>('/topic/incidents');
await sub.ready; // broker confirmed the SUBSCRIBE
await postTransition(incidentId); // the MESSAGE is now guaranteed to arrive
for await (const message of sub.messages) {
    handle(message.json()); // IncidentEvent — no cast
}
```

`ready` wins on the first receipt and retries across reconnects (a drop
before the receipt re-subscribes on the new session, and the new receipt
resolves it); it rejects if the subscription is unsubscribed or the session
ends before it ever went live — and an unobserved rejection is handled
internally.

In Node tests, carry the session cookie through the transport's `headers`
seam — `createWebSocketTransport(url, { headers })` hands them to undici's
WebSocket (Node-only: a browser throws a clear `IllegalStateError` because
browser WebSockets cannot set headers):

```ts
import { createWebSocketTransport, STOMPClient, WebSocketClient } from '@ndigo/socket';

const socket = new WebSocketClient(url, {
    transportFactory: (u) => createWebSocketTransport(u, { headers: { cookie: `__Host-ndigo-session=${token}` } }),
});
const stomp = new STOMPClient(socket);
const sub = stomp.subscribe<IncidentEvent>('/topic/incidents');
await sub.ready;
```

Semantics: destinations are broker state, not registry rooms (MESSAGE
frames carry the subscriber's own `subscription` id — two subscriptions to
one destination on a session stay distinct); SEND fans out to subscribers
including the sender when subscribed; receipts answer every frame that
asks; heart-beat is negotiated off (`0,0`) because the registry ping/pong
already owns liveness. The second wave rounds out the protocol:

- **Transactions** — BEGIN/COMMIT/ABORT with per-session buffers: SEND/
  ACK/NACK frames inside a transaction apply atomically on COMMIT, receipts
  are held until then, ABORT discards. A frame on an unknown transaction
  fails closed.
- **Ack tracking + NACK redelivery** — ack modes `client` /
  `client-individual` track delivered-but-unacked messages per subscription.
  `client` ACKs are cumulative (everything up to the named message);
  `client-individual` ACKs exactly the named message — earlier unacked
  deliveries stay tracked and NACK-able. NACK redelivers the named message
  with `redelivered: true`. MESSAGE frames for these modes carry an `ack`
  header, so a spec-conforming client can ack with `id` alone (the
  `subscription` header is accepted too). Tracking is bounded by count
  (`maxUnacked`, default 1000), by bytes per subscription (`maxUnackedBytes`,
  default 1 MiB) and by bytes per session (`maxUnackedSessionBytes`, default
  16 MiB) — oldest-first eviction on every bound, so a slow acker cannot pin
  memory.
- **Binary bodies** — the codec and transports are byte-exact:
  `Uint8Array`/`ArrayBuffer` bodies flow as binary frames (headers always
  text); `content-length` is emitted for binary bodies. Text frames stay
  strings (`SocketSession`/`SocketClient` JSDoc updated).
- **`/user` destinations** — principal-scoped routing: subscribe
  `/user/queue/events`, then `broker.sendToUser('alice', '/queue/events',
   …)` delivers to that user's scope (user-destination parity).
  `resolveUser(session)` (default: `session.attributes.user`) binds the
  scope; a client SEND to `/user/*` reaches only the sender's own scope,
  and sessions with no resolved user cannot bind `/user/*` (1008).
  **`sendToUser` for a user with no connected session is a silent no-op**:
  it returns `void`, delivers to nothing, queues nothing for a later
  connect, and throws nothing — it is live fan-out with no delivery
  acknowledgement. A notification that must survive an offline user needs
  an explicit store (a `/queue` destination, or the app's own) and delivery
  on reconnect.
- **`/queue` destinations** — bounded store-and-forward: every SEND/
  publish appends to the destination's backlog (`queueBacklog`, default
  1000, FIFO eviction), and a new subscriber replays the backlog before
  live traffic. `queueBacklog: 0` reduces the destination to live fan-out.
  Retention is further bounded globally: the number of distinct `/queue`
  destinations is capped (`maxBacklogDestinations`, default 1000 — the
  oldest destination is evicted whole, releasing its retained messages, its
  byte accounting **and its sequence entry**) and the retained bytes across
  all destinations are capped (`maxBacklogBytes`, default 64 MiB — oldest
  messages evicted first). Retained destination _keys_ are bounded by the
  same cap, so a client cannot grow the server's memory by SENDing to
  arbitrary `/queue/<name>` destinations; how much history one connection
  may pull back is bounded separately by `maxReplayBytesPerSession`
  (default 16 MiB, consumed by subscribe replays — exhaustion fails closed).
- **Durable-queue seam (store-read phase)** — the store is the single
  source of truth for `/queue`: every append persists through it and
  subscribe replay reads from it. The default is an
  `InMemoryQueueMessageStore` built from the backlog caps above;
  `LibSQLQueueMessageStore` from `@ndigo/orm-drizzle` provides durable storage
  through the broker's `queueStore` option. This is separate from live Redis
  fan-out, not a distributed queue — **a `RECEIPT` means
  "persisted"** for `/queue` destinations (the receipt follows the append; a
  store fault withholds it and fails closed with an `ERROR` frame followed
  by a `1011` close, per the STOMP rule that an ERROR is always followed by
  a close — the subscribe-replay path does the same).
- **Message history** — `broker.history('/queue/x', { limit, afterSeq })`
  reads the retained window (the same seam subscribe replay reads); the
  `retention: { ttlMs, maxMessages }` broker option bounds both durable
  retention and the subscribe-replay window (newest `N`, TTL-pruned before
  replay). Backend-agnostic: works identically on the in-memory store.

    **`queueBacklog` vs `retention`: two knobs, one window.** `queueBacklog`
    (default 1000) sizes the default `InMemoryQueueMessageStore`
    (`maxMessagesPerDestination`) and is the replay-window fallback
    (`queueBacklog: 0` disables `/queue` storage altogether — `/queue` behaves
    like `/topic`). `retention.maxMessages` overrides it as the
    late-subscriber replay window (newest `N`) and prunes the store on append;
    `retention.ttlMs` prunes expired messages on append and before replay (`0`
    disables a dimension). A custom `queueStore` (e.g. `LibSQLQueueMessageStore`)
    carries its own capacity — `queueBacklog` does not size it, `retention`
    still governs the window. **One bound, declared once:** with the default
    store set `queueBacklog: N` alone (store capacity and replay window follow
    it); with a custom store set the store's capacity plus
    `retention: { maxMessages: N, ttlMs }`. Setting both `queueBacklog` and
    `retention.maxMessages` to the same value is redundant — harmless, but
    `retention.maxMessages` is the one that bounds the replay window.

- **Resource caps** — the broker fails closed on client-driven growth:
  `maxSubscriptionsPerSession` (1000), `maxTransactionsPerSession` (8)
  with `maxTransactionOps` (1000) and `maxTransactionBytes` (16 MiB) per
  open transaction (SEND **and** ACK/NACK ops), `maxIdentifierLength`
  (1024 characters — destinations, subscription/transaction/receipt ids),
  the unacked byte bounds above, and `maxReplayBytesPerSession` (16 MiB).
  All caps fail closed per the protocol-error policy (ERROR + close on the
  violating frame). Transaction-buffered SENDs to `/user/*` ride the same
  principal-scope routing and policy check as live SENDs.
- **Policy seams** — `onMessage(destination, body, headers, session)` is the
  app-routing hook: return `false` to suppress the default fan-out (the
  frame still receipts — the app handled it). `authorize(destination,
   action, session)` is the _denial_ gate, consulted on SUBSCRIBE (before any
  replay) and on SEND in both the live and transactional paths; `false`
  fails closed with ERROR + close `1008`. `verifyCredentials(login,
   passcode, session)` validates CONNECT credentials — and a CONNECT that
  carries `login`/`passcode` with **no** verifier configured is rejected
  (fail closed) rather than silently trusting them.
- **Spec conformance** — the codec accepts `EOL = [CR] LF`, treats undefined
  header escapes as fatal, keeps the **first** of a repeated header, allows
  trailing EOLs after the terminating NUL, and rejects anything after them.
  A CONNECT without `accept-version` means STOMP 1.0 (negotiated as 1.0, not
  refused). User-defined SEND headers pass through to MESSAGE frames. An
  `ERROR` frame is always followed by a close (the stream is over when an
  ERROR arrives).

Still deferred: cross-node queue consumption/coordination and message history
beyond the configured retained window. Durable LibSQL `/queue` storage and
live Redis path/room/topic fan-out are implemented separately. `@stompMapping` paths negotiate the
`v12.stomp`/`v11.stomp`/`v10.stomp` WebSocket subprotocol on upgrade;
other socket paths keep the stock behavior. **STOMP over TCP is never** —
no consumer base (browsers and STOMP.js both use WebSocket), and
like SockJS it is a non-feature, not a gap.

## 2. Authentication and authorization

A STOMP endpoint is a WebSocket endpoint: authentication happens **at the
upgrade** (session cookie → session store → principal on
`session.attributes`), and policy is enforced twice — at dispatch
(`@authenticated`/`@authorized` on the `@stompMapping` handler) and per
destination (`authorize` on the broker).

### Upgrade-time session auth, `@authenticated`, and `/user`

The upgrade-time authenticator (`socketRequestAuthenticator` entry or the
`HTTPServer` `authenticate` option) runs on the upgrade HTTP request and
returns the attribute bag merged into `session.attributes` — the
[WebSockets guide](websockets.md) §5 carries the authenticator and cookie
wiring. Mark the STOMP endpoint `@authenticated` (dispatch enforces it
before the handler runs):

```ts
import { authenticated } from '@ndigo/auth-core';

class IncidentStompController {
    @stompMapping('/incidents/stomp')
    @authenticated
    @parameters({ session: socketSessionValue('session') })
    async stream(session: SocketSession): Promise<void> {
        await broker.handleSocket(session);
    }
}
```

The attribute bag is what the broker's policy sees:

```ts
const broker = new STOMPBroker({
    // The default resolveUser reads `session.attributes.user` (a string).
    // A principal-based authenticator (`{ principal }`) maps to its id:
    resolveUser: (session) => {
        const principal = session.attributes['principal'] as { id?: string } | undefined;
        return typeof principal?.id === 'string' ? principal.id : null;
    },
    // Policy gate for SUBSCRIBE and SEND — false denies (fail-closed 1008).
    authorize: (destination, action, session) => {
        const principal = session.attributes['principal'] as { hasRole?: (role: string) => boolean } | undefined;
        if (action === 'subscribe' && destination.startsWith('/topic/incidents')) {
            return principal?.hasRole?.('incident:reader') === true;
        }
        return true;
    },
});
// /user/* binds to resolveUser(session); sendToUser targets that scope.
broker.sendToUser(userId, '/queue/notifications', JSON.stringify({ kind: 'alert' }));
```

Clients without cookies (non-browser, plain STOMP libraries) can instead
present `login`/`passcode` on CONNECT against the broker's
`verifyCredentials(login, passcode, session)`; the result decides
CONNECTED vs an ERROR `invalid credentials`.

**The principal lives on the session, not in the HTTP request scope.**
`currentPrincipal()` (`@ndigo/platform-node`) reads the dispatching HTTP
request's session bag, and socket frame handlers run outside that scope —
frames arrive after the upgrade dispatch ended — so it returns `null` inside
a STOMP broker handler. Read `session.attributes.principal` (resolved at the
upgrade by the authenticator) directly, or through the broker's
`resolveUser`/`authorize` seams, as above.

### What the wire shows — refusal vs denial

The two failure classes look different on the wire and a test must observe
the right one:

| Failure                                                                                      | STOMP frame?                                            | Observable                                                                                                                                                                 |
| :------------------------------------------------------------------------------------------- | :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upgrade refusal: authenticator returns `null`                                                | **No** — the WebSocket closes before any STOMP traffic  | close `1008`, reason `authentication required`                                                                                                                             |
| Upgrade authenticator threw / timed out                                                      | **No**                                                  | close `1011`, reason `authentication failed` / `authentication timeout`                                                                                                    |
| `@authenticated`/`@authorized` fails at dispatch (no principal, missing role, missing scope) | **No** — the handler (and its STOMP endpoint) never ran | close `1008`, reason `authentication required` / `insufficient role` / `insufficient scope`                                                                                |
| Broker `authorize` denies SUBSCRIBE                                                          | **Yes** — ERROR frame                                   | `message` header `subscribe denied: <destination>`, then close `1008` reason `protocol error`                                                                              |
| Broker `authorize` denies SEND                                                               | **Yes** — ERROR frame                                   | `message` header `send denied: <destination>`, then close `1008` reason `protocol error`                                                                                   |
| CONNECT `verifyCredentials` fails                                                            | **Yes** — ERROR frame                                   | `message` header `invalid credentials` (or `CONNECT credentials rejected: no credential verifier is configured`), then close `1008` reason `protocol error`                |
| `/user/*` bind or SEND with no resolved user                                                 | **Yes** — ERROR frame                                   | `message` header `cannot bind a /user destination without a resolved user` (bind) or `SEND to /user requires a resolved user` (send), close `1008` reason `protocol error` |

Pre-CONNECT refusals produce **no STOMP ERROR**, so `STOMPClient`'s
`onError` never fires — assert them on the transport close
(`WebSocketClient`'s `onClose(code, reason)`) with `reconnect: null` so the
client does not dial again:

```ts
const closes: Array<{ code: number; reason: string }> = [];
const stompErrors: string[] = [];
const socket = new WebSocketClient(url, {
    reconnect: null,
    onClose: (close) => closes.push(close),
    transportFactory: (u) => createWebSocketTransport(u, { headers: { cookie: `__Host-ndigo-session=${token}` } }),
});
new STOMPClient(socket, { onError: (message) => stompErrors.push(message) });
// …await the close
expect(closes[0]).toEqual({ code: 1008, reason: 'authentication required' });
expect(stompErrors).toEqual([]); // upgrade refusal never reaches STOMP
```

A mid-session denial is STOMP-level: `onError` receives the ERROR message
text (e.g. `subscribe denied: /topic/incidents`) and outstanding `send()`
promises reject with a `STOMPProtocolError` carrying the same text before
the `1008` close.

## 3. Cross-node live fan-out (opt-in)

The memory/local default is unchanged. Compose external resources explicitly;
install `@ndigo/redis` and its `@ndigo/socket` capability peer. This example uses
an existing `NodeDispatcher` named `dispatcher` and an application context named
`context`; the endpoint controller must use this same `broker` for
`handleSocket(session)`, and room handlers use the server's shared registry:

```ts
import { RedisConnection } from '@ndigo/redis';
import { RedisSocketFanout } from '@ndigo/redis/pubsub';
import { STOMPBroker } from '@ndigo/socket';
import { HTTPServer, NodeSocketSessionRegistry } from '@ndigo/platform-node';

const url = process.env.REDIS_URL!; // explicit redis:// or rediss://
const publisher = new RedisConnection({ url });
const fanout = new RedisSocketFanout({
    connection: publisher,
    subscriberUrl: url, // adapter creates a separate owned subscriber
    namespace: 'my-app.production',
});
const registry = new NodeSocketSessionRegistry({ fanout });
const broker = new STOMPBroker({ fanout });
const server = new HTTPServer(dispatcher, { socketRegistry: registry });

await publisher.connect();
await fanout.connect();
await registry.connect(); // subscribes path + room
await broker.connect(); // subscribes topic
await server.start(); // serve only after subscriptions are ready

await registry.broadcast('/ws/chat', { event: 'notice' });
await registry.broadcastTo('lobby', new Uint8Array([0, 1, 255]));
await broker.publish('/topic/chat', 'hello', { kind: 'notice' });

// Stop scheduled/HTTP producers first; close all resources even if one fails.
try {
    await server.close();
} finally {
    try {
        await Promise.all([registry.close(), broker.close()]);
    } finally {
        try {
            await fanout.close();
        } finally {
            await publisher.close();
            context.close(); // synchronous: cannot await these resources for you
        }
    }
}
```

`HTTPServer`'s `socketRegistry` option passes this registry to its **default**
adapter; it does not register entries or discover the broker. Without that option,
the managed server resolves the `socketSessionRegistry` context entry. For a custom
adapter pass the registry to that adapter, not simultaneously to `HTTPServer`.
Startup failure also requires the same owner-managed cleanup before exiting.

One transport permits one consumer per scope: a registry owns `path`/`room`, a
broker owns `topic`. For additional registries/brokers on one node, compose
separate transports. Each node uses the same namespace and envelope schema.
Registry joins/counts and sockets stay local; only already-serialized text or
binary payloads cross Redis. Only STOMP `/topic/*` crosses nodes, including SEND
and transaction-applied topic SEND; `/queue/*` and `/user/*` remain local. Each
broker assigns its own MESSAGE/ACK IDs. Queue persistence/replay is independent.

Publishing resolves on Redis acceptance, **not** delivery to every client.
Random transport origins suppress the publisher's Redis echo; the consumer then
delivers locally once. Delivery is live at-most-once, with no reconnect, offline
queue, replay, global ordering or exactly-once guarantee. A closed/unready
publisher or subscriber rejects publication before local delivery; inbound
STOMP publish failure sends ERROR then closes `1011`. Replace and explicitly
connect failed resources rather than expecting retry or a local fallback.

Redis namespaces are 1–128 ASCII characters matching
`[A-Za-z0-9][A-Za-z0-9._-]*` (unlike cache namespaces, no colon). The default
`maxMessageBytes` is 1 MiB of the complete UTF-8 JSON envelope, including headers
and binary base64 overhead, not 1 MiB of raw body. Keys are 1–1024 characters;
headers have at most 128 entries, names 1–1024 characters and string values up
to 8192 characters. Malformed inbound envelopes are dropped and exposed through
`fanout.lastDecodeError` (and through `fanout.lastError` when they are the most
recent failure); invalid outbound envelopes reject before Redis I/O. Redis
access must be trusted: ACLs/network isolation (and `rediss://` remotely) protect
channels; a namespace is isolation convention, not authorization.

## See also

- [WebSockets](websockets.md) — sessions, rooms, heartbeat, and the client
- [Persistence & Shared Stores](persistence-and-shared-stores.md) — Redis ownership and shutdown
- [`@ndigo/socket`](../../packages/ndigo-socket/README.md) — broker, client, and STOMP surface
- [`@ndigo/redis`](../../packages/ndigo-redis/README.md) — the fan-out driver
- [STOMP 1.2 specification](http://stomp.github.io/stomp-specification-1.2.html) — the protocol Ndigo implements
- [Wikipedia: Streaming Text Oriented Messaging Protocol](https://en.wikipedia.org/wiki/Streaming_Text_Oriented_Messaging_Protocol) — background and client ecosystem
