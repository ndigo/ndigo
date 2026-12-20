---
title: "Composed view chains need each resolver's allow-list"
author: Jeff
date: 2026-12-20
branch: docs/1126-composed-resolver-chains
id: l-2f113bc3
scope: repo
status: active
src: agent
touches:
  - docs/guides/views-and-content-negotiation.md
---

## Decided

A composed view-resolver chain is one `viewResolvers()` collection entry; the composite takes the first non-null result. `EJSViewResolver` (a path-based resolver) claims every name while `viewNames` is null, so in a composed chain it shadows later resolvers and fails only at render time ("EJS template not found"). Each resolver gets an allow-list (`ejs.viewNames = ['home', 'board', /^report-/]`).

## Tried and ruled out

Documenting a `viewNames` constructor option: this source's `EJSViewResolverOptions` has only `prefix`/`suffix` (plus `EJSViewOptions`), so the guide shows the property assignment, which exists.

## Watch out

`supports()` on `AbstractPathBasedViewResolver` returns false when `viewNames` is null, but `EJSViewResolver._loadView` only consults it when `viewNames` is set (`this.viewNames && !this.supports(...)`) — the null list admits everything. The views guide is at the 400-line hard-review threshold; additions there need trimming elsewhere.
