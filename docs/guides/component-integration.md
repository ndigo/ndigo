# UI Components & Integration

Ndigo ships **no UI library**. The framework owns the bridge to the Web
Component ecosystem — declarative shadow DOM first paint, form association,
hydration, view resolution, theme negotiation — and an application chooses its
components. The first-party design system, **ndigo-ui**, lives in its own
project and is the recommended choice when you want the Ndigo look, but it is a
normal consumer dependency: the framework does not depend on it.

This guide covers adopting a Web Component library (Web Awesome is the worked
example) and the framework-owned pieces around it. For ndigo-ui itself
(tokens, themes, the copy-in registry), see the ndigo-ui project documentation
and the catalogue at [ndigo.dev/ui](https://ndigo.dev/ui).

**Use for:** choosing and integrating a UI library with Ndigo's Web Component bridge.

**Not for:** building custom view engines ([Custom View Engines](custom-view-engines.md)) or the design-system catalogue.

**Audience:** Browser application developers · **Prerequisites:** [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island)

## What you'll learn

- Choose between a third-party Web Component library, ndigo-ui, and a view-engine UI.
- Install registry items with the `ndigo ui` or shadcn registry channel.
- Keep the framework and your app independent of any one UI library.
- Vet a third-party library and render its first paint safely.
- Wire forms, theming, i18n, and CSP without wrappers.

## 1. Choose a strategy

| Strategy                              | Use when                                                            | Cost                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **ndigo-ui** (separate project)       | You want the Ndigo design language and a copy-in registry           | Install from its registry; you own the source (`ndigo ui add`)                       |
| **Third-party Web Component library** | You already have a design system (Web Awesome, Shoelace, Lit-based) | You own the adoption/fallback/i18n work; the framework stays library-free            |
| **View-engine UI** (React/Vue/Svelte) | The UI is a full framework app or a React design system             | You implement or adopt a view engine ([Custom View Engines](custom-view-engines.md)) |
| **Hand-rolled / native**              | Small surfaces, maximum control                                     | You build accessibility, forms, and theming yourself                                 |

The framework packages never import a UI library. Each application selects
independently, and two apps in one monorepo may choose differently.

## 2. The registry channel

The CLI is a generic shadcn-registry client: it installs from whichever
shadcn-compatible registry you configure. The Ndigo design system publishes one
at `https://ndigo.dev/r/registry.json`, and any other registry works the same
way.

In a checkout with the CLI available:

```bash
ndigo ui init apps/my-app --registry https://ndigo.dev/r/registry.json
ndigo ui add button input field --dir apps/my-app
```

In a checkout without the CLI on `PATH`, use `node packages/ndigo-cli/bin/run.js ui ...`.
`ui init` writes `ndigo.ui.json` with the registry source and aliases
(`@ui` → `src/ui`, `@lib` → `src/lib`, `@components` → `src/components`,
`@hooks` → `src/hooks`). `ui add` resolves registry dependencies, writes the
files, installs each item's `README.md` markup contract beside its first target,
records a SHA-256 per file and the README path in `ui.lock.json`, and installs
the item's npm dependencies. Use `--skipInstall`, `--dryRun`, and `--overwrite`
as needed. The installed README is the offline contract for the element's
attributes, events, methods, and keyboard/ARIA behavior; `ndigo ui view <item>`
reads it without a registry or network connection. `ndigo ui catalog --json`
likewise resolves the installed `@ndigo/ui` package's
`node_modules/@ndigo/ui/registry.json` first, so agents can read the installed
component vocabulary offline even when `ui.lock.json` records a stale
source-checkout path.

For an item that is not installed yet, `ndigo ui view <item> --registry <source>`
prints its metadata, file targets, README markup contract, valid `data-variant`
names (from the README table and CSS selectors), and the contents of any `.html`
markup files. For example,
`ndigo ui view app-shell --registry node_modules/@ndigo/ui/registry.json`
streams the block markup without opening the package tree by hand; `--json`
includes the markup under `files[].content` and the valid names under
`variants`.

Variant names are part of the markup contract, not free-form. A `data-variant`
value with no matching CSS rule silently falls back to the component default:
`nd-alert` accepts `info` (default), `success`, `warning`, and `danger` — there
is no `error` variant, so use `danger` (or a field-level error summary) for
errors. Check `ndigo ui view <item>` before inventing a variant name.

External applications can use the shadcn channel directly. Configure the
namespace in `components.json`:

```json
{
    "registries": {
        "@ndigo": "https://ndigo.dev/r/{name}.json"
    }
}
```

Then install an item:

```bash
npx shadcn@latest add @ndigo/code-block
```

The direct URL works without configuration:
`npx shadcn@latest add https://ndigo.dev/r/code-block.json`. Browse the
catalogue at [ndigo.dev/ui](https://ndigo.dev/ui) for the item list, install
commands, targets, and READMEs.

Agents can run `ndigo ui mcp --dir <app> --registry <source>` to expose the same
registry over MCP. The server provides `list_items`, `search_items`, `get_item`,
`get_catalog`, `install_items`, and `validate_registry`; installs plan by
default (`dryRun: false` writes), `get_item` includes the item README and falls
back to the installed copy offline, and `--readOnly` omits the install tool.

Ownership rules for any copy-in registry:

- **Installed source is yours.** Read it, edit it, and keep it in your repo;
  updates are deliberate (`ui add --overwrite`), not automatic.
- **A registry is not a runtime.** The package behind it may ship tokens or CSS;
  the element code is copy-in.
- **Conformance precedes a component**: axe-clean, keyboard/focus contract,
  logical properties for RTL, reduced motion, light-DOM or DSD first paint, form
  participation, and a measured gzip budget.
- **A design system knows no consumer.** Site adapters and framework-specific
  blocks live outside the package; a reusable integration becomes an opt-in
  registry item, never a core dependency.

## 3. Library independence

The contract is the Web Component, not the library:

- The framework imports no UI package. `@ndigo/platform-web` and
  `@ndigo/view-webcomponent` provide the bridge, not components.
- ndigo-ui is optional and external; uninstalling it leaves a working app.
- A third-party library is an **application** dependency; the framework packages stay library-free.
- A view engine (React/Vue) is a presentation choice, not a framework
  dependency. [Custom View Engines](custom-view-engines.md) covers adding one.

This is the difference between “the framework recommends a library” and “the
framework requires a library”. Keep the app's imports at the component boundary
so swapping libraries is a localized change.

## 4. Choosing a third-party library

Reuse the checklist and record the evidence with the selection:

| #   | Criterion     | Gate                                                                  |
| --- | ------------- | --------------------------------------------------------------------- |
| 1   | License       | OSI-approved; commercial tiers optional                               |
| 2   | DSD/SSR       | Real shadow content server-renders, or the fallback pattern covers it |
| 3   | FACE/forms    | Controls submit standard name/value form data                         |
| 4   | Accessibility | Keyboard + axe-clean on the components you use                        |
| 5   | Theming       | CSS custom properties, no shadow-piercing hacks; logical properties   |
| 6   | i18n          | Chrome strings localizable                                            |
| 7   | Packaging     | ESM, per-component imports, tree-shakable, no global side effects     |
| 8   | Maintenance   | Recent releases, multiple maintainers, responsive issues              |
| 9   | Bundle budget | Measured per-component cost fits the budget                           |
| 10  | Wrapping      | Usable without per-component wrappers                                 |

If a library fails a gate, use it as inspiration, not as a dependency. The
framework's preference is a library that passes the gates, not a particular
brand.

## 5. Using components directly

Import the components you use by their per-component path and let the import
register the element — no wrapper, no facade (Web Awesome example):

```ts
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/input/input.js';

const input = document.createElement('wa-input');
input.setAttribute('name', 'text');
input.setAttribute('label', labels.inputLabel);
input.setAttribute('required', '');

const submit = document.createElement('wa-button');
submit.setAttribute('type', 'submit');
```

The same rule applies to ndigo-ui: native-first items are CSS over platform
elements, behaviour elements are copy-in modules. Attributes and events are the
API; do not build a per-component wrapper that hides them.

## 6. First paint

Third-party components cannot portably server-render yet. The portable pattern
is the island one: the server renders a **derived fallback** (skeleton or the
same model) into a declarative shadow root, and the component's first client
render replaces it in place:

```ts
import { IslandView } from '@ndigo/view';

const island = new IslandView('todo-app', { shadowHtml: renderTodoFallback(model) });
```

Light-DOM element libraries (ndigo-ui among them) are different: server markup
is the first paint, and the element upgrades it in place. The island pattern
still applies when the server and client models must match. For third-party
libraries, keep the fallback derived from the same model so the swap is
invisible.

Server-rendered custom-element markup must already carry the accessible name
and semantics that hydration would add. Zag spreads trigger ARIA props only on
connect, so an `<nd-select>` trigger authored as
`<button data-part="trigger" type="button">` has no accessible name at first
paint. Give the trigger a server-side `aria-label` (and keep the visible
`[data-part="label"]`) in the template:

```html
<button data-part="trigger" type="button" aria-label="Fruit">
```

Hydration enhances the name; it does not supply the first one. See
[Accessibility](accessibility.md) for the SSR checklist.

## 7. Forms

Keep the existing binding + Zod path (guides [Argument Binding](argument-binding.md)/[Request Validation](request-validation.md)/[Forms End-to-End](forms-end-to-end.md)) and let the control
submit ordinary name/value pairs:

- Native-first controls are CSS over native elements, so they submit standard
  data automatically.
- Controls that render hidden native inputs should stay in the markup and let
  the form serialize them.
- A control that exposes its value only through an element API needs a native
  input when the form must submit it.
- A custom form control can use `AsFormAssociated(Base)` (including abstract
  bases such as `AbstractWebComponent`) from `@ndigo/view-webcomponent` when a
  hidden input is not appropriate; it exposes FACE validity (`required`,
  `setValidity`, `validity`, `checkValidity`, `reportValidity`) alongside the
  typed lifecycle callbacks.
- Web Awesome controls are FACE; set `name` and let the form serialize them.
- Do not add a second binding path per component library. If a control cannot
  submit standard form data, it fails the vetting gate.

## 8. Theming and i18n

- **Design-system or third-party** — theme through the library's CSS custom
  properties; map your brand tokens onto its variables at the app boundary.
- **i18n** — component chrome strings must be localizable. Pass the negotiated
  locale ([Internationalization & Content](i18n-and-content.md)) into the component's label/aria attributes; do not rely on hard-coded English defaults.
- **RTL** — require logical properties; test one component per library.

### Theme selection

A theme name travels the same path as a language: the transport supplies a
requested name, a resolver negotiates it once per request, and the dispatcher
writes the result onto `route.attributes.theme`. Application code reads the
negotiated name; it never reads a cookie or a header itself.

| Source               | Browser (`@ndigo/platform-web`) | Server (`@ndigo/platform-node`) |
| :------------------- | :------------------------------ | :------------------------------ |
| Explicit user choice | `theme` cookie                  | `Cookie` header                 |
| System preference    | `prefers-color-scheme`          | not visible                     |
| Fallback             | context default                 | context default                 |

A server-rendered shell reads the negotiated name from the route:

```ts
import { THEME_ATTRIBUTE } from '@ndigo/router';

const name = route.attributes?.[THEME_ATTRIBUTE] ?? 'ndigo-dark';
```

Applying that name to the document is the UI library's job. ndigo-ui's
`@ndigo/ui` provides `resolveVisualTheme`, `themeAttributes`, and `applyTheme`,
and its `@ndigo/ui-web` adapter provides `connectBrowserTheme` /
`setVisualTheme` (cookie-backed resolution, persistence, and a switcher
handle). A different library maps the negotiated name onto its own theme map.
The framework never imports either adapter; the neutral contract is the theme
name on the route.

## 9. CSP and bundle budget

If the library injects inline styles/scripts, extend the CSP explicitly
(`style-src`/`script-src` with a nonce or hash) rather than disabling CSP
([Security Hardening](security-hardening.md)). Budget per component: import only what the page uses, measure the
gzip delta, and record it with the component's selection notes. A library's
claimed size is not a measurement.

## 10. Web Awesome as a third-party example

[apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island) historically used Web Awesome and now
carries copied design-system sources; its history (issue #304) is the worked
example for moving a third-party library onto a copy-in design system:

1. Install the equivalent registry items (`theme`, `lib`, `button`, `input`, `field`, ...).
2. Replace `<wa-*>` with the native element or the design system's element, keeping `name`/attributes/events.
3. Map Web Awesome CSS variables onto the design system's tokens at the app boundary.
4. Remove the Web Awesome dependency and its per-component imports.
5. Re-check form submission, fallback markup, and the bundle delta.

Web Awesome stays in this guide as the vetting/fallback example, not as a current app dependency.

## See also

- [UI catalogue](https://ndigo.dev/ui) — browse and install registry items
- [Building a Browser App](building-a-browser-app.md) — the browser preset
- [Views & Content Negotiation](views-and-content-negotiation.md) — view contracts
- [Accessibility](accessibility.md) — the a11y gate and testing
- [Forms End-to-End](forms-end-to-end.md) — binding and validation
- [Security Hardening](security-hardening.md) — CSP
- [Custom View Engines](custom-view-engines.md) — React/Vue UI strategies
