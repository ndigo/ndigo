---
title: "OpenAPI request-side schemas convert from zod input type (io: 'input')"
author: Jeff
date: 2026-12-24
branch: main
id: l-4c2625c4
scope: repo
status: active
src: agent
---

## Decided
Request-side OpenAPI schemas (request bodies, parameters, multipart parts) convert with zod `io: 'input'`; `@apiDocs({ responses })` schemas keep `io: 'output'`. Input mode keeps Zod `.default()`/coerced fields out of `required` (they are runtime-optional) and lets `.transform()` request schemas project from their input side. Responses stay output-side so defaulted response fields remain required.

## Tried and ruled out
Whole-source validation failures reported under the empty extractor name (`validatedQuery()` with name `''`) — fixed instead with an optional `label` on `validatedQuery`/`validatedBody` plus a bound-source fallback ('query'/'body'); the extractor `name` must keep driving whole-source binding, so the label is a separate field.

## Watch out
- A bare `z.transform(fn)` (no input schema) is the only transform shape that still fails OpenAPI projection in both io modes — the three projection-site-naming specs use it as their fixture and pin the same error text.
- Squash-merging two PRs that both regenerate `tools/agent-content/.agent-content.json` conflicts; resolve by taking main's file (`git checkout --theirs`), regenerating with `pnpm agent-content:build`, re-adding, and committing the merge before the gh merge goes through.
