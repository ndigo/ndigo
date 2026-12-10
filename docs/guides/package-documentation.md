# Package Documentation

How Ndigo packages document themselves — the standard every package must
meet, and the tooling that keeps it true. Applies to all
`packages/*`; the reference implementation of the standard is the
[`ndigo-generators`](../../tools/generators/README.md) scaffolding.

**Use for:** package documentation standards and the tooling that enforces them.

**Not for:** application documentation; use the [guides index](README.md) for app-level patterns.

**Audience:** Framework contributors · **Prerequisites:** Workspace bootstrapped; `CONTRIBUTING.md` · **Reference package:** `packages/ndigo-core`

## What you'll learn

- Meet the required package README skeleton.
- Fill the manifest metadata correctly.
- Generate and commit the API tree.
- Pass the freshness and manifest gates.
- Scaffold a new package with the generators.
- Write a migration guide for a framework change.

## Why this shape

Ndigo packages are deliberately standalone-readable: a developer who only
needs `@ndigo/http` should never have to open the framework monorepo docs.
So every package carries its own docs:

- **`README.md`** — the human-written entry point (purpose, install,
  usage, API pointer).
- **`api/`** — the generated TypeDoc reference tree (generated on demand,
  not committed; run `pnpm doc:api`).
- **`package.json` metadata** — registry-facing fields (description,
  keywords, files) that make the package self-describing on npm.

The repo-root `API.md` is just an index linking into the
per-package references — no root-level generated site.

## The per-package README

Written for someone meeting the package for the first time. Required
section order (drop optional ones):

```markdown
# @ndigo/<name>

> One-line tagline — what it does and who it's for.

[2–3 sentences: the problem it solves, why it exists as a separate package.]

## Installation # pnpm add @ndigo/<name> + prerequisites

## Getting Started # smallest runnable example

## Usage # common patterns; ### subsections per feature

## Configuration # (optional) options table

## API # link to api/README.md; DO NOT re-list symbols

## Development # pnpm --filter @ndigo/<name> build:lib / test

## See Also # (optional) sibling packages

## Contributing # link to root CONTRIBUTING.md

## License # ISC
```

`pnpm manifest:check` enforces this skeleton: the required H2 set —
Installation, Getting Started, Usage, API, Development, Contributing,
License — must be present and in order. `Configuration` and `See Also`
stay optional.

Rules:

- No internal references: no `AD-##` ids, decision-record links, commit
  notes, or audit citations in package READMEs — those belong in `docs/`.
- The `## API` section is a _link_, not a dump. Hand-written symbol lists
  (e.g. `ndigo-scheduler`) are allowed only alongside the generated link.
- Package READMEs link packages by relative path (`../ndigo-util/README.md`).

## package.json metadata

| Field                                             | Requirement                                                                                                                                                                                                      | Why                                   |
| :------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------ |
| `description`                                     | ≥ 25 chars, non-generic (not `"Ndigo Cache"`); one-sentence value statement                                                                                                                                      | npm listing, doc index, search        |
| `keywords`                                        | non-empty array incl. `"ndigo"` + domain tags                                                                                                                                                                    | npm discoverability                   |
| `author`                                          | `"Jeff Rose <jeff_rose@outlook.com>"`                                                                                                                                                                            | npm profile                           |
| `license`                                         | `"ISC"`                                                                                                                                                                                                          | always                                |
| `files`                                           | `["api", "lib"]` for every package, plus `"docs"` (the generated export index, every package) and `"skills"` where a vendored skill declares the package (`scripts/check-manifests.mjs` + `agent-content:check`) | npm tarball ships only these + README |
| `repository` / `homepage` / `bugs`                | set at publish time, when a public remote exists                                                                                                                                                                 | npm links                             |
| `exports` / `sideEffects` / `type` / dep sections | enforced by `scripts/check-manifests.mjs` — see CONTRIBUTING.md "Manifest dependency sections"                                                                                                                   | install closure                       |

## Generated API docs

