---
title: "OpenAPI response statuses are declared, never inferred"
author: Jeff
date: 2026-12-19
branch: fix/1113-openapi-response-statuses
id: l-aba2d5b8
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-openapi/test/openapi-generator.spec.ts
  - docs/guides/openapi-and-api-docs.md
---

## Decided

The OpenAPI generator emits `200: { description: 'OK' }` unless the handler declares `@apiDocs({ responses })`; a declared set replaces the default. `ResponseEntity.created` (201) and `noContent` (204) are documented by declaring those statuses.

## Tried and ruled out

Inferring the status from the handler's return type: TypeScript types are erased at runtime and the generator never invokes the handler, so `ResponseEntity<T>` carries no status metadata it could read.

## Watch out

A 204 response is description-only (no `content`); a bare zod schema entry always means `{ description: 'OK', schema }`. Tests must assert the declared set replaces 200, not merges with it.
