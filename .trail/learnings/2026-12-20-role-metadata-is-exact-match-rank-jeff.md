---
title: Role metadata is exact-match; rank checks live in the handler
author: Jeff
date: 2026-12-20
branch: docs/1127-role-exact-match
id: l-f0bec843
scope: repo
status: active
src: agent
touches:
  - docs/guides/authentication-and-sessions.md
  - packages/ndigo-auth-core/src/decorators.ts
---

## Decided

`@authorized('observer')` is exact set membership (`principal.hasRole`) with no hierarchy, and stacked `@authorized` decorators are ANDed. "Observer or above" is `@authenticated` plus `hasAnyRole(...)` in the handler, or a seeded role ladder.

## Tried and ruled out

Expressing rank through role metadata: a responder or commander without the literal `observer` role is denied 403, and stacking `@authorized('observer') @authorized('responder')` requires both, not either.

## Watch out

The auth guide is numbered and cross-referenced as `§N`; inserting a section means renumbering headings and references descending. The auth-server README already stated exact-match in one sentence, but the guide did not.
