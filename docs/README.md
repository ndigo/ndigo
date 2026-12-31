# Ndigo Documentation

This directory organizes all project documentation by category. Docs-as-code:
everything lives in the repo, reviewed in PRs, formatted by oxfmt, and
referenced from the ADR index. Maintainer-local trees (`docs/plans/`,
`docs/audits/`, and `docs/reference/`) are gitignored and are not published.

## Categories

### [Decisions](./decisions/README.md)

Architecture Decision Records — a single contiguous, numbered series. Numbered
by decision-sequence, filenames use the decision date
(`YYYY-MM-DD_AD##_TITLE.md`). The [README](./decisions/README.md) is the index
and the source of truth for the current range: status legend, supersession
markers, links.

### [Guides](./guides/README.md)

How-to guides (bare kebab-case slugs, living documents — no dates). Slugs are
the stable identifiers; numbered paths and "guide NN" citations are historical
and no longer resolve. The guides cover the ladder (concepts, Node, browser),
the fundamentals, and the web/API, data, security, browser, cross-cutting, and
operations surfaces, plus the contributor guides (package documentation and
application conventions). See the [guide index](./guides/README.md).

### [Architecture](./architecture/)

Living architecture topics (micro-frontends, environment, security,
lifecycle-and-ownership) as dated-free
slugs. The canonical system design lives in the root
[ARCHITECTURE.md](../ARCHITECTURE.md).

### [Migrations](./migrations/)

Breaking-change and upgrade migration logs (`YYYY-MM-DD_DESCRIPTION.md`),
historical by nature.

### [Lint rules](./lint/README.md)

Reference pages for the consumer `@ndigo/oxlint-plugin` rules — one page per
rule, at the URL every diagnostic links to
(`https://ndigo.dev/lint/<rule>`). See the [index](./lint/README.md).

## Conventions

- **Dated filenames sort history** (`migrations/`, `decisions/`); **stable
  slugs identify living docs**
  (`guides/`, `architecture/`, root `ARCHITECTURE.md`, `STYLE_GUIDE.md`).
- **Published prose stays reader-facing** — decision records are internal
  history; guides and concept pages carry the rationale readers need and do
  not cite record IDs.
- **Generated API reference is single-sourced from JSDoc**
  (`pnpm doc:api` → `packages/<name>/api/`, indexed by `API.md`; generated on
  demand, not committed). Package READMEs follow the
  [Package Documentation](guides/package-documentation.md) standard.
- Formatting is enforced by oxfmt (`pnpm format:check`) across docs.

## See Also

- [README.md](../README.md) - Project overview
- [CHANGELOG.md](../CHANGELOG.md) - Notable changes (Keep a Changelog)
- [CONTRIBUTING.md](../CONTRIBUTING.md) - Contribution workflow
- [AGENTS.md](../AGENTS.md) - AI agent guidelines
- [STYLE_GUIDE.md](../STYLE_GUIDE.md) - Code style conventions
- [ARCHITECTURE.md](../ARCHITECTURE.md) - System architecture and design
