# AD-118: Every annotation declares through the primitives — one write path, one read path, one enforcement

**Date:** 2026-11-28
**Status:** Accepted — D-8 superseded by [AD-119](2026-11-28_AD119_ANNOTATION_KEY_SPACE.md) (the prefix keys became handles)
**See also:** AD-109 (annotation/advice model), AD-110 (annotation execution runtime), AD-111 (lifecycle hooks), AD-113 (public surface policy)
**Refs:** #837 (this decision); plan `docs/plans/2026-11-28_ANNOTATION_CONSISTENCY.md`

---

## Context

The annotation model (AD-109/AD-110) defines an annotation as a decorator
that writes `Symbol.metadata` and returns the target unchanged. By
inspection, 73 of the 77 exported decorator names were annotations — but only
16 declared through `methodAnnotation` / `classAnnotation`. The other 57
hand-rolled the same four problems differently in every package:

- **Writes.** 44 `context.metadata[...] =` assignment sites across 21 files —
  three incompatible write styles (direct assignment, `getSymbolMetadata`
  (which cannot write), `ensureSymbolMetadata`).
- **Reads.** 40 `getSymbolMetadata(...)` call sites against 11
  `annotationOf(...)` call sites — two read models, and the direct readers
  hand-rolled the member-vs-class key fallback per package.
- **Target guards.** 24 copies of the kind check with three message shapes
  and two error classes.
- **Missing primitives.** 10 field decorators and 10 class-or-method
  decorators had no primitive to declare through.

Two latent defects came with the drift: `storeResolvedParameters` wrote
through `getSymbolMetadata`, losing the write on any class without a metadata
record; and `Object.keys(getSymbolMetadata(...))` scans missed inherited
declarations on a decorated subclass (the record inherits, the key
enumeration does not).

## Decision

### D-1 — Four writer primitives plus one handle-only factory

`@ndigo/core` owns the full declaration surface:

| Factory                     | Writes                   | Decorator kind      |
| :-------------------------- | :----------------------- | :------------------ |
| `methodAnnotation<T>(name)` | `key:member`             | method              |
| `classAnnotation<T>(name)`  | `key`                    | class               |
| `fieldAnnotation<T>(name)`  | `key:field`              | field               |
| `dualAnnotation<T>(name)`   | `key` / `key:member`     | class **or** method |
| `annotationHandle<T>(name)` | — (read/imperative only) | —                   |

The factories stay kind-specific. Unioning the context types intersects them
into `never` and rejects the decorator at every use site.

### D-2 — The handle is the read/write contract

Every factory returns an `AnnotationHandle`: the decorator factory plus
`of` / `has` / `define` / `delete` / `members`. Readers use the handle
instead of raw `getSymbolMetadata` lookups; `annotationOf` remains the
free-function form. `members` walks the class hierarchy (nearest declaration
first) — replacing `Object.keys` scans, which see own keys only. `define`
creates the record when absent; `delete` removes the nearest own
declaration.

### D-3 — One write helper per shape, all in core

