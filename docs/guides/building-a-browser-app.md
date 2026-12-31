# Building a Browser App

Browser apps run the same dependency container as server apps — the same
configuration classes, entries, controllers, parameter binding, and view
resolution — with a browser runtime in place of the HTTP server: hash routing,
in-page dispatch, and web-component rendering. The createWebApplication preset
wires that runtime in one call.

Reference applications (monorepo only): [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views)
(views and resolver chains) and [apps/19-ndigo-hn](https://github.com/ndigo/ndigo/tree/main/apps/19-ndigo-hn)
(routing, services, offline cache, deep links).

**Use for:** your first Ndigo browser app — hash routing, in-page dispatch, web-component views.

**Not for:** server apps ([Building a Node API](building-a-node-api.md)). For islands or micro frontends, see [Signals & Islands](signals-and-islands.md) and [Micro Frontends](micro-frontends.md).

**Audience:** Browser application developers · **Prerequisites:** Workspace bootstrapped; [Building a Node API](building-a-node-api.md) concepts recommended · **Reference app (monorepo only):** [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views), [apps/19-ndigo-hn](https://github.com/ndigo/ndigo/tree/main/apps/19-ndigo-hn)

## What you'll learn

- Bootstrap a browser app with `createWebApplication`.
- Wire hash routing, in-page dispatch, and DOM view targets.
- Register app-specific tokens, services, and router interceptors.
- Test the app through the `bootWebApp` harness.

## 1. Bootstrap: `createWebApplication`

```ts
import { createWebApplication } from '@ndigo/platform-web';
import { AppConfiguration } from './app-configuration';
import './app-view'; // side effect: registers the `app-view` custom element

const app = await createWebApplication([AppConfiguration]);
// app.context    — the refreshed DI container (every entry stays reachable)
// app.dispatcher — the BrowserDispatcher, strategies initialized
// app.router     — the HashRouter driving navigation
// app.viewTarget — the DOM view target routes render into
// app.destroy()  — tears down the router, view target, and context
```

The preset composes, it does not replace:

- registers `WebAutoConfiguration` plus your sources (`platform: false`
  leaves the platform out);
- builds the environment from `BrowserEnvironment` — `VITE_`-prefixed
  `import.meta.env` keys arrive as the `importMetaEnv` source — and
  applies `profiles` / `properties`;
- resolves `root` (an element or an element id, default `#app`) and
  creates the `DOMElementViewTarget` (`eventMap` bridges DOM events to
  context events) — this is the **fallback** region, used when no targeter
  chooses another destination;
- creates the `BrowserDispatcher` (strategies initialized from the
  context) and the `HashRouter` that dispatches routes to it, and
  registers them under `VIEW_TARGET` / `DISPATCHER` / `ROUTER`;
- installs the `interceptors` you pass on the router;
- installs the `viewTargeters` you pass **before** strategy initialization,
  so the dispatcher's chain is the configured one;
- runs `beforeNavigate(app)`, then performs the first navigation:
  `initialPath` defaults to the path the URL already addresses, so a
  reload of `#/item/123` restores that route (`autoNavigate: false`
  skips it and navigation becomes yours to drive);
- runs `afterNavigate(app, route)` after each committed navigation's view has
  rendered (initial navigation, `router.navigate()`, `hashchange`/back-forward,
  and `refresh`). Interceptor `postHandle`/`afterCompletion` run earlier,
  around route commit and before the view renders, so use `afterNavigate` for
  focus and page-title updates.

**The no-hash default.** When the URL carries no hash, the first navigation
goes to `/` (`currentHashPath()`). An app whose routes start at `/app` should
pass `initialPath: '/app'` (or set `autoNavigate: false` and navigate itself).

**Hash vs history routing.** The preset hardcodes `HashRouter`, so client paths
live after the `#` (`#/app`, `#/app/:id`) while the server path stays `/app`.
`BrowserRouter` (same package) uses the History API for clean `/app/:id` URLs,
but the preset has no router option: using it means composing the pieces
yourself (`WebAutoConfiguration` + `BrowserDispatcher` + `DOMElementViewTarget`

- `new BrowserRouter(callback)`) and serving your HTML shell for every app path
  so a hard reload still resolves. `@ndigo/platform-web`'s README documents the
  full option table and both routers.

The manual path stays fully supported — it is what the preset replaced:

```ts
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { BrowserDispatcher, HashRouter, WebAutoConfiguration } from '@ndigo/platform-web';
import { DOMElementViewTarget } from '@ndigo/view-webcomponent';

const context = new MetadataConfigApplicationContext('my-app');
context.register(WebAutoConfiguration);
context.register(AppConfiguration);
context.refresh();
// then create the view target, dispatcher, and router by hand
```

The preset uses `DOMElementViewTarget` for the root. For isolated surfaces
(shadow DOM, an iframe, a micro-frontend host) construct
`ShadowRootViewTarget` or `IframeViewTarget` (from `@ndigo/view-webcomponent`)
instead and register it as `VIEW_TARGET` — see [Views & Content Negotiation §7](views-and-content-negotiation.md).

To fill **several** regions on one page, keep the root as the fallback and add
targeters — either through the preset or in a configuration:

```ts
import { NameViewTargeter, RouteViewTargeter } from '@ndigo/view-webcomponent';

await createWebApplication([AppConfiguration], {
    viewTargeters: [
        new NameViewTargeter({ shell: '#app', footer: '#site-footer' }),
        new RouteViewTargeter({ 'report/**': '#sidebar' }),
    ],
});
```

Targeters are ordered and first-match-wins, use the view name / route / a
route attribute, and decline to the root when nothing matches. To fill several
regions from one layout route, fan out fragment routes with
`dispatchViewRegions` in `afterNavigate` so guards run for every fragment — see
[View Targeting §6](view-targeting.md#7-multi-region-layouts).

## 2. Configuration and routes

Browser `@configuration` classes and `@routeMapping` controllers are the
same as on Node ([Building a Node API](building-a-node-api.md)); the handler mapping, argument resolvers, and
view-resolver chain come from `WebAutoConfiguration`.

```ts
@configuration
export class AppConfiguration {
    @entry()
    appController() {
        return new AppController();
    }
}
```

Views are web components: `@tagMapping('app-view')` registers the
element, and the resolver chain maps a view name (the tag name) to it, so
a controller can return `new ModelAndView('app-view', model)`.

**Import the view modules before the first navigation.** `@tagMapping` runs
when its module is evaluated, and the preset dispatches its first route as soon
as `createWebApplication` resolves. A view name whose tag is not registered yet
resolves to an unupgraded element: the model assignment is an expando and the
component never renders. Importing the view modules at the top of the entry module
(or passing `autoNavigate: false` and navigating after they load) guarantees the
ordering.

Route interceptors (`RouterInterceptor`: `preHandle` / `postHandle` /
`afterCompletion` — the same contract as server-side router
interceptors) ride the `interceptors` option; late registration goes
through `app.router.addInterceptor(...)`.

### Post-render navigation and focus

`postHandle` and `afterCompletion` run during route commit, before the
router callback renders the view. They are the right place for route-state
updates (guards, diagnostics), not for DOM focus. For accessibility focus and
page-title updates use the preset's `afterNavigate(app, route)` hook, which
runs after `dispatcher.dispatch(route)` resolves and the view target has
committed:

```ts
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

See [Accessibility](accessibility.md#5-ssr-hydration-and-islands) for the
complete route-change focus guidance, including open shadow roots.

## 3. App-specific state and services

Entries are plain entries; cross-entry reads go through `ContextToken`s so a
rename cannot silently miss ([apps/19-ndigo-hn/src/app/hn-tokens.ts](https://github.com/ndigo/ndigo/blob/main/apps/19-ndigo-hn/src/app/hn-tokens.ts)):

```ts
export const APP_SERVICE = new ContextToken<AppService>('appService');

@configuration
export class AppConfiguration {
    readonly #service = new AppService();

    @entry(APP_SERVICE)
    appService() {
        return this.#service;
    }
}
```

The preset's hooks cover the edges: `beforeNavigate` runs once the
runtime is wired (tokens set) and before the first dispatch — the place
for post-boot setup; `afterNavigate` runs after every rendered navigation —
the place for focus and title updates; `autoNavigate: false` plus
`app.router.navigate(path)` gives programmatic navigation; `app.destroy` is
the teardown (it is idempotent, and the router stops listening immediately).

The preset's router callback returns the dispatcher's promise, so
`await app.router.navigate(path)` resolves **after** the handler ran and
the view rendered — an assertion right after the await sees the DOM.

## 4. Theme bootstrap

A browser app picks up its visual theme with one call. `@ndigo/ui-web` resolves
the `theme` cookie first, then `prefers-color-scheme`, then the default you
pass; applies the winning theme to the document; and persists later switches:

```ts
import { connectBrowserTheme } from '@ndigo/ui-web';

const theme = connectBrowserTheme(context, { themeName: 'ndigo-dark' });

themeSelect.addEventListener('change', () => theme.setTheme(themeSelect.value));
```

A full-stack app resolves the same cookie per request and renders `data-theme`,
so applying it again on boot is idempotent. [UI Components & Integration](component-integration.md) covers precedence, custom
themes, and Tailwind interop.

## 5. Lowering decorators

TC39 (stage-3) decorators are syntax browsers cannot parse, and Vite 8's Oxc
transform passes them through unchanged. `@tagMapping`, `@reactive`, `@signal`
and friends therefore need a lowering step in any browser bundle. esbuild
lowers standard decorators for any target below `esnext`; run it as a `pre`
Vite plugin for both `build` and `dev` — and in `vitest.config.ts`, because
Vitest transforms through the same Vite pipeline:

```ts
// vite.config.ts (same plugin in vitest.config.ts)
import { defineConfig } from 'vite';
import { transform } from 'esbuild';

const lowerDecorators = () => ({
    name: 'lower-decorators',
    enforce: 'pre',
    async transform(code: string, id: string) {
        const file = id.split('?')[0];
        if (!/\.(?:[cm]?ts|tsx)$/.test(file) || !/^\s*@|[{(;]\s*@/m.test(code)) {
            return null;
        }
        const result = await transform(code, {
            loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
            target: 'ES2022',
            sourcemap: true,
        });
        return { code: result.code, map: result.map ?? null };
    },
});

export default defineConfig({ plugins: [lowerDecorators()] });
```

Add `esbuild` as a dev dependency if the bundler does not already provide it.
Only your TypeScript sources need this: the framework packages ship compiled
`lib/` output, where `tsc` has already lowered decorators into helper calls.

The ndigo repository itself uses
`scripts/vite-plugin-lower-decorators.mjs` (same shape, plus a workspace-source
filter) in every browser app's Vite and Vitest configs.

## 6. Testing

The `@ndigo/test` harness boots a browser app without a DOM root
(`MemoryViewTarget`) and drives dispatches through `MockWebClient` —
the preset deliberately stays out of it, because production composition
and the test double are different jobs:

```ts
import { bootWebApp, MockWebClient, installSynchronousAnimationFrames } from '@ndigo/test';
import { AppConfiguration } from '../src/app-configuration';

installSynchronousAnimationFrames(); // rAF never fires in jsdom
const app = await bootWebApp([AppConfiguration]);
const browser = new MockWebClient(app);
const render = await browser.dispatch('/');
```

Every generated browser app also ships a bundle guard (`test/bundle.spec.ts`)
that parses the built entry and rejects raw TC39 decorators — run it via
the app's `test` script (`vite build && vitest run`).

## See also

- [Building a Node API](building-a-node-api.md) — the server twin
  of this guide, including the deployment topology notes.
- [Browser Authentication & OIDC](browser-authentication-and-oidc.md) —
  client auth and the OIDC flow.
- [Signals & Islands](signals-and-islands.md) — reactive state and
  island hydration.
- [UI Components & Integration](component-integration.md) —
  theming, theme selection, and component libraries.
- [Micro Frontends](micro-frontends.md) — composing
  feature contexts.
- [Application Conventions](application-conventions.md) — file layout
  and naming for the `apps/NN-ndigo-<slug>` ladder.
- [`@ndigo/platform-web`](../../packages/ndigo-platform-web/README.md) — the full
  browser platform surface.
