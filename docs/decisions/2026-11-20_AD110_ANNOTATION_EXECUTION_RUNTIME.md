# AD-110: Annotations declare, the context executes — `@ndigo/advice`

**Date:** 2026-11-20
**Status:** Accepted
**Supersedes:** [AD-42](2026-10-03_AD42_METHOD_INTERCEPTION.md) (method interception on `Proxy` — `@ndigo/proxy`), D-6 of [AD-43](2026-10-04_AD43_RETRY_AND_CIRCUIT_BREAKER.md)
**See also:** AD-109 (annotation and advice model)

## Context

AD-42 introduced `@ndigo/proxy`: annotations wrote `Symbol.metadata`, a
`matches` method on each interceptor chose its methods, and one `Proxy` per
advised entry ran the chain. Three problems surfaced in use.

1. **Selection lived in the interceptor.** `matches` ran once per method per
   interceptor, and every interceptor re-implemented "does this method carry my
   annotation". Two features could not express "advise the same method in this
   order" without one of them knowing about the other.
2. **Proxy identity was observable.** An advised entry was a different object
   from the one the factory constructed, so `===`, `WeakMap` keys, and
   `instanceof` all behaved differently — and `this.sibling()` bypassed
   advice, because the proxy was never the receiver. `@cached` had already
   diverged from `@proxy` for exactly this reason: it wrapped the prototype
   method so self-invocation stayed cached.
3. **`@ndigo/proxy` named its mechanism, not its purpose**, and four
   decorators (`@cached`, `@traced`, `@counted`, `@transactional`) still
   wrapped methods inline instead of declaring, so the framework had two
   parallel models for the same thing.

## Decision

Split the declaration layer from the execution layer, and give the execution
layer a name that says what it does: **`@ndigo/advice`** replaces
`@ndigo/proxy` outright (D-1).

| #    | Decision                                                                                                                                                           | Rationale                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | `@ndigo/advice` replaces `@ndigo/proxy`; no alias, no deprecation window                                                                                           | Pre-1.0 break. A shim would keep the mechanism-named package alive and hide the contract change from consumers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D-2  | Annotations live in `@ndigo/core` (`AnnotationKey`, `methodAnnotation`, `classAnnotation`, `annotationOf`)                                                         | Core already owned `getSymbolMetadata` and `Matchable`, and every metadata-writing package already depended on it. One grammar — `<namespace>:<name>[:<member>]`, namespace naming the _declaring_ package.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D-3  | Selection moves from the interceptor to the rule: `MethodInterceptorRule { when?: Matchable<MethodDescriptor>; use: MethodInterceptor; order?: number }`           | `MethodInterceptor.matches` is gone. A feature says _what_ runs; a rule says _where_. Two features can advise one method without either knowing about the other.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| D-4  | `MethodInterceptor` gains `validate?(method: MethodDescriptor): void`, called once at plan compile                                                                 | Preserves AD-42's fail-loud-at-weave-time property for `@retry`/`@circuitBreaker` specs without reintroducing `matches`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| D-5  | Shadow weaving is the default strategy: one non-enumerable own property per advised method on the instance                                                         | Preserves identity, advises self-invocation, and keeps `#private` access because the instance is always the receiver. Supersedes [AD-42](2026-10-03_AD42_METHOD_INTERCEPTION.md) D-6.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D-6  | `Proxy` remains as the documented fallback for function targets, frozen/sealed/non-extensible instances, and own non-configurable members                          | Those targets cannot accept own properties. The fallback is opt-in by circumstance, not by choice, and each capability documents the boundary: identity is not preserved and self-invocation bypasses advice.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| D-7  | One processor per stage. Features contribute rules to a `MethodInterceptorRegistry`; only the framework registers `interception(...)`                              | Removes the "register exactly one `interception(...)` processor" failure mode that AD-42's design created.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| D-8  | The standalone path is first class: `interceptMethods(instance, rules)` and `createIntercepted(Ctor, rules, ...)` run the same plan compiler as the container path | Service clients, hand-built objects, and tests need the runtime without the container. The context is an adapter, not the only runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D-9  | Ordering uses rule-level `order` merged with `AdviceOrder` bands, sorted stably                                                                                    | Independently authored rules interleave predictably instead of guessing numbers relative to each other.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D-10 | `@cached`, `@traced`, `@counted`, `@transactional` become annotations plus interceptors                                                                            | One model for every capability. A plain `new Service()` is inert and documented as such. `TracedInterceptor` and `CountedInterceptor` stay synchronous — `async` would make every advised method return a promise the type system cannot see.                                                                                                                                                                                                                                                                                                                                                                                    |
| D-11 | `@transactional` nesting joins rather than nests                                                                                                                   | Both transaction managers reject an already-active transaction. The interceptor tracks open boundaries per manager, so an inner transactional call shares the outer boundary and the outer decides commit or rollback.                                                                                                                                                                                                                                                                                                                                                                                                           |
| D-12 | A startup diagnostic reports annotated methods that no rule claims, once per class                                                                                 | Without it, a missing registration is invisible until someone notices absent traces. Once per class, never per call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D-13 | An advice wrapper is introspectively transparent: `length`, `name`, and `toString()` read the declared method                                                      | Framework code resolves `@parameters` names from the function source. A variadic wrapper silently breaks argument binding on any advised handler, and the failure surfaces far from its cause — at startup, as "parameter not found".                                                                                                                                                                                                                                                                                                                                                                                            |
| D-14 | An unordered rule lands in `AdviceOrder.Application`; a rule's `order` wins, then the interceptor's, then the default — **refines AD-109 D7**                      | A default of `0` would put an unordered rule outside observability, turning one span per call into one span per retry attempt, and an unbanded retry would land inside the transaction band and retry within one boundary. Both fail silently. AD-109 D7 puts order on the rule because "an interceptor's position depends on what it is composed with"; that holds for _position_, and the rule-level `order` still decides it. What a capability knows is its _natural band_ — a retry always belongs outside a transaction — so declaring that on the interceptor makes the safe arrangement the default an application gets. |
| D-15 | `MethodDescriptor.annotation` falls back to the class-level declaration                                                                                            | AD-109 says a blanket annotation on a class covers every method, and `@authenticated` is already read that way by the route guards. Without the fallback, a matcher and the interceptor it selects for disagree about the effective value.                                                                                                                                                                                                                                                                                                                                                                                       |
| D-16 | The `@signal`/`@effect` construction handoff lives on the instance under a registered symbol, drained by `@reactive`                                               | The value is per instance and cannot cross in `Symbol.metadata`, which is per class. A module-level `WeakMap` works but hides framework state the instance cannot see; a non-enumerable, transient own property is inspectable, survives duplicate package loads via `Symbol.for`, and keeps the unactivated-`@signal` diagnostic intact. Post-construction registries stay `WeakMap`s — they are registries, not a handoff.                                                                                                                                                                                                     |