- **Generate:** `pnpm doc:api` (alias `pnpm doc`) — runs TypeDoc per package
  over the package's `src/` tree (`entryPointStrategy: expand`, so **one
  module per source file**), writing `packages/<name>/api/`, then regenerates
  the root `API.md` index.
- **Agent-facing index:** every package also ships `docs/llms.txt` — a
  compressed export index generated by `pnpm agent-content:build` from
  committed inputs (see `tools/agent-content/README.md`); `agent-content:check`
  fails on drift.
- **Layout:** the reference mirrors the source tree. `api/README.md` lists
  every file as a module; each module page (`api/<file>.md`, or
  `api/<dir>/README.md` for a subpath entry point) lists that file's symbols;
  symbol pages are namespaced by their file
  (`api/<file>/classes/<Symbol>.md`). `_*.ts` files are the repo's
  internal-file convention and are excluded.
- **Package index description:** `scripts/typedoc-module-summary-plugin.mjs`
  lifts the package README's blockquote tagline onto the project reflection,
  so `api/README.md` opens with the same one-line description as the README.
  `@packageDocumentation` is deliberately not used: TypeDoc ignores it under
  `entryPointStrategy: expand` (probed 2026-11-06).
- **Function display:** TypeDoc converts a `const` to a Function only when the
  initializer is a function literal and the declaration has no type
  annotation. Factory-produced callables — guards such as
  `export const likeContentSource = like({...}) as (value) => value is ContentSource`,
  decorator factories, and re-export stubs — therefore stayed Variables.
  `scripts/typedoc-function-kind-plugin.mjs` reclassifies a function-typed
  constant as a Function when its type has call signatures, no properties, and
  no construct signatures, so those pages move under `## Functions` with the
  normal `Function: name` rendering. Callable objects that carry members
  (`tagMapping`, `viewMapping`, `errorHandler`, `errorMapping`) stay Variables
  so their member docs survive. No `@function` tag is used — that is not a
  TSDoc-standard tag and STYLE_GUIDE §5 rules it out.
- **Build before generating:** TypeDoc resolves cross-package types through
  the workspace symlinks into built `lib/`, so `pnpm build` must precede
  `pnpm doc:api` or the regenerated reference keeps the previous doc
  comments.
- **Zero-warning standard:** `treatWarningsAsErrors` is on. Broken JSDoc
  links fail the lane — that's the drift guard. Because modules are per file,
  an unqualified `{@link Name}` only resolves inside the declaring file; link
  across files of the same package as
  `{@link <module>.<Name> | Name}` (class members: `{@link <module>.<Type>#<member>}`).
- **Cross-package links:** each package's API reference is isolated, so a
  JSDoc link to a symbol in another package needs an entry in
  [`scripts/external-symbol-links.json`](../../scripts/external-symbol-links.json)
  (`{ "@ndigo/other": { "Symbol": "#" } }`). TypeDoc names the needed entry
  in its warning message — add it there, never in a package's own docs.
- **After any public API change:** update the JSDoc, run `pnpm doc:api` to
  verify generation succeeds (zero warnings).
- **Generation:** CI runs `pnpm doc` (or `pnpm doc:api` per affected package)
  to verify the reference generates cleanly (zero warnings); the generated
  tree is not committed, so there is no freshness diff. Locally:
  `pnpm doc:check` (full regeneration); `node scripts/doc-api.mjs --only
   <pkg-dir>` regenerates a single package.
- **Coverage gate:** `pnpm doc:api` fails when a **top-level exported**
  function, class, interface, or type alias has no doc comment (declaration
  or signature). Variables and enum members are exempt (names self-document);
  `@internal` and `_`-prefixed internal files are exempt. Adding a public
  symbol with no comment is a CI failure — write the one-liner (type aliases
  included).
- **Depth gate (zero tolerance):** `pnpm doc:coverage`
  (`scripts/doc-coverage.mjs --check`) enforces documentation depth per
  package: every source module carries a real summary (not a tag-only block),
  every exported class/interface member has a doc comment, every method with
  parameters documents each one with `@param`, and every function with a
  non-`void` return documents `@returns`. Any nonzero count fails CI — there
  is no baseline and no ratchet. Fix the gap rather than adding an exemption;
  the check prints one line per package and metric.
