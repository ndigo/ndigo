# AD-119: Annotation keys — grammar-complete, one fact per key, and an advised marker

**Date:** 2026-11-28
**Status:** Accepted
**See also:** [AD-118](2026-11-28_AD118_ANNOTATION_DECLARATION_PRIMITIVES.md) (annotation declaration primitives — D-8 superseded here), [AD-109](2026-11-19_AD109_ANNOTATION_ADVICE_MODEL.md) (annotation/advice model), [AD-110](2026-11-20_AD110_ANNOTATION_EXECUTION_RUNTIME.md) (annotation execution runtime)
**Refs:** #838 (this decision); plan `docs/plans/2026-11-28_ANNOTATION_KEY_SPACE.md`

---

## Context

AD-118 gave every annotation one write path (the core primitives) and one
read path (the handle). It left the **keys** untouched where renaming would
change stored metadata, and recorded two exceptions:

- **D-8 — two prefix keys.** `schedule:<method>` and `jobs:handler:<method>`
  have no annotation-name segment and could not be handles, because
  `annotatedMembers` in `@ndigo/advice` classified **any** three-segment key
  as an advice annotation: renaming them would make the startup diagnostic
  report scheduled and handler methods as "running unadvised".
- **Multi-key declarations.** `@configurationProperties` wrote four class
  keys, `@entity` two, `@property` two; `@*Call` wrote one class-level map.

The classifier conflates _member-scoped_ with _advised_, and the conflation
is a live false positive independent of the prefix keys: routes, config
properties, ORM columns, auth guards, and service clients all write
three-segment keys, so any application with the advice processor and an
unadvised controller is told its routes run unadvised. The scan also read
only the own record, so inherited member declarations were invisible to it —
the same enumeration gap AD-118 D-5 fixed elsewhere.

Ndigo is pre-1.0 and no external raw-key readers are known; in-tree readers
all ship in the same packages as the writers.

## Decision

### D-1 — Every key is grammar-complete

`<namespace>:<name>[:<member>]` holds for every annotation key, with no
prefix keys:

| Key                      | Before                                |
| :----------------------- | :------------------------------------ |
| `schedule:scheduled:<m>` | `schedule:<m>`                        |
| `jobs:handler:<m>`       | unchanged (already `<ns>:<name>:<m>`) |

`@scheduled` and `@jobHandler` declare through `methodAnnotation` and their
registries read `members` / `of`, which also means **inherited** scheduled
methods and job handlers now register on decorated subclasses (the same fix
routes and entries received in AD-118 D-5). The `schedule` rename is the
only stored-key break for scheduler consumers; `getScheduledSpec` and
`getJobHandlerMetadata` keep their signatures.

### D-2 — One declaration, one key

A decorator writes exactly one key; accumulation appends into that key.

| Decorator                  | Before                                                              | After                                             |
| :------------------------- | :------------------------------------------------------------------ | :------------------------------------------------ |
| `@configurationProperties` | `boot:configurationProperties` + `…Prefix` + `…Relaxed` + `…Schema` | one record `{ prefix?, relaxed?, schema? }`       |
| `@entity`                  | `orm:entity` (`true`) + `orm:entityName`                            | one record `{ name }`                             |
| `@property`                | `config:property:<field>` + `config:propertyType:<field>`           | one record `{ path, type? }`                      |
| `@getCall` (and siblings)  | `service:call` — one class-level map                                | `service:call:<method>` — one key per declaration |

The `@*Call` change is behavioural, not just cosmetic: a subclass that
declared a single call used to **replace** the inherited map, losing every
base call. Per-method keys give nearest-wins semantics per method, and
`getServiceCalls` keeps its `Record<string, ServiceCallConfig>` return by
walking the handle's `members`.

Deliberately **not** consolidated: ORM's `orm:primary` / `orm:generatedColumn`
index keys (each is one decorator's one fact; folding them into the
`orm:columns` entries would force copy-on-write array-entry rewrites for no
invariant gain), `config:defaultValue` / `config:nested` (one decorator, one
fact each), and the three auth keys (three independent facts with distinct
combine semantics).

### D-3 — The `advised` marker

Every factory accepts `AnnotationOptions { advised?: boolean }` (default
`true`) and registers its key with a sticky registry in core
(`annotation-registry.ts`): a duplicate declaration can only hide a warning,
never produce one.

- **Advised** (the default): a method-advice rule is expected to claim the
  annotation; the diagnostic warns when none does. Framework keys: `cache:cached`,
  `resilience:retry`, `resilience:circuit-breaker`, `telemetry:counted`,
  `telemetry:traced`, `orm:transactional` — and every application annotation.
- **`{ advised: false }`**: a scanner, guard, binder, or interceptor consumes
  the value and nothing should warn. Every framework declaration of that kind
  opts out at the declaration site — conditions and shared dependencies
  (core), feature flags, scope and lifecycle (factory), configuration
  (context/boot), routes, sockets, STOMP, tools, parameters, and error
  metadata (dispatcher), OpenAPI docs, the ORM entity surface, auth guards,
  the service client, schedules and job handlers, the platform rate limiter,
  and the web-component mappings.

`annotatedMembers` walks the class hierarchy (instances included) and
deduplicates; `unadvisedAnnotationWarning` reports only advised keys and
takes the member name from after the last colon. The registry lives in core
because the marker belongs to the declaration — advice must not hard-code a
namespace list, and third-party scanner annotations need the same opt-out.

## Consequences

**Behaviour changes consumers must handle**

- The keys in D-1/D-2 changed. Applications reading raw metadata keys must
  follow [the migration guide](../migrations/2026-11-28_ANNOTATION_KEY_SPACE.md);
  every supported read function keeps its signature.
- Inherited `@scheduled` and `@jobHandler` methods now register on decorated
  subclasses.
- The startup diagnostic no longer reports scanner-consumed annotations, and
  now reports inherited advice-claiming declarations (previously invisible).
- A `@*Call` subclass unions its calls with the ones it inherits instead of
  replacing them.

**What stays the same**

- Every decorator name and call signature.
- `getServiceCalls`, `getScheduledSpec`, `getJobHandlerMetadata`,
  `getEntityMetadata` (`entityName` field), `isConfigurationProperties`,
  `getConfigurationPropertiesPrefix`, and `getPropertyMetadata` (path string).

## Revisit trigger

If a class-level advice annotation becomes a real failure mode (the
diagnostic is member-scoped by design), extend the marker to class-level
reporting rather than reintroducing a key-shape heuristic.
