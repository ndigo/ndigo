---
title: "Static HTTP semantics, NDIGO_PROP_ env aliases, and OpenAPI greedy wildcards"
author: Jeff
date: 2026-12-31
branch: main
id: l-62cfa81c
scope: repo
status: active
src: agent
---

## Decided
- `If-Range` follows RFC 7233 §3.2: an HTTP-date allows the 206 only when the representation was not modified since it (`mtime <= date`; older date → full 200); entity-tags use strong comparison, so weak `W/"..."` never matches.
- `StaticFileView(base, { mountPath })` strips the matching URL prefix at a segment boundary before resolving; `route.path` stays intact so problem documents report the real `instance`. `StaticFileView.render`'s target is optional; direct `StaticResourceHandler.handle(route, file)` also keeps `instance` accurate when passed the dispatcher's real route.
- `spaFallback: true` still uses `Accept` (absent/`*/*` count as HTML), but now leaves extension-bearing missing paths (e.g. `/help/missing.js`) as 404; pass `{ includeFileExtensions: true }` to rewrite them. `mimeTypes` overrides/adds MIME types (`.map`, `.webmanifest`, etc.) while `.map` stays excluded by default.
- Method/MIME/traversal semantics: `StaticController` is GET-only mapping (HEAD implicit), other methods get 405 with `Allow: GET`; OPTIONS is dispatched for CORS preflight and ends 404 if unhandled (204 with a preflight interceptor); direct handler returns 405 for every non-GET/HEAD including OPTIONS. Encoded `..%2f...` is a dotfile segment → 403, `%2e%2e%2f...` is a literal missing name → 404, raw `..` reaching the resolver fails containment → 403, and literal `/a/../b` is URL-collapsed before routing.
- `NodeEnvironment` expands `NDIGO_PROP_*` env aliases (`__` separates keypath segments; UPPER_SNAKE camelizes, mixed-case preserved); explicit dotted env keys win. Boot logs a `ndigo-boot:environment` warning when a higher source's partial top-level object shadows lower sibling leaf keys.
- OpenAPI cannot template greedy captures: `{*file}` becomes `{file}` with a required string path parameter marked `x-ndigo-greedy: true` and described as cross-segment, plus operation `x-ndigo-routePattern: '/downloads/{*file}'`.

## Watch out
- Precompressed twins must be regenerated after every build when filenames are fixed; the handler stats the twin itself (its own ETag/Last-Modified), so a stale `.br`/`.gz` keeps serving old bytes.
- Boot shadowing detection is generic across sources; tests that spy on console.warn should restore the spy, and apps with dotted overrides must define all sibling keys on the higher source.
