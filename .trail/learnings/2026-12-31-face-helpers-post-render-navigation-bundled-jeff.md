---
title: "FACE helpers, post-render navigation, bundled axe, and ui view contracts"
author: Jeff
date: 2026-12-31
branch: main
id: l-ff777230
scope: repo
status: active
src: agent
touches:
  - scripts/pack-consumer-mirror.mjs
  - scripts/fix-lib-esm.mjs
  - opencode.json
  - packages/ndigo-platform-web/test/readme-snippet.spec.ts
---

## Decided
- `AsFormAssociated` accepts abstract bases (`AsFormAssociated(AbstractWebComponent)`). The mixin now implements the FACE lifecycle (`attributeChangedCallback`, `formAssociatedCallback`, `formResetCallback`, `formDisabledCallback`, `formStateRestoreCallback`) and validity API (`required`, `setValidity`, `setCustomValidity`, `validity`, `validationMessage`, `willValidate`, `checkValidity`, `reportValidity`), mirrors to `ElementInternals.setValidity` when present, and binds the owning form's `reset` listener so `form.reset()` restores defaults in browsers and jsdom. `@ndigo/test` exports `installFormAssociatedFixture()` for jsdom (`form`, `labels`, `setFormValue`, `setValidity`, `FormData` + `form.elements` shims).
- `@ndigo/test` bundles `axe-core` and exports `runAxe(context, options?)`, `axe`, and `AXE_JSDOM_OPTIONS` (jsdom defaults disable layout-dependent `color-contrast`/`region`). App generator browser/node templates depend on `axe-core`; `scripts/pack-consumer-mirror.mjs` packs it as an external tooling tarball and adds its `overrides.yaml` entry.
- `createWebApplication(..., { afterNavigate })` fires after the dispatcher's render promise resolves for initial, programmatic, hashchange/back-forward, and refresh navigations (not rejected/failed ones). `RouterInterceptor.postHandle`/`afterCompletion` run earlier around route commit, before the view renders, so route focus/title updates belong in `afterNavigate`.
- `ndigo ui view` streams `.html` markup bodies for uninstalled registry items/blocks (`--json` exposes them as `files[].content`) and lists valid `data-variant` names from the README table plus CSS selectors (`--json` `variants`); installed view derives variants from the installed README. Framework guides document `nd-alert` variants `info` (default), `success`, `warning`, `danger` (not `error`) and that `<nd-select>`'s server-rendered trigger needs `aria-label` before hydration because Zag spreads trigger ARIA props only on connect.

## Tried and ruled out
- Using `RouterInterceptor.postHandle`/`afterCompletion` for route-change focus and document title: those run around route commit before view render, so they cannot reliably target the new page; added the post-render `afterNavigate` hook instead.
- Parsing only CSS `[data-variant='...']` selectors for `ui view` variants: default variants (alert `info`, badge `neutral`) have no attribute selector; union README table order with CSS-only additions.
- Fixing `nd-select` hydration or `nd-alert` CSS inside the framework repo: the design system lives in the separate ndigo-ui project; framework-side fixes are CLI inspection/variant surfacing and guide documentation.

## Watch out
- `pnpm typecheck` builds libs but tests that spawn the built CLI or Node loaders need `node scripts/fix-lib-esm.mjs` afterwards.
- Editing guides requires `pnpm agent-content:build` and committing the regenerated `packages/ndigo-cli/assets/agent/guides/*` plus `tools/agent-content/.agent-content.json`; run `pnpm agent-content:check` and `pnpm check:commands`.
- The OpenCode harness rewrites tracked `opencode.json` when a session moves into a worktree; exclude it from `git add` and verify the staged list.
- `packages/ndigo-platform-web/test/readme-snippet.spec.ts` assumes the package directory is the cwd; run it via the package/nx lane, not from the repo root.
