---
title: "Retired docs URLs: a true 301 lives in Cloudflare _redirects; Astro static redirects are 200 meta-refresh"
author: Jeff
date: 2026-12-10
branch: chore/trail
id: l-568262a6
scope: repo
status: active
src: agent
touches:
  - docs/architecture/conventions-and-idioms.md
  - docs/decisions/README.md
---

## Decided

When a documentation page moves, record the decision in an ADR even if the split already shipped in an earlier PR. A stale issue whose proposal is already implemented is resolved by recording the decision and fixing the residual defects, not by re-implementing it.

Permanent redirects on ndigo.dev are HTTP 301 rules in ndigo-site's public/_redirects. Cloudflare Pages applies that file before static assets, so the rule wins over the redirect page Astro generates. Keep the Astro redirects entry for local preview only. Write both slash forms of each retired URL, and point at the destination's trailing-slash URL to avoid an extra hop.

## Tried and ruled out

- Astro static `redirects` alone: they emit an HTML meta-refresh with HTTP 200, so search engines do not see a permanent move.
- Mapping docs/architecture/package-map.md to a Concepts page: it is deliberately repo-only; its public equivalent is the generated packages inventory.
- Building the site against a fresh framework worktree without `pnpm build` + `pnpm doc:api` there: sync reads packages/<pkg>/api/, so the link validator fails on every /reference/api/ link.

## Watch out

- The site's AGENTS source-of-truth map drifts when a synced page moves; update it in the same PR as the redirect.
- Site builds are validated against the framework tree via NDIGO_REPO; use the worktree under review so new anchors are checked before merge.
