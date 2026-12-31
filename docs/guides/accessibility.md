# Accessibility

Accessibility is a property of the rendered page, not a library feature. Ndigo
supplies the primitives — semantic HTML, form-associated custom elements,
declarative-shadow first paint, and a component-conformance checklist — but every
app still has to keep its landmarks, focus, labels, and keyboard paths intact.

This guide is the working checklist: what the framework guarantees, what the
component libraries must prove, and how to test it.

**Use for:** keeping landmarks, focus, labels, and keyboard paths intact.

**Not for:** replacing a manual accessibility audit or design review.

**Audience:** Browser application developers · **Prerequisites:** Guides [Building a Browser App](building-a-browser-app.md) and [UI Components & Integration](component-integration.md) · **Reference app (monorepo only):** [apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island), [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic)

## What you'll learn

- Start from semantic HTML and a landmark/skip-link baseline.
- Manage focus for dialogs, menus, and route changes.
- Wire labels, help text, errors, and FACE controls correctly.
- Respect reduced motion, RTL, and logical properties.
- Keep accessibility through SSR, hydration, and islands.
- Test with axe plus explicit keyboard assertions.

## 1. Start with semantics

No amount of ARIA repairs a page without structure. Use native elements first:

```html
<a class="nd-skip-link" href="#nd-main">Skip to content</a>
<header>…</header>
<nav aria-label="Primary">…</nav>
<main id="nd-main" tabindex="-1">…</main>
<footer>…</footer>
```

- **One `<main>`** per page, with an `id` the skip link targets.
- **Landmarks** (`header`, `nav`, `main`, `footer`) with an `aria-label` when
  more than one of the same kind exists.
- **One `<h1>`**, then a logical heading order; do not choose heading levels by
  size.
- **Buttons for actions, links for navigation.** A clickable `<div>` is a bug
  even if it works with a mouse.
- **The skip link** is the first focusable element and moves focus to `<main>`
  (`tabindex="-1"` makes the target focusable without adding it to the tab
  order).

A well-built app shell encodes this baseline and its test asserts the landmark,
skip-link, and heading contract. Use it as the starting point, not a substitute
for reviewing the actual page.

## 2. Keyboard and focus

Every interactive surface must be reachable and operable without a pointer:

- **Visible focus** — style `:focus-visible`, never remove the outline without
  a replacement. A design-system base layer should provide a tokenized focus ring.
