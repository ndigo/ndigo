---
title: TS 7.1 upgrade is clean; TypeDoc keeps the 6.x shim
author: Jeff
date: 2026-12-22
branch: chore/15-ts71-upgrade
id: l-8bafeed7
scope: repo
status: active
src: agent
touches:
  - opencode.json
  - scripts/typedoc-ts-shim.mjs
---

## Decided
- Bump the catalog to `typescript ~7.1.2` and `tsrs 7.1.0` (tsrs 7.1.0 reports TypeScript 7.1.2). Keep `typescript-6` and `scripts/typedoc-ts-shim.mjs`: TypeDoc 0.28.20 still peers at `<=6.0.x`, and TypeStrong/typedoc#3098 has no timeline.
- `AsApplicationContextAware`/`AsLoggerAware` now name their constructor inline (`T & (new (...args: any[]) => X)`) instead of `Constructable<X> & T`, so public declarations do not leak `@ndigo/core` into apps that do not depend on it (TS 7.1 TS2883).

## Tried and ruled out
- `ConstructorParameters<T>` for the mixin return type: fails TS2510 "Base constructors must all have the same return type" at `ApplicationComponent extends AsApplicationContextAware(Null)`.
- `unknown[]`/`never[]` constructor parameters: break `class extends` and argument passing; TypeScript requires `any[]` (TS2545).

## Watch out
- `createNodeApplication({ port: 0 })` binds 3000 on main and on 7.1 (probed directly), so parallel `@ndigo/platform-node` test files collide with EADDRINUSE. The package suite passes with `--no-file-parallelism`; fixing the port-0 fallback is separate work.
