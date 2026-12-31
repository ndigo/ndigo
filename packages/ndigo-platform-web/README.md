# @ndigo/platform-web

> Browser-specific platform integrations for Ndigo — argument resolvers, converters, and cookie helpers.

Ndigo Platform Web provides browser-specific platform integrations for Ndigo.

## Installation

```bash
pnpm add @ndigo/platform-web
```

## Getting Started

> **Note**: If you are using `@ndigo/boot` to launch your application in the browser, these resolvers and converters are registered automatically. Manual configuration is only required for custom setups.

```typescript
import {
    argumentValueConverters,
    configureArgumentValueConverterRegistry,
    Cookies,
    configureBrowserArgumentResolvers,
    configureCookieThemeResolver,
} from '@ndigo/platform-web';
import { GenericApplicationContext } from '@ndigo/context';

Cookies.set('theme', 'dark');
Cookies.get('theme');

const context = new GenericApplicationContext('app');
context.setThemeName('default');

// Register browser-specific method argument resolvers.
// - BrowserCookieValueMethodArgumentResolver
// - BrowserHistoryStateValueMethodArgumentResolver
// - BrowserSessionStorageValueMethodArgumentResolver
// - BrowserLocalStorageValueMethodArgumentResolver
// - BrowserDataBindingMethodArgumentResolver
configureBrowserArgumentResolvers(context);

// Use built-in converter presets per resolver type.
configureBrowserArgumentResolvers(context, {
    state: 'number',
    session: { optional: true, use: argumentValueConverters.boolean },
});

// Optional: provide an app-level converter registry.
configureArgumentValueConverterRegistry(context, {
    toInt: argumentValueConverters.number,
});

configureBrowserArgumentResolvers(context, {
    state: 'toInt',
    strictNamedConverterLookup: true,
});

// Register cookie-backed theme resolver strategy.
configureCookieThemeResolver(context, 'theme');
```

## Usage

### Browser application preset: `createWebApplication`

`createWebApplication(sources, init?)` builds the context (`WebAutoConfiguration`
plus your sources over `BrowserEnvironment`), wires the runtime and performs the
first navigation:

```ts
import { createWebApplication } from '@ndigo/platform-web';

const app = await createWebApplication([AppConfiguration]);
// app.context    — the refreshed DI container
// app.dispatcher — the BrowserDispatcher
// app.router     — the HashRouter
// app.viewTarget — the DOMElementViewTarget over the root
// app.viewTargeters
// app.destroy()  — tears the router, view target, and context down (idempotent)
```

Options (`WebApplicationInit`):

| Option           | Default                   | Meaning                                                                                                                                                            |
| :--------------- | :------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | `'ndigo-web-application'` | Context name                                                                                                                                                       |
| `root`           | `'#app'`                  | Element (or id, with or without `#`) the root view target renders into                                                                                             |
| `eventMap`       | `{}`                      | DOM event → application event map bridged by the view target                                                                                                       |
| `interceptors`   | `[]`                      | Router interceptors installed before the first navigation                                                                                                          |
| `viewTargeters`  | `[]`                      | Ordered view targeters installed before strategy initialization                                                                                                    |
| `initialPath`    | the hash path, else `'/'` | First navigation path                                                                                                                                              |
| `autoNavigate`   | `true`                    | Whether to perform the first navigation at all                                                                                                                     |
| `beforeNavigate` | —                         | Runs after the runtime is wired and before the first navigation                                                                                                    |
| `afterNavigate`  | —                         | Runs after each committed navigation's view has rendered (`(app, route)`) — use for focus/title management; interceptors' `postHandle` run before the view renders |
| `platform`       | `true`                    | Registers `WebAutoConfiguration`                                                                                                                                   |
| `profiles`       | —                         | Active profiles                                                                                                                                                    |
| `properties`     | —                         | Extra builder properties                                                                                                                                           |

`afterNavigate(app, route)` is the post-render hook: it runs after the
dispatcher's promise resolves (the view target has committed) for the initial
navigation, programmatic navigation, `hashchange`/back-forward, and `refresh`.
`RouterInterceptor.postHandle`/`afterCompletion` run earlier, around route
commit and before the view renders, so use `afterNavigate` for route-change
focus management and page-title updates:

```ts
const app = await createWebApplication([AppConfiguration], {
    afterNavigate: (app, route) => {
        const heading = app.viewTarget.container.querySelector<HTMLElement>('h1, main');
        heading?.focus();
        document.title = heading?.textContent?.trim() || route.path;
    },
});
```

**The hash path and the no-hash fallback.** The preset drives `HashRouter`, so routes live after `#`
(`/app` is `#/app`). With no hash in the URL, the first navigation goes to `'/'` — an app whose routes
start at `/app` should pass `initialPath: '/app'` (or navigate itself with `autoNavigate: false`).

