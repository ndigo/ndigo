# Resilience & Retries

Remote calls fail, and retries are the easy part. The hard part is applying them consistently to the methods that need them, without wrapping every call site by hand. Ndigo lets you declare policy as annotations, select which methods they apply to with rules, and compose retry and circuit-breaker advice into one chain.

**Use for:** retries, backoff, circuit breaking, and cross-cutting method behavior.

**Not for:** business logic or request handling; keep policy separate from behavior.

`@ndigo/advice` provides the annotation factories, the rule engine, and weaving; `@ndigo/resilience` adds retry and circuit-breaker advice.

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/15-ndigo-resilience-lab](https://github.com/ndigo/ndigo/tree/main/apps/15-ndigo-resilience-lab), [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Declare an annotation and read it back.
- Select methods with a matcher instead of inside the interceptor.
- Advise container entries and hand-built objects the same way.
- Reach the application context from an interceptor at call time.
- Read the request principal from a Node interceptor.
- Summarize arguments safely for an audit record.
- Order independently authored rules predictably.
- Apply retry, backoff, and circuit breaking.

## 1. Quickstart

An annotation declares; it never replaces or wraps the method. The declaration
factories are re-exported by `@ndigo/advice` (the storage primitives live in
`@ndigo/core`, which re-exports them too):

```ts
import { methodAnnotation } from '@ndigo/advice';

export const audited = methodAnnotation<{ action: string }>('orders:audited');

class OrderService {
    @audited({ action: 'order.place' })
    place(order: string): string {
        return `ok:${order}`;
    }
}
```

A rule says what runs around the methods a matcher selects:

```ts
import { ApplicationBuilder } from '@ndigo/boot';
import { hasAnnotation, interception, MethodInterceptorRegistry } from '@ndigo/advice';
import type { MethodInvocation, MethodInterceptor } from '@ndigo/advice';

class AuditMethodInterceptor implements MethodInterceptor {
    #entries: string[] = [];

    invoke(invocation: MethodInvocation, next: () => unknown) {
        const spec = invocation.annotation(audited);
        if (spec !== undefined) {
            this.#entries.push(`${spec.action}:${String(invocation.methodName)}`);
        }
        return next(); // run the method
    }
}

const rules = new MethodInterceptorRegistry().add({
    when: hasAnnotation(audited),
    use: new AuditMethodInterceptor(),
});

const builder = new ApplicationBuilder([NodeAppConfiguration]).processors(interception(rules));
```

Entries whose methods match are advised in place; every other entry keeps its
identity and pays nothing per call. This is the
[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)
demo gate.

## 2. The two contracts

Declaration — how a value gets onto a class:

```ts
const audited = methodAnnotation<{ action: string }>('orders:audited');
const scheduled = classAnnotation<{ cron: string }>('app:scheduled');
```

The key grammar is `<namespace>:<name>`, and the namespace names the
**declaring** concern — `resilience:retry`, not `core:retry`. `annotationOf`
walks the class hierarchy, so an inherited declaration resolves and the
nearest declaration wins. One factory exists per target kind
(`methodAnnotation`, `classAnnotation`, `fieldAnnotation`, `dualAnnotation`
for class-or-method); each returns a handle that also reads and enumerates
(`of`, `has`, `members`, `define`, `delete`).

Execution — how a value turns into behaviour:

```ts
interface MethodInterceptor {
    readonly order?: number; // the capability's natural band; a rule overrides it
    validate?(method: MethodDescriptor): void; // once, while the plan compiles
    invoke(invocation: MethodInvocation, next: () => unknown): unknown;
}

interface MethodInterceptorRule {
    when?: Matchable<MethodDescriptor>; // omitted matches every method
    use: MethodInterceptor;
    order?: number; // rule-level band, overriding the interceptor's own
}
```

- Selection lives in the rule, not the interceptor. Two features can advise
  the same method without either knowing about the other.
- `validate` runs once per matched method at plan compile, so a malformed
  annotation fails at startup instead of on the first call.
- `next` runs the rest of the chain, ending in the installed method with the
  **real instance** as `this`. Not calling `next` short-circuits the call
  (the caching pattern).
- `next` is **re-entrant**: around-advice may invoke it again — that is the
  retry pattern (each re-entry re-runs the remaining chain). Advice that must
  not re-execute guards its own state.
- What you return is what the caller gets. `unknown` is deliberate: the chain
  does no implicit promise handling. Interceptors that need a call _outcome_
  (retry, circuit breaker) are `async` and `await next` themselves — outer
  advice still models their result as a value. One consequence: an **async
  interceptor in the chain turns a sync method into a Promise-returning
  call**, with no type-level signal (annotations are invisible to the type
  system). Prefer advising Promise-returning methods.

Method advice sees the call arguments, not the request route. For route-aware
response transforms — conditional caching, response headers, or wrapping a
plain JSON result — use `RouteHandlerInterceptor.transformResult` on the
handler mapping instead; see
[Views & Content Negotiation](views-and-content-negotiation.md#transforming-handler-results-with-a-route-interceptor).

## 3. Reaching the application context from advice

A `MethodInvocation` carries the call itself — `target`, `args`, and the
descriptor — and nothing about the environment. A container-managed instance
is `ApplicationContextAware`: the context processor injects the owning
`ApplicationContext` onto the instance when it is created, so advice reads it
off the target **at call time**:

```ts
import { type ApplicationContext } from '@ndigo/context';
import { hasAnnotation, type MethodInterceptor, type MethodInvocation } from '@ndigo/advice';

class AuditingMethodInterceptor implements MethodInterceptor {
    invoke(invocation: MethodInvocation, next: () => unknown): unknown {
        const spec = invocation.annotation(audited);
        // `target` is the real instance; container-managed entries carry the
        // owning context on it. Standalone weaving (`interceptMethods`) does
        // not inject one — degrade instead of throwing.
        const context = (invocation.target as { applicationContext?: ApplicationContext }).applicationContext;
        const audit = context?.getInstance<AuditSink>('auditSink');
        audit?.record(spec?.action ?? 'unknown', invocation.methodName);
        return next();
    }
}
```

Two properties of this idiom matter:

- **Resolve at call time, not at rule registration.** `interception(rules)`
  runs before the context exists — a rule can only close over the registry.
  The context is reachable exactly when the method runs, through the target
  the invocation already carries. The shipped `CountedMethodInterceptor`
  resolves its feature aggregator through the same seam.
- **Standalone weaving has no container.** `interceptMethods(new Service(),
  rules)` does not inject `applicationContext`, so guard the lookup and let
  the interceptor degrade — skip the record, fall back to a default sink, or
  take the dependency through the rule factory instead.

### The request principal (Node platform)

Advice that records _who_ acted cannot take the principal from the
descriptor — it is request state. On the Node platform the HTTP request
pipeline wraps every dispatch in a request scope, so a woven interceptor
reads it ambiently:

```ts
import { currentPrincipal } from '@ndigo/platform-node';

class AuditingMethodInterceptor implements MethodInterceptor {
    invoke(invocation: MethodInvocation, next: () => unknown): unknown {
        const actor = currentPrincipal()?.id ?? 'anonymous';
        audit.record(actor, invocation.annotation(audited)?.action ?? 'unknown');
        return next();
    }
}
```

`currentPrincipal()` reads the session bag the session/identity interceptors
fill before dispatch (`request.session['principal']`), so it resolves only
when such an interceptor runs in the pipeline; token-only guards that never
fill the bag yield `null`, as does an anonymous caller — nothing is
fabricated. Outside dispatch (startup, timers, standalone weaving) every
accessor reads empty; the same scope exposes `currentRoute()` and
`currentNodeRequest()`.

## 4. Weaving strategies

Shadow weaving is the default for objects: each advised method gets a
non-enumerable own property on the instance that runs the chain and then calls
the previously installed function with the instance as receiver.

That buys two properties a `Proxy` cannot offer at the same time — and keeps a
third that `Proxy` also has:

- **Identity is preserved.** `service === wrapped` is true, so `WeakMap` keys,
  `instanceof`, and container singletons behave as before.
- **Self-invocation is advised.** `this.other()` resolves the own wrapper
  first, so a nested call runs the sibling's advice too.
- **`#private` fields work**, because the instance is always the receiver.

The `Proxy` fallback exists for targets that cannot accept own properties, and
it gives the first two up while keeping the third:

| Strategy | Chosen when                                                            | Identity preserved | Self-invocation advised |
| -------- | ---------------------------------------------------------------------- | ------------------ | ----------------------- |
| Shadow   | The instance accepts own properties                                    | Yes                | Yes                     |
| Proxy    | Frozen, sealed, non-extensible, or a function target (service clients) | No                 | No                      |
| None     | No rule matched a method                                               | Yes                | —                       |

When nothing matches, the instance is returned untouched and is never
revisited. `planFor(instance, rules)` reports what would be advised without
weaving anything.

A wrapped method answers introspection exactly like the one it replaced —
`length`, `name`, and `toString()` read the declared method — so framework code
that reads a signature (argument binding resolves `@parameters` names from the
function source) is unaffected by advice.

An annotated method that no rule claims is a silent omission, so the container
processor warns **once per class**, naming the methods and the fix.

## 5. Registration paths

| Path                       | When                                                | API                                                                                                                                          |
| -------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Application apps           | Register before eager creation                      | `builder.processors(interception(rules))` — constructor entries are eagerly created at refresh end, so the builder must register before that |
| Prepared context / factory | You already hold a context or `ConfigurableFactory` | `context.addProcessor(interception(rules))` — covers values created _after_ the call                                                         |
| Hand-constructed objects   | No container involved                               | `interceptMethods(instance, rules)`                                                                                                          |
| Construct and advise       | No container involved                               | `createIntercepted(OrderService, rules, ...args)`                                                                                            |

Register **at most one** `interception(...)` processor. Features contribute
rules to its registry rather than registering processors of their own; a
second processor fails loudly when it meets an already-advised entry instead
of silently dropping advice. Because the registry is read at weave time, a
feature that registers after the processor was installed still applies to
entries created later.

**"Created later" is the load-bearing part.** A plan is compiled once, when the
entry is created, so a rule contributed _after_ that moment never reaches it —
two features compose on a method only if both have contributed by the time the
entry exists. Registration order therefore matters as much as `order` does:
`order` decides nesting, registration timing decides whether a rule applies at
all.

Standalone example:

```ts
import { hasAnnotation, interceptMethods } from '@ndigo/advice';
import { circuitBreaker, CircuitBreakerMethodInterceptor, retry, RetryMethodInterceptor } from '@ndigo/resilience';

const api = interceptMethods(serviceClient(IslandPushAPI, new HTTP()), [
    { when: hasAnnotation(circuitBreaker), use: new CircuitBreakerMethodInterceptor() },
    { when: hasAnnotation(retry), use: new RetryMethodInterceptor() },
]);
```

## 6. Ordering

Lower numbers run closer to the caller. `AdviceOrder` names the bands so
independently authored rules interleave predictably instead of guessing
numbers relative to every other feature:

| Band            | Value | Concern                                                                            |
| --------------- | ----- | ---------------------------------------------------------------------------------- |
| `Observability` | 100   | Traces, metrics, logging — must observe retries, not be re-run by them             |
| `Resilience`    | 200   | Retry and circuit breaking                                                         |
| `Transaction`   | 300   | Transaction boundaries — inside resilience, so each retry gets a fresh transaction |
| `Application`   | 400   | Feature-specific policy                                                            |
| `Innermost`     | 500   | Closest to the method                                                              |

A rule that names no order — and whose interceptor names none either — lands in
`AdviceOrder.Application`. Sorting is stable on the effective order
(`rule.order ?? use.order ?? DEFAULT_ADVICE_ORDER`), so equal orders keep
registration order and later registrations nest inside earlier ones.
`matchAll`, `matchAny`, and `matchNot` compose matchers.

The shipped capabilities name their own band, so registering them needs no
numbers: `TracedMethodInterceptor` and `CountedMethodInterceptor` sit in `Observability`,
`RetryMethodInterceptor` and `CircuitBreakerMethodInterceptor` in `Resilience`,
`TransactionalMethodInterceptor` in `Transaction`, and `CachedMethodInterceptor` in
`Application`.

## 7. Persistent side effects in advice

An audit row, an outbox entry: advice that writes durable state chooses its
band and its failure policy deliberately, because both decide what a failure
means.

**Where it sits.** The bands run caller-out, so Application-band advice (the
default) executes _inside_ a `@transactional` method's transaction boundary:

| Posture                                                | Band                       | Effect                                                                                                                                                                       |
| ------------------------------------------------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit commits **with** the mutation                    | `Application` (default)    | The row joins the method's transaction: it commits when the mutation commits, rolls back when the attempt fails — no orphan rows and no duplicate rows across retry attempts |
| Audit records **every attempt**, even rolled-back ones | a band above `Transaction` | The row survives a rollback; retries produce one row per attempt                                                                                                             |

Pick the first for "who changed what" audits; the second when the attempts
themselves are the record (denied calls, failed mutations). No named band
sits between `Transaction` and `Application` — pass an explicit number (e.g.
`250`) when the audit must wrap the transaction boundary.

**Await the write.** A durable audit is awaited before the interceptor
returns: an un-awaited write has no ordering guarantee against the response,
may outlive the request, and cannot fail the call. Fire-and-forget belongs
to lossy telemetry, not to records someone will rely on.

**Decide the failure policy.** A sink failure can fail the call — fail
closed: a mutation without its audit row is invisible, right for compliance
requirements — or be caught and logged: the audit is best-effort and the
endpoint survives an audit outage. Choose per deployment and state the
choice where the interceptor is declared.

### Argument summaries

An audit row wants _what was called with what_ — never the raw arguments,
which routinely carry credentials. `summarizeArguments` is the one shipped
function an interceptor calls to get a safe summary: property keys matching
the redaction grammar (`password`, `secret`, `token`, `authorization`,
`credential`, `api[-_]?key`, `cookie`; pass your own `RegExp`) are replaced
before their value is ever read, long strings truncate (500 chars by
default), cycles become `'[circular]'`, `Error`s become `{ name, message }`,
and non-JSON values (`Date`, `Map`, `Set`, functions, symbols) become tags
instead of throwing.

```ts
import { currentPrincipal } from '@ndigo/platform-node';
import { summarizeArguments, type MethodInterceptor, type MethodInvocation } from '@ndigo/advice';

class AuditingMethodInterceptor implements MethodInterceptor {
    invoke(invocation: MethodInvocation, next: () => unknown): unknown {
        audit.record({
            action: invocation.annotation(audited)?.action ?? 'unknown',
            actor: currentPrincipal()?.id ?? 'anonymous',
            arguments: summarizeArguments(invocation.args),
        });
        return next();
    }
}
```

The redaction is key-based, so a bare string argument is not redacted —
redact whole arguments at the call site when one can be a credential.

**Every handler parameter is captured.** The advice summarizes the full
`invocation.args` list — one entry per declared parameter, in order. Adding
a framework-bound parameter to an audited method (a natural first instinct:
`principal: requestSessionValue('principal')`) therefore **changes the
audit evidence**: every record grows an extra `{ id, … }` entry, and an
assertion expecting `[input]` starts seeing `[input, { id, … }]`. Read the
actor ambiently with `currentPrincipal()` (§3) inside the service instead
of adding a parameter — the handler signature stays as it was and the
evidence does not shift. When a parameter must stay out of the evidence,
project `invocation.args` in the interceptor before summarizing (e.g.
`summarizeArguments(invocation.args.slice(0, -1))`) rather than relying on
the default capture.

### Naming audit actions

Audit action names use the dotted lowercase `<resource>.<verb>` grammar —
`incident.create`, `roles.replace` — one resource, one verb, no source
prefix. Spans add theirs in front (`relay.incident.create` is the span for
the `incident.create` action), and metric keys follow the same dotted
lowercase rule ([Telemetry](telemetry.md)). Match the verb to the intent of
the call (`create`/`update`/`replace`/`delete`/…), not to the handler's
method name, so records from different surfaces read the same.

## 8. Resilience policies (`@ndigo/resilience`)

```ts
import { retry, circuitBreaker, RetryMethodInterceptor, CircuitBreakerMethodInterceptor } from '@ndigo/resilience';
import { fixedBackoff, exponentialBackoff } from '@ndigo/resilience';

class PushAPI {
    @retry({ attempts: 3, backoff: exponentialBackoff({ initialMs: 100, factor: 2, maxMs: 2_000 }) })
    @circuitBreaker({ failureThreshold: 5, resetMs: 10_000 })
    push(payload: Payload): Promise<void> {}
}
```

- **Retry** re-invokes `next` on failure up to `attempts` (default 3),
  awaiting the configured backoff between attempts, and re-throws the final
  error. `retryable(error)` restricts which errors are retried —
  **idempotency is the caller's contract**; a non-idempotent call must pass a
  restrictive predicate. The default predicate retries every error _except_
  `CircuitOpenError`, so retry backoff never beats an open circuit. Default
  backoff is no delay (`fixedBackoff(0)`); backoffs are plain functions so
  tests inject deterministic delays.
- **Circuit breaker** keeps per-(entry, method) state: `failureThreshold`
  consecutive failures open the circuit (calls fail fast with
  `CircuitOpenError`); after `resetMs` the next call becomes a single probe —
  success closes it, failure re-opens it with a fresh window.
- Compose **circuit outside retry** (the registration order above): the
  circuit counts one failure per chain pass, not per retry attempt.

Both policies validate their spec through `validate`, so `attempts: 0` or
`resetMs: NaN` fails while the plan is compiled — at startup, not on the first
call. Both also declare `AdviceOrder.Resilience`, so composing them needs no
numbers: register the circuit first and it wraps retry.

### Verified boundaries

- The interceptors live in the **exception path**. `HTTP.request` never
  throws — transport failures resolve as `ResponseError` _values_ — so
  retry/circuit breaker see only errors callers actually throw. The real
  service-layer throw is response-schema validation (`IllegalStateError`);
  transport-level retry (status codes, `Retry-After`) already exists in
  `@ndigo/http` and layers underneath.
- **Stream calls** (`stream: true`) return their generator at call time —
  iteration failures are outside call-level advice. Retry a stream's
  _establishment_ only.
- Service clients are function-shaped targets, so they are advised through the
  `Proxy` fallback: their advice does not cover self-invocation.

### Rules carry interceptor instances

A rule holds a live instance (`use: new CircuitBreakerMethodInterceptor()`), and
the circuit breaker keeps its state on that instance (`#cells`, a `WeakMap`
keyed by target type). A rules array declared at module scope is therefore
shared by every advised object that uses it: one open circuit fails fast for
unrelated clients, and a test inherits the previous test's state.

Build rules per advised object (a factory), not once at module scope:

```ts
import { hasAnnotation, interceptMethods } from '@ndigo/advice';
import { circuitBreaker, CircuitBreakerMethodInterceptor, retry, RetryMethodInterceptor } from '@ndigo/resilience';

const resilienceRules = () => [
    { when: hasAnnotation(circuitBreaker), use: new CircuitBreakerMethodInterceptor() },
    { when: hasAnnotation(retry), use: new RetryMethodInterceptor() },
];

const api = interceptMethods(serviceClient(IslandPushAPI, new HTTP()), resilienceRules());
```

A registry populated once at module scope has the same hazard: the registry
holds the instances. Share rules for stateless interceptors; give stateful ones
an instance per advised object.

### Policy is static

`RetryMethodInterceptor` takes no options, and `CircuitBreakerMethodInterceptor`
takes only `{ now }` (a clock for tests). Attempts, threshold, and reset are
annotation arguments fixed when the class is defined:

```ts
class PushAPI {
    @retry({ attempts: 3 })
    @circuitBreaker({ failureThreshold: 5, resetMs: 10_000 })
    push(payload: Payload): Promise<void> {}
}
```

They cannot be read from the application context or typed configuration at
runtime. To vary policy per environment, resolve the numbers when the module
loads (from environment properties into constants) or register different
advised classes per profile; a running interceptor cannot be reconfigured.

## 9. Advice that used to wrap

`@cached`, `@traced`, `@counted`, and `@transactional` used to replace the
method they decorated. They now declare, and an interceptor runs them:

| Annotation       | Interceptor                      | Note                                                                                                              |
| ---------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `@cached`        | `CachedMethodInterceptor`        | Single-flight; needs a `cacheManager` on the instance, else it calls through                                      |
| `@traced`        | `TracedMethodInterceptor`        | Stays synchronous — opens a span and returns the method's own result                                              |
| `@counted`       | `CountedMethodInterceptor`       | Stays synchronous — records, then runs the method                                                                 |
| `@transactional` | `TransactionalMethodInterceptor` | Joins an open boundary instead of nesting, because both transaction managers reject an already-active transaction |

A plain `new Service()` with any of them is inert. That is the point: the
declaration and the runtime are separable, so a unit test can construct the
class without a container and a production bootstrap can advise it. The rule
each one needs is a two-liner — `{ when: hasAnnotation(tracedSpan), use: new
TracedMethodInterceptor() }` and so on; §6 lists the bands they occupy.

`@transactional` is the one whose semantics change beyond registration: a
transactional method that calls another transactional method **joins** the open
boundary. Both transaction managers reject an already-active transaction, so
nesting would have thrown where the caller expected a working composite
operation.

## 10. What advice is not

| Not provided                                                 | Reason                                                                     |
| ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Property/field traps, constructor interception               | Explicit non-goals                                                         |
| AspectJ pointcuts, introductions, `@Primary`-style selection | Not applicable to the metadata contract                                    |
| Transport-level retry / status classification                | Lives in `@ndigo/http`; the layers compose                                 |
| A string pointcut language                                   | A matcher is a predicate over a descriptor — code, checked by the compiler |

## See also

- Declaration: the factories are re-exported by `@ndigo/advice`; the storage
  primitives and the full handle API live in `@ndigo/core`
  (`methodAnnotation`, `classAnnotation`, `fieldAnnotation`, `dualAnnotation`, `annotationOf`)
- Execution: `@ndigo/advice`
- Resilience: `@ndigo/resilience`
- The model in full: [Annotation, advice, and member transformers](../architecture/annotation-and-transformer-model.md)
- Demo gates: [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) (audit, caching), `packages/ndigo-service` (`service-client-resilience.spec.ts`)
