---
title: A symlink regression test must put the consumer outside the registry root
author: Jeff
date: 2026-12-19
branch: fix/1109-ui-add-symlink-registry
id: l-15e6867c
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-cli/src/ui/registry.ts
  - packages/ndigo-cli/test/ui-registry.spec.ts
---

## Decided

`ensureRegistryPathInsideRoot` canonicalizes both the registry root and the candidate's base directory, then compares with `path.relative` instead of a string prefix.

## Tried and ruled out

The first version of the #1109 test symlinked `app/node_modules/@ndigo/ui` to the registry root while the app lived *inside* that root: the uncanonical path was still a string prefix of the root, so the test passed even with the bug. Put the consumer app in its own temp dir to reproduce the pnpm layout.

## Watch out

`startsWith` also accepts `/root-evil` for `/root`; the segment-aware `relative` check closes that hole while still rejecting `..`, absolute, and symlink escapes (the last via `realpathSync` on the resolved file).
