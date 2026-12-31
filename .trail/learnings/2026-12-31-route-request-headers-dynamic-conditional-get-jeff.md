---
title: "Route request headers, dynamic conditional GET, and negotiated resolver extension"
author: Jeff
date: 2026-12-31
branch: main
id: l-3d20d955
scope: repo
status: active
src: agent
touches:
  - opencode.json
---

## Decided
- Request headers ride on the route as `REQUEST_HEADERS_ATTRIBUTE` (`getRequestHeaders` / `getRequestHeader` in `@ndigo/router`), populated by the Node HTTP adapter, socket upgrades, and `MockHTTP`. `NodeDispatcher.getNegotiationRequest` prefers the attribute and falls back to the raw Node request; custom views read `Accept`/`If-None-Match` without Node imports.
- Added `MediaTypes.APPLICATION_ATOM_XML`; custom types use `MediaType.registered(...)` (never null, process-lifetime), header input uses `MediaType.for(...)` (nullable). `RenderResult.mediaType` emits `toString()`'s compact `type/subtype;param=value` form (no space after `;`, parameter value case preserved); set `Content-Type` explicitly only for an exact spelling. `ProducerView` bodies may be a complete string, `Uint8Array`, or async iterable — streaming is optional.
- `conditionalGet(route, result, options)` derives a strong SHA-256 ETag from complete string/bytes bodies, requires an explicit `etag` for streams, weakly matches `If-None-Match` (lists, `W/`, `*`), and returns a bodyless 304 (headers minus `Content-Length`) for matching GET/HEAD 200 responses; it closes a discarded stream. `deriveETag` and `ifNoneMatchMatches` are exported for custom validators.
- `writeRenderResult` suppresses and closes bodies for 304/204/1xx and HEAD (callers pass `{ method: route.method }`); static-resource conditional handling now shares `ifNoneMatchMatches`. `MockHTTP`'s memory sink does not suppress bodies on its own, so this writer behavior is the single guard.
- `ContentNegotiationViewResolver.addViewResolver(...resolvers)` appends delegates and clears the candidate cache. Candidate aggregation is cached per `(name, language)`, and a content-negotiating resolver either returns a candidate or throws 406 — a later top-level resolver cannot extend a negotiated name.

## Tried and ruled out
- Placing the conditional-GET helper in `@ndigo/platform-node`: views need it without Node imports, so it lives in `@ndigo/view`; static-resource HTTP reuses the matching primitive.
- Changing `MediaType.toString()` to insert a space after `;` or lowercase charset values: breaks the established canonical string form; documented the compact valid form and explicit `Content-Type` override instead.

## Watch out
- The OpenCode harness rewrites tracked `opencode.json` when a session moves into a worktree; exclude it from `git add` (e.g. `git add -A -- . ':!opencode.json'`) and verify the staged list.
- Pushing directly to `viewResolvers` after a name was resolved leaves the cached candidates stale; use `addViewResolver` (or configure before first resolution).
- Guide links with section suffixes in the label (e.g. `Views & Content Negotiation §4`) trigger `check-guides` title-mismatch warnings; keep the label equal to the guide title and put the section number outside the link.
