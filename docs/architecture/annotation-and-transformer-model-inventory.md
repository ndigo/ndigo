# Annotation, Advice & Transformer — Decorator Inventory

Internal reference for maintainers. This is the full mechanism classification
for every decorator in the tree; the published
[Annotation, Advice & Transformer](./annotation-and-transformer-model.md) page
keeps representative examples. The consumption seams, executor internals, and
naming rules are in
[annotation-and-transformer-model-design-notes.md](./annotation-and-transformer-model-design-notes.md).
This file is not published as a concept page.

Counting basis: **77 exported decorator names** (aliases counted separately —
`@publicMapping`/`@privateMapping` against `@routeMapping`,
`@singletonScope` against `@scope`). Classification verified against the
source on 2026-11-28; the declaration state is enforced by
`internal/no-hand-rolled-annotations` (see the annotation-declaration
decision record).

## Annotations — 73

A decorator that writes a value into the class's `Symbol.metadata` record and
returns the target unchanged. Sixteen declare directly on a primitive
factory; the rest are thin wrappers over one (normalization, validation, or
an enumerability initializer stays in the wrapper).

| Package                    | Names                                                                                                                                                                                                                                                                                                                                               | Declaration                                                |
| :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------- |
| `@ndigo/core`              | `@sharedDependency`, `@whenBrowser`, `@whenNode`, `@whenProperty`, `@whenMissingEntry` (class); `@whenProfile` (class or method)                                                                                                                                                                                                                    | `classAnnotation` / `dualAnnotation`                       |
| `@ndigo/flags`             | `@whenFeature` (class or method)                                                                                                                                                                                                                                                                                                                    | `dualAnnotation`                                           |
| `@ndigo/factory`           | `@scope`, `@singletonScope`, `@prototypeScope`, `@hashScope`, `@refreshScope` (class); `@preInit`, `@postInit`, `@preDestroy` (method)                                                                                                                                                                                                              | `classAnnotation` / `methodAnnotation`                     |
| `@ndigo/context`           | `@configuration`, `@environment`, `@propertySource` (class); `@entry` (method + enumerability initializer); `@property`, `@defaultValue`, `@nestedConfig` (field)                                                                                                                                                                                   | `classAnnotation` / `methodAnnotation` / `fieldAnnotation` |
| `@ndigo/boot`              | `@configurationProperties` (class — writes marker, prefix, relaxed, and schema keys)                                                                                                                                                                                                                                                                | `classAnnotation`                                          |
| `@ndigo/dispatcher`        | `@routeMapping`, `@publicMapping`, `@privateMapping`, `@requestMapping` (class or method + initializer); `@getMapping`, `@postMapping`, `@putMapping`, `@deleteMapping`, `@patchMapping`, `@queryMapping` (method + initializer via delegation); `@socketMapping`, `@stompMapping`, `@toolMapping`, `@parameters`, `@errorHandler`, `@errorMapping` | `dualAnnotation` / `methodAnnotation` / `classAnnotation`  |
| `@ndigo/openapi`           | `@apiDocs` (method)                                                                                                                                                                                                                                                                                                                                 | `methodAnnotation`                                         |
| `@ndigo/orm`               | `@entity` (class — writes marker + name); `@prePersist`, `@postLoad`, `@preUpdate`, `@postRemove` (method); `@column`, `@primaryColumn`, `@generatedColumn`, `@oneToMany`, `@manyToOne`, `@manyToMany`, `@oneToOne` (field — accumulate)                                                                                                            | `classAnnotation` / `methodAnnotation` / `appendMetadata`  |
| `@ndigo/auth-core`         | `@authenticated` (class or method); `@authorized`, `@authorizedScopes` (class or method — accumulate)                                                                                                                                                                                                                                               | `dualAnnotation` / `appendMetadata`                        |
| `@ndigo/service`           | `@service` (class); `@getCall`, `@postCall`, `@putCall`, `@deleteCall`, `@patchCall`, `@queryCall` (method — merge one map)                                                                                                                                                                                                                         | `classAnnotation` / `methodAnnotation`                     |
| `@ndigo/scheduler`         | `@scheduled` (method — prefix key, see D-8)                                                                                                                                                                                                                                                                                                         | `writeMetadata`                                            |
| `@ndigo/jobs`              | `@jobHandler` (method — prefix key, see D-8)                                                                                                                                                                                                                                                                                                        | `writeMetadata`                                            |
| `@ndigo/resilience`        | `@retry`, `@circuitBreaker` (method)                                                                                                                                                                                                                                                                                                                | `methodAnnotation`                                         |
| `@ndigo/cache`             | `@cached` (method)                                                                                                                                                                                                                                                                                                                                  | `methodAnnotation`                                         |
| `@ndigo/telemetry`         | `@traced`, `@counted` (method)                                                                                                                                                                                                                                                                                                                      | `methodAnnotation`                                         |
| `@ndigo/platform-node`     | `@rateLimit` (class or method)                                                                                                                                                                                                                                                                                                                      | `dualAnnotation`                                           |
| `@ndigo/view-webcomponent` | `@ViewMapping`, `@TagMapping` (class; `@TagMapping` also defines the custom element — a definition-time side effect, not advice)                                                                                                                                                                                                                    | `classAnnotation`                                          |