## Consequences

**Behaviour changes consumers must handle**

- `@cached`, `@traced`, `@counted`, and `@transactional` no longer do anything
  on their own. Every application that used them must register a rule.
  `@ndigo/boot`'s `processors(...)` and `@ndigo/test`'s `bootNodeApp` options
  are the two wiring points.
- A method advised by `@retry` or `@transactional` returns a promise even when
  its declared type is not one — the annotation is invisible to the type
  system. This was already true through the proxy; it is now true for
  self-invocation as well.
- Self-invocation is advised on objects. Code that relied on a nested call
  bypassing advice (for example, to avoid a second transaction) changes
  meaning. This is the trade for identity preservation and is the documented
  reason shadow weaving is the default.

**What stays the same**

- The annotation key grammar and the `Symbol.metadata` storage location.
- `next()` re-entrancy, so retry keeps working by re-entering the tail.
- Interceptor ordering semantics: lower runs closer to the caller, ties keep
  registration order.

**Open**

- ~~Qualified interceptor names across pipelines (`RetryInterceptor` exists in
  both `@ndigo/http` and `@ndigo/resilience`) are tracked separately.~~
  **Resolved (2026-12-08, #547):** every public interceptor is
  `<Concern><Pipeline>Interceptor` — `RetryHTTPInterceptor`,
  `RetryMethodInterceptor`, `CORSRouteHandlerInterceptor`; see
  [the migration guide](../migrations/2026-12-08_INTERCEPTOR_NAMES.md).
- `close`/`destroy` unification is a prerequisite for lifecycle annotations and
  lands before them; the annotation family is decided in
  [AD-111](2026-11-20_AD111_ANNOTATION_LIFECYCLE_HOOKS.md)
  (`@preInit`/`@postInit`/`@preDestroy`).
- **The signals declaration half is not on the metadata record.** The
  construction handoff no longer uses package-private WeakMaps: it lives on the
  instance under `Symbol.for('ndigo.signals.pending')`, non-enumerable and
  deleted once `@reactive` drains it (D-16). What remained of AD-109 D8 was the
  _declaration_ — recording which members are reactive in `Symbol.metadata` so a
  consumer can discover them without importing `@ndigo/signals`. **Resolved by
  [AD-120](2026-11-28_AD120_SIGNALS_DECLARATIONS.md):** the decorators now
  declare `signals:signal` / `signals:computed` / `signals:effect` /
  `signals:reactive`, while the per-instance _value_ stays out of the record.

## Refs

- `docs/architecture/annotation-and-transformer-model.md`
- `docs/decisions/2026-11-19_AD109_ANNOTATION_ADVICE_MODEL.md`
- `docs/guides/method-interception-and-resilience.md`
- `packages/ndigo-advice/src/{plan,shadow,proxy,weave,processor}.ts`
