---
title: RouteHandlerInterceptor stubs need all three hooks; learning-PR copies collide with git pull
author: Jeff
date: 2026-12-24
branch: main
id: l-1afbc391
scope: repo
status: active
src: agent
---

## Watch out
- A `RouteHandlerInterceptor` stub that implements only `preHandle` turns every request into a 500: the execution chain calls `postHandle`/`completeHandle` unconditionally (`interceptors[index].postHandle is not a function`). Implement all three (async no-ops for the unused ones), the way `NodeSessionRouteHandlerInterceptor` does.
- After a `trail note` is committed through its own PR, the local untracked copy in `.trail/learnings/` collides with the incoming file and `git pull` aborts ("Please move or remove them before you merge"). The copy is byte-identical — delete it and pull again.
