# AD-131: ndigo-ui extraction — the design system moves to its own project; the framework focuses on UI integration

**Date:** 2026-12-13
**Status:** Accepted
**See also:** AD-95 (the design system this record relocates), AD-106 (theme model), AD-69 (component integration contract), AD-114 (agent capabilities)
**Refs:** #550–#555 (`depends-on:ui-sdk`), ndigo-site UI catalogue and API reference

---

## Context

AD-95 (2026-11-08) made ndigo-ui an owned design system inside this
monorepo: tokens and themes as `@ndigo/ui`, a shadcn-compatible registry of
copy-in components, the browser theme adapter as `@ndigo/ui-web`, and a
conformance suite. AD-69's "the framework owns the integration contract"
model was replaced, in part, by "the framework also owns the design system".
Since then the UI stack grew to a 42-item registry, a token catalogue, five
themes, two apps (`20-ndigo-ui-lab`, `22-ndigo-ui-storybook`), an agent skill,
and a site catalogue of roughly 43 component pages plus 54 generated API
pages on `ndigo-site`.

Two facts changed the calculus:

1. **The design system's next chapter is external.** Six open issues
   (#550–#555) are explicitly `depends-on:ui-sdk`: agent metadata, source
   tracking, history/undo, a behaviour-testing kit, an agent-usage benchmark,
   and the WebMCP bridge all wait on the UI SDK reaching 1.0. Keeping the
   design system here couples this repository's release health to another
   product's SDK timeline, in the opposite direction from the framework's
   own dependencies.
2. **The framework's UI contract is integration, not ownership.** The
   framework-side surface is the DSD/FACE bridge in
   `@ndigo/view-webcomponent`, the browser platform in
   `@ndigo/platform-web`, theme negotiation (`ThemeSource` in
   `@ndigo/content`, `ThemeResolver` in `@ndigo/dispatcher`, route
   attributes in `@ndigo/router`), the view engines, and the generic
   shadcn-registry client behind `ndigo ui` in `@ndigo/cli`. All of those
   serve any component library; none of them need a first-party one.

The dependency graph already draws the boundary: no runtime framework
package depends on `@ndigo/ui`. Only `@ndigo/ui-web`, apps
`20-ndigo-ui-lab` and `22-ndigo-ui-storybook` do, and `07-ndigo-island`
consumes copied registry source (theme tokens plus `nd-button`/`nd-input`
CSS, tracked in its `ui.lock.json`). The root `registry.json` includes
nothing but the UI registry.

## Decision

### D-1 — ndigo-ui leaves the monorepo for its own adjacent project

The design system moves to its own project beside this repository
(`~/Workspace/ndigo-ui`): `@ndigo/ui`, `@ndigo/ui-web`, the registry and its
`registry.json`, tokens and themes, the UI lab, the storybook, the
`ndigo-ui` agent skill, and its documentation source. It owns its packages,
release cadence, registry hosting, and docs.

The move is a relocation, not a redesign. AD-95's design decisions (D-1
curated set, D-2 Zag behaviour, D-3 registry distribution, D-4 token
contract, D-6 conformance, D-7 intake, D-8 licence policy) and AD-106's
visual-application layer travel with it and remain that project's
authority; this record supersedes only the _location_ premise, that the
design system lives in this repository.

### D-2 — This repository focuses on integrating UI component libraries

The framework's UI surface is the integration contract: the Web Component
bridge (`@ndigo/view-webcomponent`), the browser platform
(`@ndigo/platform-web`), theme negotiation and its route attributes, the
view engines (`view-ejs`, `view-toon`, `view-webcomponent`), and the
library-agnostic registry client in `@ndigo/cli`. ndigo ships no visual
design system and no components. Guide 21
([Component Integration](../guides/component-integration.md)) returns to
"choose a component library" as its primary shape, with a worked
third-party example (Web Awesome) and ndigo-ui as one recommended option
documented from the ndigo-ui project.

### D-3 — ndigo-ui is a preferred consumer, never a layer

