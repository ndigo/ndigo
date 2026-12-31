---
title: "Run fix-lib-esm inside each package build:lib so Nx cache hits keep ESM loadable"
author: Jeff
date: 2026-12-31
branch: docs/learning-nx-esm-cache
id: l-008c586f
scope: repo
status: active
src: agent
touches:
  - tsconfig.build.json
  - scripts/fix-lib-esm.mjs
  - packages/ndigo-cli/bin/run.js
---

## Decided
- Package `build:lib` scripts now run `tsc -b tsconfig.build.json && node ../../scripts/fix-lib-esm.mjs .`; `scripts/fix-lib-esm.mjs` accepts optional package roots and falls back to all of `packages/` when called with no arguments.
- The post-processing belongs inside the Nx task because the task output cache snapshots the package's `lib/`; running it only in the root `build` script caches raw tsc output.
- `tools/generators` stays on plain `tsc`: its emitted lib contains generator template strings (`./${name}`) that the regex rewriter cannot resolve.

## Tried and ruled out
- Running `fix-lib-esm` only after `pnpm typecheck` or in the root `build` command: a later `nx test` restores the cached raw `lib/` outputs and breaks CLI-spawn tests with `ERR_MODULE_NOT_FOUND` on extensionless imports.
- Adding the generator template files to the rewriter: they are string templates, not real relative imports, so the script must not scan `tools/generators`.

## Watch out
- If a new package build task is added, include the fix step in its `build:lib` or its cached output will lack `.js` extensions.
- Tests that spawn `packages/ndigo-cli/bin/run.js` still depend on `lib/` being current; a stale local cache from before this change can be cleared with `pnpm exec nx reset`.