- **Named exports render readable pages:** TypeDoc derives each page's name
  from the declaration, so a default export renders as `default`
  (`api/<module>/classes/default.md`). Export named symbols and re-export them
  by name from `src/index.ts`; a stray `export default` is a documentation
  defect, not just a style one.
- **Empty doc blocks do not count as documentation:** an empty `/** */`
  satisfies the presence gate but renders nothing. Every block must carry a
  real one-line summary (file header) or a member description.
- **Examples:** every exported class and function carries at least one
  `@example`; interfaces and type aliases carry one only when the shape is not
  self-evident. A class example is **self-contained** (it imports what it uses
  from the package's public entry point) and follows _construct → operate →
  observe_: build the instance, perform the operation the class exists for,
  and show the result with `console.log(...)` plus a trailing `// value` comment. No
  `...` placeholders and no references to identifiers the snippet does not
  define — a reader copies it into a file and runs it. The entry module
  (`src/index.ts`) additionally carries a cross-module example: two or more
  package types working together, which is what the package index page shows.
- **Example checking:** `scripts/doc-examples.mjs` parses every fenced
  `@example` block as TypeScript (syntax) and type-checks the self-contained
  ones against built declarations, so a renamed symbol or changed signature
  fails CI instead of shipping a broken snippet. Run `pnpm build` first.
  `pnpm doc:coverage --examples` lists symbols still missing an example.
- **TSDoc syntax:** `internal/valid-tsdoc` (oxlint) validates every doc
  comment against the TSDoc standard (`@microsoft/tsdoc`).
- **Module summaries:** `scripts/typedoc-module-summary-plugin.mjs` lifts the
  canonical file-header summary onto the generated module page, so
  `api/<file>/README.md` describes the module.

## Adding a new package

```bash
pnpm exec nx g @ndigo/generators:package --name mypackage --description "…"
pnpm exec nx g @ndigo/generators:readme --name mypackage --description "…"
pnpm doc:api
```

The generators emit the README template and manifest skeleton above; fill
in real content, then let `pnpm manifest:check` + `pnpm doc:api` validate.

## Migration guides

When a framework change needs an upgrade path, add
`docs/migrations/YYYY-MM-DD_DESCRIPTION.md` (date = completion) and link it in
the [migration index](../migrations/README.md). The template:

```markdown
# <Package> <old> → <new>

**Date:** YYYY-MM-DD
**Affected packages:** `@ndigo/...`
**Change type:** breaking / additive / tooling

## Why

The decision record and the user-visible reason.

## What changed

The old shape and the new shape, with the smallest before/after example.

## Migration steps

1. Bump the package set.
2. Replace X with Y (codemod/manual).
3. Update config keys / imports / tests.

## Verification

The commands and the app surface to exercise.

## Rollback

What to restore; call out irreversible database/config changes.

## References

ADR, PR, issue.
```

Also:

- Add the CHANGELOG entry under `[Unreleased]` in the matching category; keep
  it user-facing and link the ADR.
- Add or update the ADR when the change is architectural; the migration guide
  is the _how_, the ADR is the _why_.
- Update the affected guide and package README in the same change.
- Pre-1.0: state explicitly that there is no alias, or the ADR's alias expiry
  and removal version; post-1.0: state the major or the flag gate.

## What is deliberately gone

- **No HTML docs** — `doc-html/`, `typedoc.html.json`, and `pnpm doc:html`
  were removed (2026-09). Markdown only.
- **No root generated site** — `typedoc.json` entry-point wizardry is
  replaced by `scripts/doc-api.mjs`; the root `API.md` is the
  generated index.
- **No per-package `README` duplication of the API** — the generated
  reference is the single source for signatures.

## See also

- [Upgrading Ndigo](upgrading.md) — the application upgrade workflow
- [CONTRIBUTING.md](../../CONTRIBUTING.md) — the repository workflow
- [Generators](../../tools/generators/README.md) — package and README scaffolding
