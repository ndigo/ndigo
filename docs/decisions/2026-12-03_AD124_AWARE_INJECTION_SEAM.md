# AD-124: aware-injection seam — declared bindings instead of a cross-package locator

**Date:** 2026-12-03
**Status:** Accepted (the seam contract landed with wave 1 — locks, rate-limit, http — and wave 2 completed the migration: platform-node, orm, cache, management, auth-server; the string bindings and their suppressions are gone)
**See also:** AD-45 (architectural lint rules — the `no-string-token-lookup` suppressions this removes), AD-118 (annotation declaration primitives — the marker declares through `classAnnotation`), AD-119 (annotation key space)
**Refs:** #941, #934, #926

---

## Context

`ApplicationContextAwareProcessor`
(`packages/ndigo-context/src/application-context-aware-processor.ts`) injects
context resources into entries before their initialization callbacks. It
dispatches three groups:

1. **Context-local aware contracts** (environment, resource loader, event
   emitter, content source, message source, application context, logger) —
   injected unconditionally; the contracts live in or beside context.
2. **Typed-token bindings** for `@ndigo/locks` (`LOCK_DRIVER`),
   `@ndigo/rate-limit` (`RATE_LIMITER`), and `@ndigo/http` (`HTTP_CLIENT`) —
   matched through `like*Aware` guards **imported from the owning packages**.
3. **String-token bindings** for `dataSource` (`@ndigo/orm`), `cacheManager`
   (`@ndigo/cache`), `conversionService` and `socketSessionRegistry`
   (`@ndigo/platform-node`), `metricAggregator` and `healthRegistry`
   (`@ndigo/management`), and `authServer`, `passwordEncoder`, `sessionStore`,
   `userStore` (`@ndigo/auth-server`) — matched by duck-typed `set…` presence
   and resolved through **string literals**, each carrying a
   `no-string-token-lookup` suppression.

Three problems compound:

- **Layer inversion.** Context — a foundation package — depends on three
  sibling packages (`@ndigo/http`, `@ndigo/locks`, `@ndigo/rate-limit`) purely
  to dispatch their aware contracts, and encodes the names of five more
  packages' tokens as strings. The foundation reaches up the dependency graph.
- **Silent rename hazard.** The string lookups are not compile-checked:
  renaming a token (e.g. `'sessionStore'` → `'sessions'`) silently disables
  injection for every aware consumer; nothing fails until a runtime
  `hasValue` misses. The ten suppressions exist precisely because context
  names tokens it does not own.
- **Ownership drift.** A new resource (the next `@ndigo/x` with an aware
  contract) grows the hard-coded block in context again — the pattern that
  produced the current 13 bindings.

Every string token already has a typed `ContextToken` in its owning package
(`DATA_SOURCE` in `@ndigo/orm`, `CACHE_MANAGER` in `@ndigo/cache`,
`CONVERSION_SERVICE`/`SOCKET_SESSION_REGISTRY` in `@ndigo/platform-node`,
`METRIC_AGGREGATOR`/`HEALTH_REGISTRY` in `@ndigo/management`, and the four
auth tokens in `@ndigo/auth-server`), and every owner exports an
`As*Aware` mixin beside its `like*Aware` guard — the mixin is the documented
contract consumers extend.

## Decision

### D-1 — The seam is a declared binding on the aware base, not a registry

Context owns one new annotation primitive and one read:

```ts
// @ndigo/context — contract-only, no owner imports
export const awareInjectionSpec = classAnnotation<AwareInjectionBinding>('aware:injection');

export interface AwareInjectionBinding {
    /** The owning package's typed token; the injected value. */
    readonly token: ContextToken<unknown>;
    /** The aware contract's setter name (e.g. `setLockDriver`). */
    readonly setter: string;
}
```

An owning package declares the binding **on its mixin's produced class** —
a named class declaration inside the mixin factory carries the decorator
(TS decorators do not apply to class expressions, so the factory moves its
`class extends superclass` into a named declaration):

```ts
// @ndigo/locks — mixin factory
export const AsLockDriverAware = <T extends Constructable>(superclass: T): Constructable<LockDriverAware> & T => {
    @awareInjection({ token: LOCK_DRIVER, setter: 'setLockDriver' })
    class LockDriverAwareMixin extends superclass implements LockDriverAware {
        /* unchanged mixin body */
    }
    return LockDriverAwareMixin;
};
```

`ApplicationContextAwareProcessor` keeps its context-local dispatch
unchanged, then reads the marker from the value's prototype chain (the same
instance-walking read every annotation handle performs) and dispatches
generically:

```ts
const binding = awareInjectionSpec.of(value);
if (binding !== undefined && applicationContext.hasValue(binding.token)) {
    (value as Record<string, (v: unknown) => void>)[binding.setter]?.(applicationContext.getValue(binding.token));
}
```

