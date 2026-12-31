---
title: Spawn stdio MCP servers detached and kill the process group — direct-child kill leaks trees
author: Jeff
date: 2026-12-31
branch: main
id: l-2c7e5707
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-cli/src/capabilities/_mcp-probe.ts
---

## Decided
- When a probe or test harness spawns an app's stdio MCP server, spawn it detached (its own POSIX process group), signal `-pid` with SIGTERM, await the direct child's exit, then SIGKILL the group to reap wrapper descendants that ignore SIGTERM (`pnpm -> sh -> tsx -> node`).
- Prefer a direct runtime invocation in tests (`node --import <tsx loader> src/mcp.ts`) so no tsx CLI wrapper child exists at all.
- `packages/ndigo-cli/src/capabilities/_mcp-probe.ts` implements this; the verify spec asserts a SIGTERM-ignoring grandchild is gone after the probe returns.

## Tried and ruled out
- `child.kill('SIGTERM')` on the wrapper child: every probe left orphaned `src/mcp.ts` node processes (hundreds accumulated across worktrees).
- A `setTimeout(...SIGKILL, 1000).unref()` after resolving: the probe returned before teardown and wrappers outlived the process.

## Watch out
- After the direct child exits, the process group can still contain grandchildren — send SIGKILL to `-pid` even once the direct child is gone (`ESRCH` means the group is already empty).
- Windows has no `-pid` group kill; fall back to `child.kill()` there.
