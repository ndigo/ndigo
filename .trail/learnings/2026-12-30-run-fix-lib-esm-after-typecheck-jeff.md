---
title: Run fix-lib-esm after typecheck before any test that spawns the CLI binary
author: Jeff
date: 2026-12-30
branch: main
id: l-c97ef9ac
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-cli/bin/run.js
  - packages/ndigo-cli/test/secrets.spec.ts
  - scripts/fix-lib-esm.mjs
  - tsconfig.build.json
---

## Decided
- Before running CLI specs that spawn `packages/ndigo-cli/bin/run.js` (e.g. packages/ndigo-cli/test/secrets.spec.ts), run `node scripts/fix-lib-esm.mjs` after any `pnpm typecheck`.
- `pnpm typecheck` runs `tsc -b tsconfig.build.json` across packages and re-emits `lib/` exactly as tsc wrote it (extensionless relative imports like `./parameters`, `./node-request`). `scripts/fix-lib-esm.mjs` is the post-build pass that appends `.js`; root `pnpm build` runs it, typecheck does not.

## Tried and ruled out
- Assuming `pnpm build` leaves `lib/` ESM-valid: nx cache restores raw tsc output, and a later `pnpm typecheck` overwrites the fixed files again. Vitest units using source aliases pass while CLI-spawn tests fail with `ERR_MODULE_NOT_FOUND` on extensionless relative imports.

## Watch out
- After `pnpm typecheck`, re-run `node scripts/fix-lib-esm.mjs` before running or seeding CLI spawn tests; an apparent regression in `secrets.spec.ts` is usually just stale extensionless `lib/` files.