The hasValue gate and the injected value are exactly today's semantics; the
dispatch is data-driven.

### D-2 — Why declared bindings and not the two registration shapes

- **`@entry`/configuration contributions** (`context.registerAwareInjection(…)`
  from an owner's auto-configuration) were rejected on timing: sources
  materialize eagerly in registration order, capability wiring places owner
  configurations in **user position** (after user services), and an
  `@entry`-declared service created before its owner's configuration would
  silently miss injection that today's hard-coded processor performs. The
  declared binding has no registration instant to get wrong.
- **A module-level static registry** (owners self-register at import time)
  was rejected on doctrine: it introduces mutable module state with import
  side effects as the load-bearing mechanism, and it fails tree-shaking
  analysis (knip/oxlint) for consumers that import the package for other
  reasons. The marker rides the artifact the consumer already extends.

### D-3 — Compile-time token safety

The binding references the owner's **typed `ContextToken`** in the owner's
own module — the same symbol the owner's `@entry(token)` binding uses.
Renaming the token fails the owner's build (both references), so injection
can no longer be disabled silently. All ten `no-string-token-lookup`
suppressions in the processor are deleted with the string block.

### D-4 — Narrowing: the mixin is the contract

Today's `like*Aware` guards match any object with the setter shape, and the
ten string bindings match bare `set…` presence. Under the seam, matching is
marker presence — an implementation that does not extend the owner's
`As*Aware` mixin is no longer auto-injected. This narrows a hypothetical
duck-typed surface: every owning package already exports and documents the
mixin as the contract (capability wiring applies the mixins), and no
application in the repo implements an aware setter outside a mixin. The
narrowing is stated in the owners' aware-contract docs, and a consumer that
cannot extend the mixin keeps constructor or property injection.

### D-5 — Migration order

Wave 1 — the three typed-token owners (context sheds its sibling deps):

1. `@ndigo/locks` — marker on `AsLockDriverAware`; delete the
   `likeLockDriverAware`/`LOCK_DRIVER` import and block.
2. `@ndigo/rate-limit` — marker on `AsRateLimiterAware`; same.
3. `@ndigo/http` — marker on `AsHTTPAware`; same. Context's `package.json`
   drops `@ndigo/locks`, `@ndigo/rate-limit`, `@ndigo/http` (acceptance:
   context no longer imports them).

Wave 2 — the ten string bindings (the suppressions die):

4. `@ndigo/platform-node` — `CONVERSION_SERVICE`, `SOCKET_SESSION_REGISTRY`.
5. `@ndigo/orm` — `DATA_SOURCE`.
6. `@ndigo/cache` — `CACHE_MANAGER`.
7. `@ndigo/management` — `METRIC_AGGREGATOR`, `HEALTH_REGISTRY`.
8. `@ndigo/auth-server` — `AUTH_SERVER`, `PASSWORD_ENCODER`, `SESSION_STORE`,
   `USER_STORE`.

**Migration outcome (2026-12-03):** wave 2 found that three of the ten
string bindings were **dead** — `conversionService`, `metricAggregator`, and
`healthRegistry` had no implementation of their setters anywhere in the
workspace (no mixin, no app, no test), so their processor blocks were deleted
outright rather than migrated. The other seven carried markers on their
existing mixins; the processor's string block is gone and all ten
`no-string-token-lookup` suppressions with it. Each step is independent and
green: the processor dispatches both marked and (until that step's marker
lands) hard-coded bindings, so the waves can land in separate PRs. The
context-local group (environment, resource loader, event emitter, content/
message source, application context, logger) stays built-in — those contracts
are context's own and dispatch unconditionally.

### D-6 — Verification per step

- The aware-injection integration tests (context + owning packages) pass
  without behavior change for mixin-based consumers.
- The `no-string-token-lookup` suppressions shrink monotonically; wave 2's
  last step deletes the rule exceptions.
- `@ndigo/context`'s dependency list shrinks monotonically (wave 1 removes
  three siblings).

## Consequences

- **+** Token renames fail at compile time in the owning package.
- **+** Context loses three sibling dependencies and ten lint suppressions;
  the foundation no longer names higher-level packages.
- **+** A new resource package ships its own binding with the mixin — no
  context edit — so the locator does not regrow.
- **−** Duck-typed aware implementations without the owner mixin lose
  auto-injection (documented narrowing; the mixins are the contract).
- **−** Two artifacts per binding (the mixin carries the marker) — one line
  each, colocated.
- **−** The marker read walks the prototype chain per entry (nanosecond-scale;
  the seven built-in checks already do equivalent work).

## Revisit trigger

If a consumer legitimately cannot extend the owner's mixin (a plain-object
contract from outside the workspace, a decorator-free codegen surface), the
binding grows an object-level variant (`Object.defineProperty(value,
Symbol.metadata, …)` bridge) or the contract widens back to `like*` guards
carried in the marker — decided when a real case exists, not before.