**Hash vs history routing.** `HashRouter` needs no server support: every path is in the fragment.
`BrowserRouter` (also exported here) uses the History API (`pushState`/`popstate`) for clean `/app/:id`
paths, but the preset does not offer a router option — using it means composing the pieces yourself:
`WebAutoConfiguration` + `BrowserDispatcher` + `DOMElementViewTarget` + `new BrowserRouter(callback)`,
and serving your HTML shell for every app path so a hard reload resolves to the app.

### End-to-End Conversion Pattern

```typescript
import { GenericApplicationContext } from '@ndigo/context';
import {
    cookieValue,
    errorHandler,
    errorMapping,
    ParameterConversionError,
    routeMapping,
    parameters,
    historyStateValue,
} from '@ndigo/dispatcher';
import {
    argumentValueConverters,
    configureArgumentValueConverterRegistry,
    configureBrowserArgumentResolvers,
} from '@ndigo/platform-web';

const context = new GenericApplicationContext('app');

configureArgumentValueConverterRegistry(context, {
    toInt: argumentValueConverters.number,
});

configureBrowserArgumentResolvers(context, {
    state: 'toInt',
    strictNamedConverterLookup: true,
});

@routeMapping('/account')
class AccountController {
    @routeMapping('/summary')
    @parameters({
        amount: cookieValue('amount', { convertType: { source: String, target: Number } }),
        txCount: historyStateValue('txCount', { convertType: { source: String, target: Number } }),
    })
    summary(amount: number, txCount: number | null) {
        return { amount, txCount };
    }
}

@errorHandler
class GlobalErrorHandler {
    @errorMapping(ParameterConversionError)
    onConversionError(route, error: ParameterConversionError) {
        return { viewName: 'conversion-error', message: error.message };
    }
}
```

### Route Parameter Extractors

`@ndigo/dispatcher` route parameter extractors can now resolve browser-backed cookie, storage, and history-state values:

- `cookieValue(name)`
- `historyStateValue(name)`
- `sessionStorageValue(name)`
- `localStorageValue(name)`
- `dataBinderValue(source, Target?)` — whole-source binding for `query`, `cookie`, `session-storage`, `local-storage`

These are resolved at dispatch-time when compatible argument resolvers are registered in the application context.

### Optional Value Conversion

Resolver classes are constructed argument-less; conversion is applied at the
extractor level via `convertType` (or the `asNumber`/`asBoolean`/`asDate`/
`asJson` wrappers) for lightweight coercion (e.g. `string` → `number`/`boolean`)
while keeping parsing responsibilities in dedicated parser utilities:

```typescript
import { historyStateValue, asNumber } from '@ndigo/dispatcher';

const extractor = asNumber(historyStateValue('txCount'));
```

If a converter throws, resolvers wrap the failure in `ParameterConversionError`.
This allows error resolvers to map conversion failures to dedicated views consistently.

Built-in converter presets are exported as `argumentValueConverters`:

- `identity`
- `number`
- `boolean`
- `date`
- `json`

You can also supply named converter references in `parameters` extractor options:

```typescript
import { historyStateValue, routeMapping, parameters } from '@ndigo/dispatcher';

class AccountController {
    @routeMapping('/summary')
    @parameters({
        profileId: historyStateValue('profile.id', { convertType: { source: String, target: Number } }),
    })
    summary(profileId: number) {
        return profileId;
    }
}
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts), notably:

- **Preset** — `createWebApplication`, `WebApplicationInit`, `WebApplication`
- **Multi-region layouts** — `dispatchViewRegions(app, paths)` fans out guarded fragment routes from a layout route's `afterNavigate` hook without bypassing router interceptors
- **Routers** — `HashRouter` (hash paths, the preset's router), `BrowserRouter` (History API)
- **Runtime** — `WebAutoConfiguration`, `BrowserDispatcher`, `BrowserEnvironment`, `configureBrowserArgumentResolvers`, `configureArgumentValueConverterRegistry`
- **Cookies & locale** — `Cookies`, `CookieLanguageResolver`, `CookieThemeResolver`, `changeLocale`, `currentLocale`
- **Browser argument resolvers** — `BrowserCookieValueMethodArgumentResolver`, `BrowserHistoryStateMethodArgumentResolver`, `BrowserSessionStorageMethodArgumentResolver`, `BrowserLocalStorageMethodArgumentResolver`, `BrowserDataBindingMethodArgumentResolver`

## Development

```bash
pnpm --filter @ndigo/platform-web build:lib
pnpm --filter @ndigo/platform-web test
```

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