`appendMetadata` / `prependMetadata` (array accumulation, copy-on-write),
`writeMetadata` (single value — the one legitimate cross-kind case:
`@primaryColumn` captures a class-level fact from a field's context), and
`makeMethodDiscoverable` (the enumerability initializer shared by `@entry`,
`@errorMapping`, and the route family — previously three implementations).

### D-4 — All 73 annotations declare through the primitives

The 57 hand-rolled decorators become thin wrappers: normalization, empty-path
checks, and enumerability initializers stay in the wrapper; the write goes
through the handle. Decorator names, call signatures, and runtime semantics
are unchanged. The four `@ndigo/signals` transformers are not annotations and
are untouched (per-instance state cannot cross a per-class record — AD-110
D-16).

### D-5 — Inherited declarations resolve, everywhere

Reads walk the class hierarchy. A decorated subclass now resolves inherited
member declarations in enumeration (`members`, `MetadataScanner`) as it
already did for single-key reads. Applications gain the routes, schedules,
jobs, and handlers they inherited from base classes; previously those were
silent only when the subclass itself carried a decorator.

### D-6 — auth-core joins the layer graph at rank 2

`@ndigo/auth-core`'s decorators are part of the declaration surface, which
lives in core; converting them requires the `@ndigo/core` dependency, which
moves auth-core from rank 0 ("foundations: no framework imports") to rank 2
(`src/oxlint/_layers.ts`). `auth-client` and `auth-server` already pulled
core transitively, so no dependent rank changes. Rank 0 now means strictly
`log` / `ui` / `util`.

### D-7 — Keys normalize to the grammar where the primitives force it

`<namespace>:<name>[:<member>]` is enforced by `parseAnnotationKey`, so
three-segment **class-level** keys had to normalize:

| Old key                                                        | New key                                                     |
| :------------------------------------------------------------- | :---------------------------------------------------------- |
| `config:property:source`                                       | `config:propertySource`                                     |
| `boot:configurationProperties:prefix` / `:relaxed` / `:schema` | `boot:configurationPropertiesPrefix` / `Relaxed` / `Schema` |
| `orm:entity:name`                                              | `orm:entityName`                                            |
| `auth:required`                                                | `auth:authenticated`                                        |

Each had no in-tree raw readers outside the owning packages (writer and
reader ship together). The last also fixes error messages: the primitives
interpolate the handle's name segment, so the annotation name must match the
decorator name (`@authenticated`, not `@required`).

### D-8 — Two prefix keys are the documented grammar exception

> **Superseded by [AD-119](2026-11-28_AD119_ANNOTATION_KEY_SPACE.md) D-1:**
> the classifier now distinguishes advice-claiming annotations from scanner
> metadata (the `advised` marker), so `@jobHandler` declared through a handle
> on its unchanged key and `@scheduled` renamed to
> `schedule:scheduled:<method>`.

`schedule:<method>` and `jobs:handler:<method>` have no annotation-name
segment and cannot be handles. Renaming them to three-segment keys would make
`annotatedMembers` classify them as advice annotations, so
`unadvisedAnnotationWarning` would report scheduled/handler methods as
"run unadvised" — a false positive (the classifier conflates _member-scoped_
with _advised_). Both decorators write through `writeMetadata` and stay on
their keys until the classifier distinguishes annotation consumers.

### D-9 — Enforcement

`internal/no-hand-rolled-annotations` (repo-only oxlint lane) flags any
assignment through `*.metadata` outside `packages/ndigo-core/src/`'s
`annotation.ts` / `annotation-util.ts` / `metadata.ts`. Reads are unaffected;
tests are exempt. STYLE_GUIDE §3.17 and AGENTS.md carry the contributor rule.

## Consequences

**Behaviour changes consumers must handle**

- Inherited annotated methods (routes, schedules, jobs, handlers, entries)
  are now discovered on decorated subclasses (D-5).
- `storeResolvedParameters` writes land on classes without an existing
  metadata record (the Wave 0 fix).
- The metadata keys in D-7 changed; applications reading raw keys (none
  known) must follow the rename.
- `@property` / `@defaultValue` / `@nestedConfig` / `@entry` / `@whenProfile`
  throw `TypeError` with the standard `can only be applied to …` message
  where they threw `FrameworkError` with a shorter one.

**What stays the same**

- Every decorator name and call signature; every annotation's meaning.
- The read semantics of `annotationOf` (hierarchy walk, nearest wins).
- The four signals decorators; advice selection, ordering, and weaving.

**Line count:** the conversion removed ~230 lines net across the declaration
packages while adding the handle surface — the consolidation, not the line
count, is the point.

## Revisit trigger

If a fourth target kind is standardized (accessors), revisit the factory
surface. The D-8 revisit trigger (the prefix keys) was resolved by
[AD-119](2026-11-28_AD119_ANNOTATION_KEY_SPACE.md).
