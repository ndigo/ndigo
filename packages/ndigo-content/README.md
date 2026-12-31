# @ndigo/content

> Content and theme abstractions for Ndigo — localized lookups, theme-aware rendering, and default-language fallback.

Ndigo Content defines content and theme abstractions used across Ndigo packages.

## Installation

```bash
pnpm add @ndigo/content
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```typescript
import { StaticContentSource, StaticThemeSource, Theme } from '@ndigo/content';

const contentSource = new StaticContentSource({
    welcome: {
        en: 'Welcome',
        es: 'Bienvenido',
    },
});

const theme: Theme = {
    name: 'default',
    contentSource,
};

const source = new StaticThemeSource([theme], 'default');
const welcome = await source.getTheme().contentSource.getContent('welcome', 'en');
// 'Welcome'
```

## Usage

### Messages

```ts
import { DictionaryMessageSource } from '@ndigo/content';

const messages = new DictionaryMessageSource({ greeting: { en: 'Hello {{name}}!', fr: 'Bonjour {{name}} !' } }, 'en');

await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'fr-CA'); // 'Bonjour Ada !'
await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'de'); // 'Hello Ada!'
await messages.getMessage('missing'); // 'missing'
```

Placeholders use `{{name}}`; the plural count interpolates as `{{count}}`.
Lookup order is requested language, base language (`fr-CA` → `fr`), then the
default language.

### Canonical language codes

```ts
import { LanguageCode } from '@ndigo/content';

new LanguageCode('EN-us').code; // 'en-US' — canonicalized
LanguageCode.for('en_us'); // null — invalid tags never become codes
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **Messages** — `MessageSource` contract, `DictionaryMessageSource` (in-memory, `{{name}}` interpolation, base-language then default fallback), and `MessageSourceAware` mixins/guards
- **Sources** — `ContentSource`, `StaticContentSource` (exact → base → default language fallback), `CompositeContentSource`
- **Language codes** — `LanguageCode` (validated, canonicalized BCP 47 tags), `languageCandidates` (the shared lookup chain: tag → base language → default), and the `LanguageCodes` constant catalog (`LanguageCodes.EN_US` instead of `'en-US'` magic strings)
- **Themes** — `Theme`, `ThemeSource` (the registry: `StaticThemeSource`, `CompositeThemeSource`). Per-request theme _selection_ lives in `@ndigo/dispatcher`, not here.
- **Theme names** — `normalizeThemeName` validates untrusted names (lowercase kebab, ≤64 chars) before they reach `data-theme` or CSS.
- **Mixins & guards** — `AsContentSourceAware` awareness mixins and duck-type guards

`LanguageCode` implements `Equatable<LanguageCode>` and `StringComparable<LanguageCode>`.
`equals()` compares complete canonical tags: `EN-us` equals `en-US`, but `en`
does not equal `en-US`. `compareTo()` and `compareToIgnoreCase()` order tags
lexicographically, not by language preference or specificity. Native `Map` and
`Set` still use object identity; use canonical `.code` strings as value keys.

## Development

```bash
pnpm --filter @ndigo/content build:lib
pnpm --filter @ndigo/content test
```

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
