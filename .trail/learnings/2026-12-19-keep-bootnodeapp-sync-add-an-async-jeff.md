---
title: Keep bootNodeApp sync; add an async hook helper
author: Jeff
date: 2026-12-19
branch: feat/1115-boot-node-before-start
id: l-c398b392
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-test/src/ndigo-test.ts
  - packages/ndigo-test/test/ndigo-test.spec.ts
---

## Decided

`bootNodeAppWithHooks` wraps the synchronous `bootNodeApp` and awaits `beforeStart` after refresh, rethrowing after closing the app. The existing sync API (49 call sites, plus `cachedBootNodeApp`) stays unchanged.

## Tried and ruled out

Making `bootNodeApp` async, or overloading it so passing `beforeStart` changes the return type: too much churn and an easy trap for callers holding an options object with an optional hook.

## Watch out

In tests the hook runs after handler-mapping init, and interceptors installed there still apply because dispatch reads the interceptor list per request (the auth playground's `applyAuthPipeline` runs after boot). Migrations do not depend on dispatcher order.
