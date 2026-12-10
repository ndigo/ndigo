# AD-130: Conventions split — a condensed map in Concepts, the Style Guide in Reference, and a permanent redirect

**Date:** 2026-12-10
**Status:** Accepted
**See also:** AD-83 (decorator categories — part of the vocabulary the map summarizes)
**Refs:** #797, #807 (#809), ndigo-site#127 (#128)

---

## Context

The Style Guide is the canonical rules reference, but at 4,938 lines (about
1.28 MB rendered) it is also the largest document the site publishes. #767
made Concepts philosophy-first for newcomers; a full rules reference is a
different reading mode, and leading with it buried the orientation pages.

The mechanics already shipped, in two parts:

- #809 (2026-11-26) created `docs/architecture/conventions-and-idioms.md` as
  the condensed Concepts entry and moved `package-documentation` and
  `application-conventions` out of the guides into a contributor `contributing`
  group.
- ndigo-site#128 (2026-11-26) published the contributor standards under
  Reference and added a redirect from the old `/concepts/style-guide/` URL to
  `/reference/contributing/style-guide/`.

What remained open was the record. #797's three questions — where the full
guide lives, what happens to the old URL and its inbound links, and where the
condensed page belongs — were answered by the implementation but never
written down. Two implementation gaps surfaced while recording them: the page
ended with two stray heredoc lines committed by #809, and the site's redirect
was a client-side meta refresh (HTTP 200), not a permanent redirect. The page
also summarized the rules without linking each summary to its section, which
is the point of a map.

## Decision

### D-1 — The full Style Guide lives in Reference

The canonical home of the Style Guide on the site is Reference → Contributing,
at `/reference/contributing/style-guide/`. The repository root
`STYLE_GUIDE.md` remains the single source of truth; the site syncs it there.
It does not return to Concepts. Repository-internal references stay relative
to `STYLE_GUIDE.md`, so they keep working in a checkout.

### D-2 — Concepts keeps the condensed map, not a second specification

`/concepts/conventions-and-idioms/` stays in Concepts as the entry point for
conventions. It is a **map**: the five nouns, the handful of naming and module
idioms that matter most, and one-line summaries, each linked to the exact
Style Guide section that owns the rule. It does not carry normative detail —
examples, exceptions, enforcement markers — so the only thing that can drift
is a pointer, and `docs:links` plus the site link validator catch a broken one.

The boundary in one sentence: **the page says which rules exist and why they
matter; the Style Guide says what the rules are.**

### D-3 — The legacy URL redirects permanently

`/concepts/style-guide/` (and the non-trailing-slash variant) permanently
redirects to `/reference/contributing/style-guide/`. The redirect is served as
an **HTTP 301** by Cloudflare Pages through `public/_redirects`; the Astro
`redirects` entry stays for local preview, where the Pages rules do not run.
The other legacy URLs from the same move (`/guides/package-documentation/`,
`/guides/application-conventions/`, and the old `/concepts/architecture/*`
paths) get the same treatment, so every retired URL answers with one
permanent status instead of a refresh loop.

### D-4 — Navigation follows the two reading modes

The condensed page belongs to the **Concepts navigation** (registered in the
site's `CONCEPT_PAGES`, linked from the Concepts Map) and not to the guides
index: it is conceptual orientation, not a task guide. The contributor
standards (`package-documentation`, `application-conventions`) live under
**Reference → Contributing** together with the Style Guide, because they are
normative documents rather than onboarding material.

## Consequences

- **+** Concepts stays newcomer-first and the largest page in the section
  drops from ~4,900 lines to ~110.
- **+** There is still one source of truth for every rule; the condensed page
  links into it and never restates normative text.
- **+** Old links, including inbound external links, resolve with a single
  permanent redirect and keep their anchor.
- **−** A rule that moves sections must update its link in the condensed page;
  the site's link validator turns that into a build failure rather than a
  silent drift.
- **−** The map can lag the guide by design. That is acceptable for an
  orientation page, but it is not a substitute for reading the rule.

## Revisit trigger

A second condensed summary appears (for example an agent-facing cheat sheet)
that would duplicate this one; the page grows past ~200 lines or starts
carrying normative rule text; or inbound traffic shows external links to the
old URL that cannot be updated, in which case the redirect set is expanded
rather than the page moved back.
