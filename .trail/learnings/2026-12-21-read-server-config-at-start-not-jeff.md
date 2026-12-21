---
title: "Read server config at start, not in an @entry factory"
author: Jeff
date: 2026-12-21
branch: fix/1137-multipart-limits
id: l-98f075d8
scope: repo
status: active
src: agent
touches:
  - AGENTS.md
  - opencode.json
---

## Decided

Resolve `server.multipart.*` configuration inside `HTTPServer.#doStart`, not in the `@entry` factory method that creates the server: the entry is eagerly instantiated before `ApplicationContextAware` injection, so `this.applicationContext` is still absent there (the existing `server.port` read has the same blind spot).

## Tried and ruled out

Reading the config from `NodeAutoConfiguration.httpServer()`: a real `MetadataConfigApplicationContext` test showed the entry-bound `HTTPServer` kept port 3000 and ignored a lowered multipart cap, even though the environment carried both properties.

## Watch out

Explicit `HTTPServerOptions.multipart` still wins; the context read is only the fallback at start time.
