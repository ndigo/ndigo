---
title: "EJS helpers: await t, format* is synchronous"
author: Jeff
date: 2026-12-19
branch: docs/1116-view-ejs-template-helpers
id: l-bb2d4620
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-view-ejs/README.md
  - docs/guides/i18n-and-content.md
---

## Decided

The EJS helper bag is `locale` (route `LANGUAGE_ATTRIBUTE`, normalized, `en-US` fallback), async `t`, and synchronous `formatDate`/`formatNumber`/`formatRelativeTime`/`formatList` wrapping `Intl` through `@ndigo/core`. Templates compile in async mode, so `t` must be awaited.

## Tried and ruled out

`<%= t('key') %>` in the docs (it was in the i18n guide): EJS async mode does not await expressions, so the promise renders as `[object Promise]`. The examples now use `await t(...)`.

## Watch out

`guides:check` warns above 400 lines per guide and requires a link label to match the target page title; `views-and-content-negotiation.md` sits exactly at 400 after this change.