## Declaration + advice

The decorator itself is declaration-only; the capability pairs it with advice
that ships in the same package.

| Package             | Declarations                | Shipped advice                                  | Pipeline |
| :------------------ | :-------------------------- | :---------------------------------------------- | :------- |
| `@ndigo/resilience` | `@retry`, `@circuitBreaker` | `RetryInterceptor`, `CircuitBreakerInterceptor` | Method   |
| `@ndigo/cache`      | `@cached`                   | `CachedInterceptor`                             | Method   |
| `@ndigo/telemetry`  | `@traced`, `@counted`       | `TracedInterceptor`, `CountedInterceptor`       | Method   |
| `@ndigo/orm`        | `@transactional`            | `TransactionalInterceptor`                      | Method   |
| (application)       | any `methodAnnotation`      | any `MethodInterceptor`                         | Method   |

A declaration-only policy becomes advice the moment a rule selects it. The
table classifies the shipped capability; the pairing is application code.

`TracedInterceptor` and `CountedInterceptor` stay synchronous on purpose:
marking them `async` would make every advised method return a promise the type
system cannot see. `TransactionalInterceptor` joins an open boundary instead of
nesting, because both transaction managers reject an already-active transaction.

## Member transformer — 3, class transformer — 1

| Package          | Decorator   | Kind               | Why the replacement stays at definition time                             |
| :--------------- | :---------- | :----------------- | :----------------------------------------------------------------------- |
| `@ndigo/signals` | `@signal`   | member transformer | Returns a field initializer that stashes the per-instance initial value  |
| `@ndigo/signals` | `@computed` | member transformer | Returns a memoizing getter per instance                                  |
| `@ndigo/signals` | `@effect`   | member transformer | Queues the bound method for `@reactive`                                  |
| `@ndigo/signals` | `@reactive` | class transformer  | Returns a subclass that rewrites accessors before field initializers run |

None of the four writes `Symbol.metadata`: the values they need are per
instance, and the record is per class — the execution runtime's decision on
the signals construction handoff. The handoff lives on the instance under
the registered `Symbol.for('ndigo.signals.pending')`, non-enumerable and
drained by `@reactive`; post-construction registries are invisible
`WeakMap`s.

## Not decorators

- **`@validatedBy`** (`@ndigo/dispatcher`) — a parameter-extractor factory: it
  attaches a schema to an extractor and returns it. It decorates nothing and
  writes no metadata. An earlier revision of this file listed it as a
  declaration-only decorator.

## Notes

- **Every annotation is consumed by exactly one seam.** A **processor** runs
  per instance as the container creates it; a **lifecycle** component scans
  the whole graph on refresh. The design notes list which capability uses
  which, and why the choice is forced.
- **`@rateLimit`** is declaration-only with two consumers: the platform HTTP
  pipeline for request limits and method advice for call limits. One
  declaration, two pipelines.
- **`@errorHandler`** is declaration-only but its decorator is also a utility
  object (`errorHandler.has(...)`). The metadata is the contract; the helper
  methods are convenience.
- **`@ViewMapping` / `@TagMapping`** are PascalCase today, and STYLE_GUIDE
  §3.17 records no exception for them. The JSDoc in the package already says
  `@tagMapping` in places. Tracked as a separate rename.
- **Prefix keys** — `schedule:<method>` and `jobs:handler:<method>` have no
  annotation-name segment and cannot be annotation handles; renaming them to
  three-segment keys would feed advice's unadvised-annotation classifier a
  false positive (the annotation-declaration decision records this as the
  documented grammar exception). They write through `writeMetadata` until
  that classifier distinguishes annotation consumers.
- **Key grammar** — `<namespace>:<name>[:<member>]`, enforced by the
  primitives. The namespace names the declaring **concern/capability**
  (`resilience:`, `route:`, `orm:`, `config:`), not necessarily the package.