- **No positive `tabindex`.** Let DOM order define the sequence.
- **Focus moves with context** — opening a dialog moves focus inside; closing
  it returns focus to the trigger; a route change moves focus to the new
  heading or main region (use the `afterNavigate` hook in [§5](#5-ssr-hydration-and-islands)).
- **Escape closes** transient surfaces; arrows navigate composite widgets.
- **No keyboard traps** except a modal dialog's intentional focus loop, which
  must still close with Escape.

A conformant dialog is the reference: the trigger gets
`aria-haspopup="dialog"`/`aria-expanded`, the content gets `role="dialog"`,
opening moves focus inside, Escape closes and restores focus to the trigger.
The menu uses roving highlight plus `aria-activedescendant` and typeahead; its
test asserts ArrowDown highlights the first item and the active descendant id.

```ts
// The contract the tests assert, not a replacement for the component.
trigger.focus();
trigger.click();
// focus is inside the dialog
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
// focus is back on the trigger
```

## 3. Forms, labels, and FACE

A form control needs a programmatic name, a state, and a description:

```html
<div class="nd-field">
    <label class="nd-label" for="email">Email</label>
    <input class="nd-input" id="email" name="email" type="email" aria-invalid="true" aria-describedby="email-error" />
    <p class="nd-error" id="email-error">Enter a valid email address.</p>
</div>
```

- **`label[for]` or a wrapping `<label>`** — placeholder text is not a label.
- **Help and error text** are referenced with `aria-describedby`; the error is
  not just red styling.
- **`aria-invalid="true"`** on the invalid control; keep the message in the
  DOM, not only in a toast.
- **Group related choices** in `<fieldset>` with a `<legend>`; use
  `aria-describedby` on the group when needed.
- **Do not disable submit to hide validation errors.** Keep the control
  focusable; report the error and move focus to the summary or first invalid
  field after submit.

FACE custom elements submit standard form data through
`AsFormAssociated`, so the server path is unchanged. The mixin accepts abstract
bases (`AbstractWebComponent`), handles `form.reset`, `<fieldset disabled>`,
and browser autofill, and exposes the typed FACE lifecycle callbacks
(`attributeChangedCallback`, `formResetCallback`, `formDisabledCallback`,
`formStateRestoreCallback`) on `FormAssociatedElement`. Expose `name` and
`value`, then let the platform do the rest.

```ts
import { AbstractWebComponent, AsFormAssociated } from '@ndigo/view-webcomponent';

class RatingInput extends AsFormAssociated(AbstractWebComponent) {
    set model(model: { score: number }) {
        this.value = String(model.score);
    }

    validate(): void {
        if (this.required && this.value === '') {
            this.setValidity({ valueMissing: true }, 'Choose a rating', this);
            return;
        }
        this.setValidity({});
    }

    render(): void {
        // render the rating UI; the host submits name/value
    }
}
```

For constraint validation, the mixin mirrors a native control:

- `required` reflects the `required` attribute; when true and the live value is
  empty, `validity.valueMissing` is reported with a default message.
- `setValidity(flags, message, anchor?)` sets constraint flags (mirrored to
  `ElementInternals.setValidity` when the host provides it; local state still
  works under jsdom); `setCustomValidity(message)` adds/clears a custom error.
- `validity` / `validationMessage` / `willValidate` expose the current state,
  and `checkValidity()` / `reportValidity()` fire `invalid` (the fallback also
  focuses the anchor) when invalid.

`formResetCallback` also runs from the mixin's `reset` listener on the owning
form, so `form.reset()` restores the authored default in browsers and jsdom.
Under jsdom, install `installFormAssociatedFixture()` from `@ndigo/test` for
`FormData`/validity participation (see [Testing](#7-testing)).

Do not wrap a native input in a custom element just to style it. Use the native
control when it already has the semantics; use FACE when the control is a real
composite (rating, combobox, tag input).

## 4. Motion, color, and direction

- **Reduced motion** — gate transforms, parallax, and long transitions behind
  `@media (prefers-reduced-motion: reduce)`. A reduced-motion user still needs
  the state change, just without the movement.
- **Color is not the only signal** — errors, required fields, and selected
  states need text/icon/ARIA, not just color.
- **Use documented variant names** — an unrecognized `data-variant` has no CSS
  rule and silently falls back to the component default, so the semantic color
  is lost. In ndigo-ui, `nd-alert` supports `info` (default), `success`,
  `warning`, and `danger` — not `error`. Run `ndigo ui view alert` (or read the
  installed README) for the list; use `danger` for error messages.
- **Contrast** — a design-system token suite should enforce AA (4.5:1) for every
  semantic foreground/background pair in every theme, including the
  high-contrast pair; component-specific colors still need a browser check.
  `data-color-scheme` lets the browser tint native widgets to match.
- **RTL/logical properties** — use `margin-inline`, `padding-inline`,
  `inset-inline`, and `text-align: start`; avoid hard-coded `left`/`right`.
  Test at least one component per library in `dir="rtl"`.
- **Zoom/reflow** — test at 200% zoom and a narrow viewport; content must not
  require horizontal scrolling.

## 5. SSR, hydration, and islands

Server rendering changes when focus and ARIA are applied:

- **First paint fallback** — the DSD fallback must carry the same semantics as
  the hydrated component (heading, label, role). A skeleton with unlabeled
  boxes is not an accessible fallback.
- **Name interactive custom elements in server markup** — a trigger can be
  plain HTML until hydration spreads its ARIA props. In ndigo-ui,
  `<nd-select>`'s trigger `<button data-part="trigger" type="button">` has no
  accessible name on first paint, so add `aria-label="Fruit"` (or visible
  text) in the server template; hydration enhances the name, it does not
  supply the first one.
- **Hydration must not steal focus.** Hydrating a root replaces event wiring,
  not the focused element; if a component re-renders on connect, preserve the
  active element and selection.
- **Route changes** — after navigation, move focus to the new `<h1>`/`<main>`
  and announce the page title; do not leave focus on the old link. In a
  `createWebApplication` shell, use the `afterNavigate(app, route)` hook: it
  runs after the dispatcher's render promise resolves, so the new view is
  already committed to the view target. `RouterInterceptor.postHandle` and
  `afterCompletion` run earlier — around route commit, before the router
  callback renders — so they cannot move focus reliably. `afterNavigate` fires
  for the initial navigation, `router.navigate()`, `hashchange`/back-forward,
  and `refresh`:

    ```ts
    import { createWebApplication } from '@ndigo/platform-web';

    const app = await createWebApplication([AppConfiguration], {
        afterNavigate: (app, route) => {
            const container = app.viewTarget.container;
            const target = container.querySelector<HTMLElement>('h1') ?? container.querySelector<HTMLElement>('main');
            if (target) {
                if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
                target.focus();
            }
            document.title = target?.textContent?.trim() || route.path;
        },
    });
    ```

    If the view renders inside an open shadow root, query through the host's
    `shadowRoot` (or render a focusable heading in light DOM).

- **Live regions** — SSE/signal updates that matter to the user should announce
  through an `aria-live` region; do not announce every tick.
- **Islands** — each island is a component boundary; its fallback and hydrated
  state must expose the same accessible name and role.

## 6. Vetting a component library

The checklist's accessibility gate is not optional:

- Keyboard-operable on the components you actually use (not just claims).
- Axe-clean on a representative fixture.
- Focus visible and managed for overlays/menus.
- Labels/roles for composites; form controls participate in native forms.
- Reduced-motion and logical-property support.
- No shadow-piercing hacks required for theming or focus styles.

The ndigo-ui design system ships a conformance suite for its registry items
(axe, keyboard, focus, reduced motion, landmark/skip-link contract), from its
own project. For any library, require the same evidence and add the axe/keyboard
fixtures to your
own tests. A component that fails a gate is not made accessible by a wrapper.

## 7. Testing

Two layers, both required:

1. **Automated axe** — run `runAxe` from `@ndigo/test` over a fixture per
   component/surface. `@ndigo/test` bundles `axe-core` (no separate package or
   capability install is needed; the app templates already depend on
   `@ndigo/test`, and the consumer mirror ships its tarball). `runAxe` disables
   the layout-dependent `color-contrast` and `region` rules for jsdom; run the
   full rule set in a real browser or Playwright for the release gate.
2. **Explicit behavior tests** — focus moves, Escape restores, arrows navigate,
   typeahead selects, invalid fields link to errors, the skip link targets
   `<main>`. These are assertions, not screenshots.

```ts
// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { runAxe } from '@ndigo/test';

test('the screen is axe-clean', async () => {
    document.body.innerHTML = `
        <main>
            <h1>Incidents</h1>
            <button type="button">New incident</button>
        </main>
    `;
    const results = await runAxe(document.body);
    expect(results.violations).toEqual([]);
});
```

`runAxe(context, options)` merges option overrides over the jsdom defaults
(including per-rule overrides); `import { axe } from '@ndigo/test'` exposes the
underlying `axe-core` engine when a test needs a custom reporter or real-browser
run. The app templates list `axe-core` directly too, so a custom fixture can
also use the native `axe-core` API; apps that only depend on `@ndigo/test` get
it transitively through the harness export.

A manual pass is still required for the things automation cannot see: screen
reader announcements, focus order in context, zoom/reflow, and real contrast.
Test with one desktop screen reader and one mobile screen reader before a public
release.

### FACE controls under jsdom

jsdom 31 provides `attachInternals()` but not FACE form participation:
`ElementInternals` lacks `setFormValue`/`setValidity`/`form`, `new FormData(form)`
omits custom elements, `form.elements` excludes them, and `form.reset()` does
not invoke `formResetCallback`. Install the fixture from `@ndigo/test` and
append the form to `document.body` so the mixin's `connectedCallback` binds the
reset listener:

```ts
// @vitest-environment jsdom
import { afterAll, beforeAll, expect, test } from 'vitest';
import { installFormAssociatedFixture } from '@ndigo/test';
import '../src/rating-input'; // defines <rating-input> with AsFormAssociated

let restore: () => void;
beforeAll(() => {
    restore = installFormAssociatedFixture();
});
afterAll(() => restore());

test('rating input submits and resets', () => {
    const form = document.createElement('form');
    form.innerHTML = '<rating-input name="rating" value="5"></rating-input>';
    document.body.append(form);
    const input = form.querySelector('rating-input') as HTMLElement & { value: string };

    input.value = '9';
    expect(new FormData(form).get('rating')).toBe('9');
    expect([...form.elements]).toContain(input);

    form.reset(); // restores the authored default through the mixin
    expect(input.value).toBe('5');

    form.remove();
});
```

The fixture adds `form`/`labels`/`setFormValue`/`setValidity` to
`ElementInternals`, wraps `FormData` and `form.elements` to include associated
FACE elements, and restores the original jsdom APIs when its restore function
runs. Real browsers provide the native behavior; keep a browser probe for the
release gate.

## 8. Pitfalls

- **ARIA is a patch, not a substitute.** Prefer native elements; a `role` on a
  `div` does not add keyboard behavior.
- **Placeholder-as-label.** It disappears and is not a programmatic name.
- **Removing focus outlines.** Replace them with a visible ring, not `none`.
- **Hiding errors in toasts.** Keep the message associated with the field.
- **Hydration that remounts the focused element.** Preserve focus across
  connect/update.
- **Disabled submit as validation.** It prevents the user from discovering why.
- **Color-only state.** Add text/icon/ARIA.
- **One axe run on the home page.** Audit the components and states you ship,
  including dialogs/menus open.

## See also

- [UI Components & Integration](component-integration.md) — the vetting checklist
- [Forms End-to-End](forms-end-to-end.md) — labels, errors, PRG
- [Views & Content Negotiation](views-and-content-negotiation.md) — first paint and view targets
- [Signals & Islands](signals-and-islands.md) — hydration
- [UI catalogue](https://ndigo.dev/ui) — the design system's registry and conformance docs
- [`@ndigo/view-webcomponent`](../../packages/ndigo-view-webcomponent/README.md) — FACE and hydration
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/) — the conformance target
- [WAI-ARIA](https://www.w3.org/TR/wai-aria/) — the roles and states used here
