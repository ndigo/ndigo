# AD-121: Explicit resource management interop — bridge and caller-owned symbols, no contract change

**Date:** 2026-11-28
**Status:** Accepted
**See also:** AD-112 (lifecycle consolidation), AD-111 (lifecycle hooks), AD-110 (annotation execution runtime)
**Refs:** #783 (this decision); plan `docs/plans/2026-11-28_SYMBOL_DISPOSE_INTEROP.md`

---

## Context

`Symbol.dispose` / `Symbol.asyncDispose` are the hooks of TC39 explicit
resource management: the language releases a `using` / `await using` binding
at scope exit — reverse declaration order, disposal errors nested in a
`SuppressedError`, `await using` awaiting. The protocol does not require
idempotency (the machinery calls once); `DisposableStack` is idempotent.

The container's contracts are different on every axis that matters: the
release path is the container (`destroyValue`, `context.close()`), the
lifetime is the context, ordering is reverse **creation** (AD-112 D-3), errors
are per-value catch + log with teardown continuing, `close()` is synchronous
and does not await `AsyncDestroyable.destroy()`, and idempotency is required
by contract.

Issue #783 asked whether the container should recognize the symbols. Node 24
exposes all the globals natively; the TypeScript target (ES2022) downlevels
`using` correctly and `erasableSyntaxOnly` permits it; only the
`esnext.disposable` lib was absent.

## Decision

### D-1 — No contract change

`Destroyable`/`AsyncDestroyable` stay the container's release pair. They do
not extend `Disposable`, no `DisposableDestroyable` marker is added, and no
`Disposable`-based contract replaces them: the protocol's caller is the
language at scope exit, the container's caller is the release path at context
close — different ownership models, not versions of one contract. The
framework does not define its own `Disposable` interface either; the standard
ambient types are the only spelling of the protocol.

### D-2 — No implicit recognition

The release path runs destruction processors and then `destroy()` when
`likeDestroyable` — never a `Symbol.dispose` fallback. A value that only
implements the symbol and is registered as an entry gets its processors but is
not released (pinned by test). Implicit recognition would reopen AD-112
D-1/D-2/D-4, silently take ownership of lexically-bound values, double-release
non-idempotent resources, and flatten `SuppressedError` into the per-value
log-and-continue model.

### D-3 — The bridge is explicit

`@ndigo/factory` exports two adapters:

```ts
toDestroyable(resource: unknown): Destroyable
toAsyncDestroyable(resource: unknown): AsyncDestroyable
```

- **Idempotent by construction** (one-shot flag) — the container's contract,
  which the protocol does not provide.
- **Nullish is a no-op**, mirroring `using x = null`.
- **Errors propagate** — thrown or returned rejecting; never swallowed.
- `toDestroyable` requires a callable `Symbol.dispose` and **refuses an
  async-only resource** with a `TypeError` naming `toAsyncDestroyable` — the
  synchronous close could never await it.
- `toAsyncDestroyable` prefers `Symbol.asyncDispose`, falling back to the sync
  method (the `await using` order); register the adapter where the release is
  actually awaited — the platform `gracefulShutdown` drain — or await it
  yourself.
- Signatures take `unknown` and validate at runtime, so the package's public
  `.d.ts` never names a lib-only global: consumers need no lib change to
  import `@ndigo/factory`.

### D-4 — Caller-owned types carry the symbol

`Symbol.dispose` claims _lexical ownership_ — a `using` binding may release
the value at scope exit. That claim is made by a short, explicit list of types
whose lifetime belongs to the caller, never by derivation and never for
container-owned entries:

| Type                                     | Symbol                  | Forwards to                    |
| :--------------------------------------- | :---------------------- | :----------------------------- |
| `ApplicationContext`                     | `[Symbol.dispose]`      | `close()`                      |
| `NodeApplication` / `HTTPServer`         | `[Symbol.asyncDispose]` | `close()`                      |
| `@reactive` instances (`@ndigo/signals`) | `[Symbol.dispose]`      | the existing one-shot teardown |

All of the release bodies are idempotent and guarded, so the graceful-shutdown
drain and a scope exit never double-close. Container entries — `DataSource`,
cache managers, `HTTP` clients, jobs, schedulers — stay unmarked: marking them
would invite releasing a context-owned value at a block's end.

### D-5 — Async destroy rejections are reported

`#releaseValue` attaches a rejection reporter when `destroy()` returns a
promise: the failure is logged like the other teardown failures instead of
surfacing as an unhandled rejection. The synchronous close contract is
unchanged — the promise is still not awaited.

### D-6 — The lib, not the target

`esnext.disposable` is added to the build, spec, and docs TypeScript configs
and to the generated-app templates (`types`-only change; target stays ES2022;
Node 24 supplies the runtime). Framework source does not use `using` — the
compiled `lib/` ships no disposable helpers. Consumer applications that want
`using` add the lib to their own tsconfig (the generated templates already
do).

### D-7 — The ownership rule is documented

The Lifecycle & Ownership page and Guide 04 state the two models and the rule:
`using` for caller-owned, block-scoped resources; `Destroyable` +
registration for container-owned values; **never `using` an instance the
container also owns**, and register async releases with the awaited platform
drain.

## Consequences

- Standard resources interop in one call; the "a `dispose` method is not
  proof the container releases it" rule stays true.
- `using ctx = ...` / `await using app = ...` work in tests and scripts;
  double-close with the signal path is safe (guarded, tested).
- A rejecting `AsyncDestroyable.destroy()` is now logged once instead of
  becoming an unhandled rejection.
- Consumer type surface: templates gain the lib line; consumers with
  `skipLibCheck: false` must add `esnext.disposable` to use the symbol types.
- Double disposal of a value both registered and `using`-bound remains the
  application's bug — the docs call it out.

## Revisit trigger

If container teardown grows an awaited phase (reopening AD-112 D-5), or if a
consumer needs a resource-tracking scope (`context.track(resource)` over a
`DisposableStack`), revisit D-3's shape; until then the adapters and the drain
are the seam.
