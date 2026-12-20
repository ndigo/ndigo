---
title: "Principal.name is display text, filled differently per adapter"
author: Jeff
date: 2026-12-19
branch: docs/1111-principal-name-identity
id: l-8240436d
scope: repo
status: active
src: agent
touches:
  - packages/ndigo-auth-core/src/principal.ts
  - docs/guides/authentication-and-sessions.md
---

## Decided

`Principal.id` is the identity. `name` is display text: credentials and first-party JWT issuance/refresh put the account `username` there; a verified JWT uses `name` → `email` → `'Unknown'`; the OIDC client adapter uses `name` → `preferred_username` → `'Unknown'`; the anonymous principal uses `'Anonymous'`.

## Tried and ruled out

Storing `name` as an author/owner key or joining on it: usernames can be renamed and token claims are provider-controlled. Persist `id` and resolve the display name at read time.

## Watch out

The authentication guide's sections are numbered and cross-referenced as `§N`. Inserting a section means renumbering the headings *and* every in-text reference (do it descending so numbers never collide).
