# AD-120: Signals declarations are metadata-backed; execution stays a transformer

**Date:** 2026-11-28
**Status:** Accepted
**See also:** AD-109 (annotation/advice model), AD-110 (annotation execution runtime — its signals open item is resolved here), AD-118 (annotation declaration primitives)
**Refs:** #842; follow-up to #837/#838

---

## Context

The four signals decorators — `@signal` (field), `@computed` (getter),
`@effect` (method), `@reactive` (class) — are the only decorators outside the
annotation model: 73 of 77 names are annotations; these four are transformers.
AD-110 classified them that way because their execution needs per-instance
state, while `Symbol.metadata` is per class:

- `@signal` must capture each instance's initial value;
- `@computed` must return a per-instance memoizing getter;
- `@effect` must run at construction and be disposed at teardown;
- `@reactive` must install accessors after `super()` and before subclass
  initializers, which only a construction wrapper can do.

That classification stands. Re-evaluating the shape surfaced three problems
and one open item:

1. `@reactive` returned an anonymous subclass, so `instance.constructor.name`
   and the class `.name` became `''` — the package's own pending diagnostic
   printed `instance of  but was never activated`, and any name-based label
   (inspect, logs) degraded.
2. Because `@reactive` swaps the class value, decorator order matters: a class
   decorator applied before it captures the undecorated class.
   `@tagMapping` _defines the custom element_, so the flagship "reactive custom
   element" composition could register the unactivated class.
3. Applying `@reactive` twice silently double-wrapped construction.
4. AD-110's open item: the **declaration** half (which members are reactive)
   was not on the metadata record, so tooling could not discover reactive
   members — or detect a missing `@reactive` — without importing
   `@ndigo/signals`. It asked for a field/accessor annotation primitive;
   `fieldAnnotation` arrived with AD-118.

## Decision

### D-1 — The declaration is metadata

Each decorator records what it declares, through the core primitives:

| Key                         | Written by  | Factory                              |
| :-------------------------- | :---------- | :----------------------------------- |
| `signals:signal:<field>`    | `@signal`   | `fieldAnnotation`                    |
| `signals:computed:<getter>` | `@computed` | `annotationHandle` + `writeMetadata` |
| `signals:effect:<method>`   | `@effect`   | `methodAnnotation`                   |
| `signals:reactive`          | `@reactive` | `classAnnotation`                    |

The values are `true`: the declaration says _that_ a member is reactive, never
what its current value is. All four pass `{ advised: false }` — a scanner
consumes them, not a method-advice rule. `@computed` writes through
`writeMetadata` because getter contexts have no annotation factory; adding a
getter/accessor primitive is deferred until accessor annotations multiply.

Because the compiler attaches a class's metadata record to the decorator's
_return value_, the keys survive `@reactive`'s wrapper: they are readable from
the class and its instances (the record also inherits the base class's record).
No per-instance value enters the record — those stay in the pending slot and
the post-construction `WeakMap` registries.

### D-2 — Execution is unchanged

The four remain transformers. `@signal` still returns an initializer,
`@effect` still queues through `addInitializer`, `@reactive` still drains the
`Symbol.for('ndigo.signals.pending')` slot and installs accessors/effects.
No processor-based activation is introduced: the primary use is standalone
objects and web components, where no container processor runs, and a second
activation path would duplicate the lifecycle.

### D-3 — Identity and guards

`@reactive` preserves the declared class name on the returned subclass and
marks that subclass with an own `Symbol.for('ndigo.signals.reactive')` marker;
a second application on the same class throws `IllegalStateError`. The marker
is an _own_ property, so a subclass may still carry its own `@reactive` —
matching the documented "each class that declares reactive members activates
itself" rule.

### D-4 — Decorator order is part of the contract

`@reactive` must be the innermost class decorator (written closest to the
class): it runs first, and every outer class decorator receives the activated
subclass. The rule is documented in the decorator TSDoc, the package README,
and the signals guide, and pinned by a composition test.

## Consequences

**Behaviour changes consumers must handle**

- Applying `@reactive` twice to one class now throws instead of double-wrapping.
- `@reactive`-decorated classes keep their `name`; code that observed the
  previous anonymous wrapper (nothing in-tree) sees the declared name.

**New capabilities**

- Tooling can enumerate reactive members (`signals:*` keys) and detect a class
  that declares them without `@reactive` — statically, without importing the
  package. The runtime `getSignal` diagnostic remains for instances whose
  members were declared on a subclass of a `@reactive` class.
- The metadata keys are a documented contract (`<namespace>:<name>[:<member>]`);
  no new public exports are added by this decision.

**What stays the same**

- Every decorator name and signature, the pending-slot handoff, effect
  disposal, and the `getSignal` read path.

## Revisit trigger

- If accessor annotations multiply, add a getter/accessor primitive to core and
  migrate `@computed` off `writeMetadata`.
- If signals are used on container-managed classes, or a consumer needs live
  activation rather than declarations, evaluate processor-based activation as
  a second path beside `@reactive` rather than replacing it.
