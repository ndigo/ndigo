# Internationalization & Content

If your app serves more than one language or locale, you need content keys, message formatting, and locale resolution that works on both server and client. Ndigo keeps server-rendered pages faithful when they hydrate on the client.

**Use for:** multi-language apps, localized date/number formatting, and content that varies by locale.

**Not for:** single-language apps; the overhead is unnecessary. Use plain strings instead.

Ndigo owns the contract (`MessageSource`), wraps i18next for message translation, and uses `Intl` for date/number formatting.

**Audience:** Node and browser application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) or [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic), [apps/07-ndigo-island](https://github.com/ndigo/ndigo/tree/main/apps/07-ndigo-island)

## What you'll learn

- Implement or compose a message source.
- Load i18next resources and format messages.
- Negotiate the locale from the request or cookie.
- Use `t` and formatters in templates.
- Propagate locale into islands and client components.

## 1. The pipeline

```text
        ┌─ NavigatorLanguageResolver ─┐  (browser: navigator.languages)
        ├─ CookieLanguageResolver ────┤  (client: persisted user choice wins)
        ├─ AcceptHeaderLanguageResolver ┤ (server: Accept-Language header)
        └─ FixedLanguageResolver ─────┘  (fallback default)
                        │
        dispatcher render → route.attributes[LANGUAGE_ATTRIBUTE]
                        │
        ┌─ EJS helpers: t/formatDate/formatNumber/…   (server templates)
        ├─ IslandView: data-ndigo-locale → hydrate .locale
        └─ Client views: currentLocale signal (reactive, no reload)
```

## 2. The message source

Register a `MessageSource` on the application context — the context itself
becomes a `MessageSource`, so any `ApplicationContextAware` entry can format
messages. Every source shares one placeholder syntax: `{{name}}` for named
values and `{{count}}` for the plural count.

### The zero-dependency dictionary source

`@ndigo/content` ships `DictionaryMessageSource` for in-memory catalogs — no
adapter, no network, works offline and in tests:

```ts
import { DictionaryMessageSource } from '@ndigo/content';
import { ApplicationBuilder } from '@ndigo/boot';

const context = await new ApplicationBuilder([/* configurations */]).run();

context.setMessageSource(
    new DictionaryMessageSource(
        {
            greeting: { en: 'Hello {{name}}!', fr: 'Bonjour {{name}} !' },
            items: { en: '{{count}} items' },
        },
        'en'
    )
);

await context.getMessage('greeting', { values: { name: 'Ada' } }, 'fr-CA'); // 'Bonjour Ada !'
```

Lookup order is the requested language, its base language (`fr-CA` → `fr`),
the default language, then the key itself.

### The i18next adapter

For plural keys (`items_one`/`items_other`), context suffixes, and lazy-loaded
resources, use `I18nextMessageSource`:

```ts
import { I18nextMessageSource } from '@ndigo/content-i18next';

context.setMessageSource(
    new I18nextMessageSource({
        resources: {
            en: {
                translation: {
                    greeting: 'Hello {{name}}!',
                    items_one: 'one item',
                    items_other: '{{count}} items',
                },
            },
            fr: {
                translation: {
                    greeting: 'Bonjour {{name}} !',
                    items_one: 'un article',
                    items_other: '{{count}} articles',
                },
            },
        },
        language: 'en',
        fallbackLanguage: 'en',
    })
);
```

The contract is i18next-shaped but backend-agnostic — an ICU
(`@formatjs/intl`) backend can satisfy the same interface later:

| `MessageParams` field | i18next mapping                         | Purpose                                   |
| --------------------- | --------------------------------------- | ----------------------------------------- |
| `values`              | interpolation `{{name}}`                | named placeholders                        |
| `count`               | plural keys `items_one` / `items_other` | plural selection (via `Intl.PluralRules`) |
| `context`             | context suffix `items_male`             | variant selection                         |

Lookup falls back in order: message source → content source → parent
context → the key itself.

### Packages to declare

Each capability is a separate package. Declare what you import even when
another package already pulls it in transitively (`@ndigo/content` arrives
through `@ndigo/context`, for example):

| Package                  | Declare it when you use                                                                                      |
| :----------------------- | :----------------------------------------------------------------------------------------------------------- |
| `@ndigo/content`         | `MessageSource` / `ContentSource` types, `DictionaryMessageSource`, `normalizeLocale`, `parseAcceptLanguage` |
| `@ndigo/content-i18next` | the i18next adapter (`I18nextMessageSource`)                                                                 |
| `@ndigo/context`         | `ApplicationContext`, `@configuration`, `@entry`                                                             |
| `@ndigo/dispatcher`      | `AcceptHeaderLanguageResolver`, `AbstractLanguageResolver`                                                   |
| `@ndigo/platform-node`   | `NodeAutoConfiguration`, `getNodeRequest` (server cookies)                                                   |
| `@ndigo/platform-web`    | `CookieLanguageResolver`, `changeLocale` / `currentLocale` (browser)                                         |
| `@ndigo/view-ejs`        | the `t` / `format*` template helpers                                                                         |
| `@ndigo/core`            | `DateTimeFormatter`, `RelativeTimeFormatter`, … outside templates                                            |

### Lazy loading

Pass an i18next backend for on-demand resources; `preload` ahead of time:

```ts
import HttpBackend from 'i18next-http-backend';

const messages = new I18nextMessageSource({
    backend: new HttpBackend({ loadPath: '/locales/{{lng}}/{{ns}}.json' }),
    fallbackLanguage: 'en',
});

await messages.preload(['en', 'fr']);
await messages.changeLanguage('fr');
```

## 3. Server-side: negotiating from the request

`NodeAutoConfiguration` registers an `AcceptHeaderLanguageResolver` — every
Node request negotiates its language from `Accept-Language`:

```sh
curl -H 'Accept-Language: fr, en;q=0.8' http://localhost:3200/
```

The dispatch pipeline writes the negotiated language onto the route, and
templates and islands consume it. The `ndigo-island` demo serves a fully
localized page — one request, two languages:

```text
$ curl http://localhost:3200/ | grep '<h1>'
<h1>Ndigo Island</h1>
$ curl -H 'Accept-Language: fr' http://localhost:3200/ | grep -E '<h1>|lang='
<html lang="fr">
```

Theme negotiation uses the same shape: the `theme` cookie rides the route as
`requestedTheme`, the dispatcher writes `theme`, and the shell emits
`data-theme`. See [UI Components & Integration § Theme selection](component-integration.md#theme-selection).

### Cookie first on the server

`NodeAutoConfiguration` registers only `AcceptHeaderLanguageResolver`. The
`CookieLanguageResolver` the client section describes lives in
`@ndigo/platform-web` and reads `document.cookie`; on the server the `lang`
cookie is on the parsed Node request, so a cookie-first resolver is a few lines:

```ts
import { AbstractLanguageResolver, AcceptHeaderLanguageResolver } from '@ndigo/dispatcher';
import { normalizeLocale } from '@ndigo/content';
import { getNodeRequest } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';

class CookieThenHeaderLanguageResolver extends AbstractLanguageResolver {
    readonly #header = new AcceptHeaderLanguageResolver(this.defaultLanguage);

    resolveLanguage(route: Route): string {
        const cookie = normalizeLocale(getNodeRequest(route)?.cookies['lang']);
        return cookie ?? this.#header.resolveLanguage(route);
    }
}
```

Register it as the `languageResolver` entry (app configurations are processed
after `NodeAutoConfiguration`, so this replaces the default):

```ts
import { configuration, entry } from '@ndigo/context';

@configuration
export class LocaleConfiguration {
    @entry()
    languageResolver() {
        return new CookieThenHeaderLanguageResolver('en-US');
    }
}
```

### Handler-rendered HTML: resolve the language yourself

The dispatcher writes `LANGUAGE_ATTRIBUTE` during rendering, **after** the
handler returns. A handler that writes its own HTML cannot read the negotiated
language from the route; resolve it with the same resolver (or read the
header/cookie it would):

```ts
const language = new AcceptHeaderLanguageResolver('en-US').resolveLanguage(route);
```

Views, templates, and islands render later and do see the attribute.

## 4. Templates: `t` and formatters

Every EJS render receives helpers bound to the request's language —
no manual locale plumbing in the controller:

```html
<h1><%= await t('app.title') %></h1>
<p><%- await t('app.intro') %></p>
<p><%= await t('app.today', { values: { date: formatDate(today, { dateStyle: 'long', timeZone: 'UTC' }) } }) %></p>
<span><%= locale %></span>
```

EJS templates compile in async mode, so `t` (a `Promise<string>`) must be
awaited; the `format*` helpers are synchronous. The locale is the request's
negotiated language, falling back to `en-US`.

| Locale helper                               | Signature                   |
| ------------------------------------------- | --------------------------- |
| `t(key, params?)`                           | message lookup + formatting |
| `formatDate(value, options?)`               | `Intl.DateTimeFormat`       |
| `formatNumber(value, options?)`             | `Intl.NumberFormat`         |
| `formatRelativeTime(value, unit, options?)` | `Intl.RelativeTimeFormat`   |
| `formatList(values, options?)`              | `Intl.ListFormat`           |
| `locale`                                    | the request language        |

### Formatting outside templates

The EJS helpers wrap formatters from `@ndigo/core`. In a handler-rendered page,
construct them with the request language and an explicit time zone:

```ts
import { DateTimeFormatter, RelativeTimeFormatter } from '@ndigo/core';

const language = 'fr-CA';
const formatDate = new DateTimeFormatter({ locale: language, timeZone: 'UTC', dateStyle: 'long' });
const formatAgo = new RelativeTimeFormatter({ locale: language, numeric: 'auto' });

const today = formatDate.format(new Date());
const updated = formatAgo.format(-2, 'day');
```

`createFormattingService({ locale, timeZone })` bundles all four formatters
(date, number, relative time, list) behind one factory when you need more than
one.

### The SSR parity rule

Formatters take an **explicit language and time zone** — never ambient
server local time. A server-rendered date using the server's timezone would
not match the client's re-render, breaking island hydration.
Pin the timezone in the template (`timeZone: 'UTC'`) or pass the request's.

## 5. Islands: the locale rides along

`IslandView` writes the negotiated language onto the markup so the hydrated
component formats identically to the server:

```html
<todo-app data-ndigo-island data-ndigo-locale="fr-CA" data-ndigo-model="…"></todo-app>
```

`hydrateIslands` assigns `.locale` on the live element **before** it
connects (same ordering as `.model`), so `connectedCallback` can format with
it:

```ts
// inside the component
connectedCallback() {
    if (this.locale) {
        this.$date.textContent = formatDate(this.locale, this.receivedAt);
    }
}
```

## 6. Client-side: reactive locale

The browser platform persists the user's choice and reacts to changes
without a reload — the parts the reference framework never had to build:

```ts
import { changeLocale, currentLocale, CookieLanguageResolver } from '@ndigo/platform-web';
import { effect } from '@ndigo/signals';

// Reactive: re-render whenever the locale changes.
effect(() => {
    void currentLocale.value;
    render();
});

// Wire the switch button — persists the cookie AND updates the signal.
button.addEventListener('click', () => changeLocale('fr'));
```

Precedence: **cookie (user choice) → navigator → default** — the
`CookieLanguageResolver` registered by `WebAutoConfiguration` reads the same
`lang` cookie the signal writes, so the next dispatcher pass agrees with the
current UI.

The `ndigo-todo-web` demo ships a working switcher (`locale-switcher-view.ts`):
EN/FR buttons, a message-source-backed label, cookie persistence, and
signal-driven re-rendering.

## 7. What you get out of the box

| Concern            | Default                                                           |
| ------------------ | ----------------------------------------------------------------- |
| Server language    | `Accept-Language` header (`NodeAutoConfiguration`)                |
| Client language    | cookie `lang` → navigator → `en-US` (`WebAutoConfiguration`)      |
| Template messages  | `t` helpers in every EJS render                                   |
| Island locale      | `data-ndigo-locale` attribute, assigned on hydration              |
| Reactive switching | `changeLocale` → cookie + `currentLocale` signal                  |
| Formatting         | `Intl.*` via `@ndigo/core` formatters (explicit locale/time zone) |

## 8. Deliberate limits

- RTL is not adopted as a framework feature; use logical CSS properties in your
  own styles and keep `dir` handling in the application.
- i18next is the reference `MessageSource` backend; an ICU/`@formatjs` backend
  is an optional second implementation behind the same contract.
- Locale persistence is cookie-only. The local-storage half of the
  design is deferred.
- `@locale` handler-parameter injection is an explicit non-goal; read the
  negotiated locale from the request attributes or the view context instead.

## See also

- [ndigo-island demo](../../apps/07-ndigo-island/README.md) — localized SSR page
- [ndigo-todo-web demo](../../apps/03-ndigo-todo-web/README.md) — reactive locale switcher
- [`@ndigo/content-i18next`](../../packages/ndigo-content-i18next/README.md) —
  the i18next adapter