ndigo-ui integrates through the same contract as any other Web Component
library or copy-in registry. The dependency direction is one-way:
ndigo-ui depends on published `@ndigo/*` packages; nothing here depends on
`@ndigo/ui`. `@ndigo/ui-web`, which needs `@ndigo/context`,
`@ndigo/platform-web`, and `@ndigo/router`, consumes them as published
versions exactly like an external application. Scaffolding may offer
ndigo-ui as the recommended `--ui` choice once the separate project is
available, without making it a framework dependency.

### D-4 — AD-106's split stays; only the visual-application location changes

AD-106 remains in force. The framework keeps negotiation: `ThemeSource`,
`ThemeResolver`, `normalizeThemeName`, the router's `data-theme` /
`data-color-scheme` attributes, and the platform resolvers. The visual
application (`resolveVisualTheme`, `themeToCss`, `applyTheme`,
`connectBrowserTheme`) moves with the design system. The neutral contract
between them is the theme name, which is why this split survives the move
without a new interface.

### D-5 — Registry hosting and agent content follow the design system

The root `registry.json` moves out with the UI registry. `ndigo-site`'s
`/r/*` endpoints, the UI catalogue pages, the generated `@ndigo/ui` /
`@ndigo/ui-web` API reference, and the `ndigo-ui` skill reference become the
ndigo-ui project's responsibility (the site decides whether to serve the
registry from the new project or redirect). The CLI stays a generic client:
it installs from whichever registry a project configures, and no built-in
default points at this repository. The `a2ui` capability follows the
registry it renders.

### D-6 — Sequencing

The extraction is its own tracked work in the new project. This repository
removes the packages, the two apps, the root registry, aliases, scripts, and
agent-content entries in the change that switches the remaining references
(`tsconfig.spec.json`, `vitest.aliases.ts`, `knip.json`, `package.json`).
Until the new project is ready, AD-95 stays operative in this checkout;
`07-ndigo-island` keeps its vendored copies either way.

## Consequences

- **Independent releases.** The design system ships on its own cadence, and
  the UI SDK work (#550–#555) no longer blocks or shapes this repository's
  releases.
- **The framework's UI story becomes plural.** Guides document integrating
  any Web Component library, a React/Vue UI through a view engine, or a
  copy-in registry; ndigo-ui is one recommended consumer rather than the
  default answer.
- **ndigo-site impact.** Roughly 43 catalogue pages carry
  `https://ndigo.dev/r/<item>.json` install commands, 54 API pages are
  generated from the two packages, and `reference/skills.md` names
  `@ndigo/ui`. The site's `src/styles/tokens.css` (the brand source AD-95
  cited) becomes a cross-project token contract rather than an in-repo one.
- **Workspace shrinks.** Two packages and two apps leave; root tooling
  loses the registry include, the `ui:a2ui-map` scripts, four path aliases,
  and the knip entry.
- **07-ndigo-island** keeps working from its vendored source; re-syncing its
  UI items now requires pointing at the new registry or dropping to plain
  CSS.
- **Agent content** loses the `ndigo-ui` skill here and gains it in the new
  project's content set; the a2ui capability's templates install from the
  relocated registry.
- **Brand ownership leaves the framework.** This repository no longer owns
  the visual language; that is deliberate, and it keeps the framework
  colourless as AD-69 originally intended.

## Revisit trigger

ndigo-ui reaches a stable release and this repository wants it as a default
in scaffolding (`create-ndigo-app --ui`), or the integration contract proves
insufficient to adopt a component library without a bundled one.

## Evidence

- Dependency audit at HEAD (2026-12-13): `@ndigo/ui` is required only by
  `packages/ndigo-ui-web`, `apps/20-ndigo-ui-lab`, and
  `apps/22-ndigo-ui-storybook`; `apps/07-ndigo-island` consumes copies via
  `ui.lock.json`. Root `registry.json` includes only
  `packages/ndigo-ui/registry.json`.
- AD-95 (owned design system), AD-106 (theme model split), AD-69 (component
  integration contract).
- Open UI SDK-dependent work: #550, #551, #552, #553, #554, #555.
- ndigo-site: `src/content/docs/ui/*` (catalogue), `reference/api/ndigo-ui*`
  (generated), `reference/skills.md`.
