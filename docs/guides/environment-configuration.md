# Environment & Configuration

The same app runs in development, CI, and production with different databases, credentials, and feature switches. You want one typed configuration object, validated at startup, not `process.env` reads scattered through the code.

**Use for:** values that vary by environment — database URLs, credentials, feature toggles.

**Not for:** secrets that must stay encrypted at rest (use [Live Configuration & Secrets](live-configuration-and-secrets.md)) or runtime toggles (use [Feature Flags](feature-flags.md)).

Ndigo resolves configuration from property sources, applies profiles and placeholders, binds to typed `@configurationProperties` classes, and validates at boot — failing loudly when something is missing.

**Audience:** Node and browser application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) (Node) or [Building a Browser App](building-a-browser-app.md) (browser) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Order property sources and activate profiles correctly.
- Bind external values to typed `@configurationProperties` classes.
- Resolve placeholders and validate the environment at boot.
- Extend the environment with custom sources and customizers.
- Continue with [Live Configuration & Secrets](live-configuration-and-secrets.md) for refresh, secrets, and remote config.

## The pipeline

```text
        ┌───────── CLI ─────────┐   (highest precedence)
        ├─ builder properties ─┤
        ├─ process.env ────────┤
        ├─ configServer ───────┤   (remote JSON, §9)
        ├─ .env ───────────────┤   (reserved slot; no built-in reader)
        ├─ application-{profile}.json ─┐
        ├─ application.json ───────────┤  (deep-merged, profile-aware)
        └─ defaults ──────────────────┘   (lowest)
                        │
        Environment (getProperty / getPropertyAs / acceptsProfiles)
                        │
        @configurationProperties → bound, typed instance (auto-registered)
                        │
        @environment zod schema → fail-loud boot if invalid
```

> **One environment at a time.** This guide covers the configuration of a single
> application context. For platform→application layers, multiple contexts, or
> several apps in one process, see
> [Config Layering & Contexts](configuration-layering-and-context-composition.md). Profiles
> remain the mechanism for dev/qa/ist/prod; contexts are lifecycle boundaries,
> not config layers.

## 1. The precedence chain

Sources are **named and ordered** — higher wins:

| Source             | Name                | How it's set                                                                                                                  |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Command line       | `commandLine`       | `app.run('--server.port=9000', '--debug')`                                                                                    |
| Builder properties | `boot`              | `builder.properties({ server: { port: 8080 } })`                                                                              |
| Process env        | `systemEnvironment` | `process.env` (snapshot at construction)                                                                                      |
| Config server      | `configServer`      | `builder.configServer({ url, pollMs })` or `builder.configServerFromEnvironment()` — remote JSON (see §9)                     |
| `.env` file        | `dotenv`            | reserved slot — **not auto-loaded** (no built-in reader; user-supplied, see below)                                            |
| Config files       | `application`       | `./config/application.json` + profile variants (`.toon` opt-in, see below); locations overridable via `NDIGO_CONFIG_LOCATION` |
| Defaults           | `defaults`          | `builder.defaults({...})` (always present, lowest)                                                                            |

`dotenv` is a **reserved slot** in the documented chain (`PRECEDENCE` in
`@ndigo/boot`), not an auto-loaded source: nothing reads `.env` today. A stack that needs `.env` values
can parse the file in an environment customizer (§6) and register the values
as a named source in the reserved slot.

**Config-file locations (`NDIGO_CONFIG_LOCATION`).** The loader probes
`./config/` then `./` for `application.json` (or `.toon` when the format
allows it; JSON wins a same-name collision) and the `application-<profile>`
variants — first present file wins, no cross-location merge. Set
`NDIGO_CONFIG_LOCATION` to a comma-separated directory list to replace that
default search path (e.g. `NDIGO_CONFIG_LOCATION=./etc/` for a temp or
deployment config directory); a location may carry `optional:` or `required:`
prefixes (`required:./etc/` fails boot when absent), and `NDIGO_CONFIG_IMPORT`
loads additional explicit files in order. `StandardConfigFileLoader` accepts
the same list as a `locations` option when wiring the builder directly.

`getProperty('server.port')` consults this order; `originOf('server')` tells
you _which source won_ (the observability payoff). Origin tracking is a
**flat-index** feature — the default prototype-chain index retains no origins,
so the environment must be constructed with `{ index: 'flat' }` first
(`new NodeEnvironment([], { index: 'flat' })` for a real app), and `originOf`
reports at **top-level granularity** (`server`, not `server.port`):

```ts
import { StandardEnvironment } from '@ndigo/context';

// The flat index retains origins; the default prototype-chain index does not.
const environment = new StandardEnvironment([], { index: 'flat' });
environment.getPropertySources().addLast('application', { server: { port: 8080 } });
// ...app.environment(environment) when booting through ApplicationBuilder...

environment.originOf('server'); // → 'application' | 'systemEnvironment' | ... (winning source)
environment.originOf('server.port'); // → 'application' — top-level granularity
environment.originOf('missing'); // → null
```

With the default index, `originOf` returns `null` (origins are not retained) —
a flat index is the documented configuration the example requires.

### Which environment names bind a dotted key

Property lookup is by **literal keypath** in each source, so a dotted key such
as `notifications.webhookUrl` matches either a nested object or a flat key with
that exact spelling:

| Name in the source                                            | Binds `notifications.webhookUrl`?                                  |
| :------------------------------------------------------------ | :----------------------------------------------------------------- |
| `{ notifications: { webhookUrl: '…' } }`                      | ✅ nested object                                                   |
| `'notifications.webhookUrl'` (flat key)                       | ✅ exact spelling                                                  |
| `NDIGO_PROP_NOTIFICATIONS__WEBHOOK_URL`                       | ✅ standard shell alias in `NodeEnvironment` (see below)           |
| `'notifications.webhook-url'` / `'notifications.webhook_url'` | ✅ only with `@configurationProperties(prefix, { relaxed: true })` |
| `NOTIFICATIONS_WEBHOOKURL`                                    | ❌ no case or underscore folding                                   |
| `NOTIFICATIONS_WEBHOOK_URL`                                   | ❌ (use the `NDIGO_PROP_` alias instead)                           |
| `NDIGO_NOTIFICATIONS_WEBHOOK_URL`                             | ❌ framework control variables are separate; use `NDIGO_PROP_`     |

`process.env` is snapshotted with its raw names; relaxed binding is opt-in and
only probes spelling variants of the dotted key itself (exact, camelCase,
kebab-case, snake_case per segment); schema mode does not relax at all.

#### Shell-friendly env aliases (`NDIGO_PROP_`)

`NodeEnvironment` expands variables with the `NDIGO_PROP_` prefix into dotted
property keys: `__` (double underscore) separates keypath segments, and each
segment is converted from UPPER_SNAKE_CASE to camelCase. Mixed-case segments
are kept verbatim, so both spellings work:

| Property key               | Shell alias                                  |
| :------------------------- | :------------------------------------------- |
| `notifications.webhookUrl` | `NDIGO_PROP_NOTIFICATIONS__WEBHOOK_URL`      |
| `staticFiles.helpDir`      | `NDIGO_PROP_STATIC_FILES__HELP_DIR`          |
| `staticFiles.helpDir`      | `NDIGO_PROP_staticFiles__helpDir` (verbatim) |
| `debug`                    | `NDIGO_PROP_DEBUG`                           |

Aliases land in the same `systemEnvironment` source as the raw environment
variables, are re-snapshotted by `NodeEnvironment.refresh()`, and are ordinary
config values (so secret markers/placeholders still apply). An explicit dotted
key placed in the environment (`env 'notifications.webhookUrl=…'`) wins over an
alias for the same path. Indirect framework variables such as
`NDIGO_PROFILES_ACTIVE` are not aliases.

```bash
NDIGO_PROP_NOTIFICATIONS__WEBHOOK_URL=https://example.test/hook \
NDIGO_PROP_STATIC_FILES__HELP_DIR=/srv/help node dist/main.js
```

In code, prefer `builder.properties({ 'notifications.webhookUrl': url })`, a
config file (`{ "notifications": { "webhookUrl": url } }`), or a test override.

### Nested keys are shadowed with their top-level ancestor

Precedence applies per **top-level key**, and lookup then descends into the
winning value. A higher source that defines any part of a top-level object
hides the whole subtree from lower sources:

```ts
const environment = new StandardEnvironment();
environment.getPropertySources().addFirst('boot', { server: { port: 0 } });
environment.getPropertySources().addLast('application', { server: { multipart: { maxFiles: 3 } } });

environment.getProperty('server.port'); // 0        (from 'boot')
environment.getProperty('server.multipart.maxFiles'); // undefined!
```

`server` resolves to `boot`'s object, which has no `multipart`; the
`application` source's `server` object is never consulted.

**Boot warns loudly when this happens.** After every source is wired,
`prepareEnvironment` compares sources in precedence order and logs a
`ndigo-boot:environment` warning for each partial top-level object override
naming the higher source, the lower source, the top-level key, and the shadowed
leaf keys. For example, setting only
`NDIGO_PROP_STATIC_FILES__HELP_DIR` while `application.json` also carries
`staticFiles.assetsDir` warns that `staticFiles.assetsDir` is hidden, because
`systemEnvironment` owns the whole `staticFiles` object. The lower value is
still not used. To fix it, include all sibling keys on the higher source (for
example set all `NDIGO_PROP_STATIC_FILES__*` aliases) or merge the subtree into
one source. Overrides that replace a scalar or cover the same keys silently are
intentional and do not warn.

### Raw env reads — `getEnv` and `isDevMode`

Read `process.env` through the two accessors, never directly. Both live in
`@ndigo/util` and are re-exported from `@ndigo/context` (the C-14 single
accessor):

```ts
import { getEnv, isDevMode } from '@ndigo/context';

getEnv('PORT'); // undefined when unset
getEnv('PORT', '3000'); // fallback when unset
getEnv('DEBUG'); // '' is preserved — only a missing variable falls back
isDevMode(); // true unless NODE_ENV === 'production'
```

- `getEnv(name, fallback?)` returns `process.env[name]`, or `fallback` when
  the variable is unset. It is safe where no `process` global exists
  (browser/worker bundles) — the fallback (or `undefined`) is returned
  instead of throwing.
- `isDevMode` is the same guard applied to `NODE_ENV`: true in any
  environment except an explicit production build. It gates runtime
  warnings and dev-only code paths.

A direct `process.env.X` read bypasses this guard and breaks isomorphic
bundles — route every read through `getEnv`.

## 2. Profiles

Profiles gate config with `@whenProfile` — class registration or individual
entry methods — and file loading is profile-aware:

```ts
import { configuration, entry } from '@ndigo/context';
import { whenProfile } from '@ndigo/core';

@configuration
class AppConfiguration {
    @entry
    @whenProfile('dev | (test & !ci)') // expressions, not just exact names
    devTools() {
        return new DevToolsGate();
    }
}
```

Activation (CLI > env > builder):

```sh
NDIGO_PROFILES_ACTIVE=prod node app.js                # env
node app.js --profiles.active=prod                   # CLI (wins)
NDIGO_PROFILES_GROUPS='short=dev,test' node app.js    # groups expand
```

Default profiles gate only when **nothing is explicit**:

```ts
const env = new StandardEnvironment();
env.addDefaultProfile('base');
env.acceptsProfiles('base'); // true — nothing explicit set
```

In-code gates compose with the `Profile` builder — canonical
strings, validated by the grammar at build time, parenthesized when
precedence would change the meaning. Multiple arguments mean **either-of**
and fold into one canonical expression at decoration time
(`@whenProfile('dev', 'test')` → `'dev | test'`):

```ts
import { Profile, whenProfile } from '@ndigo/core';

class DevToolsConfiguration {
    @whenProfile(Profile.and('dev', Profile.not('ci'))) // 'dev & !ci'
    @entry
    devTools() {
        /* … */
    }
}

env.acceptsProfiles(Profile.and(Profile.or('a', 'b'), 'c')); // '(a | b) & c'
```

`application-prod.json` loads above `application.json` when `prod` is active.

### TOON config files (opt-in)

Config files may be authored in [TOON](https://github.com/toon-format/toon)
(spec v4.4) instead of JSON — same files, same deep-merge, same profiles:

```toon
# comments are allowed — the main reason to choose TOON
server:
  port: 8080
  host: localhost
environments[2:]{region,replicas}:
  production: eu-central-1,6
  staging: eu-central-1,2
```

`./config/application.toon` and `application-{profile}.toon` are probed when
no `.json` file of the same name wins the collision; the loader option
`format: 'json' | 'toon' | 'auto'` (default `auto`) restricts probing, and
`NDIGO_CONFIG_IMPORT` paths whose extension contradicts a restricted
`format` error out instead of silently parsing (imports inherit the rule).
A `.toon` document that starts like JSON (`{` or `[` at the first column)
errors with a rename hint. TOON documents decode to the JSON model, so
everything downstream — merge semantics, `{cipher:…}` secrets, zod schema
validation, typed binding — behaves identically. `@toon-format/toon` is an
**optional** dependency, loaded lazily only when a `.toon` file is found;
install it (`npm i @toon-format/toon@4.4.0`) to use TOON files. The
`text/toon` media type is provisional (not IANA-registered) — this opt-in
is a pre-1.0 authoring option, not a framework default.

### TOON from a URL (`ApplicationBuilder.fromConfig`)

`fromConfig(url)` follows the **address**: a `.toon` path suffix decodes the
document as TOON, everything else as JSON — JSON stays the default.

```ts
// .toon suffix → decoded as TOON (the address is the statement, not a default)
const app = await ApplicationBuilder.fromConfig('https://cdn.example/app/config.toon');
```

An explicit `format: 'json' | 'toon'` option overrides the address, with one
refused contradiction: `format: 'toon'` always decodes as TOON, while
`format: 'json'` over a `.toon` address errors instead of silently
re-parsing. A query string or fragment is stripped before detection, so a
cache-busting suffix cannot change the format and a `?x=.toon` query cannot
select it. `fromConfig` only fetches `http(s)` URLs, and the decode contract —
strict mode, JSON-shaped rename hint, object shape guard — is identical to
`.toon` config files, including the lazily loaded optional peer.

`sources` is a list of static source ids; `sourceCatalog` resolves them, so
the same catalog keys can be reused across environments without exposing the
`import` seam to untrusted content. A source id absent from the catalog is
an `IllegalStateError` at boot, never a silent skip.

## 3. Bind configuration to typed classes

`@configurationProperties` auto-registers a bound, converted singleton:

```ts
import { configuration, property, defaultValue, nestedConfig } from '@ndigo/context';
import { configurationProperties } from '@ndigo/boot';

@configurationProperties('server')
class ServerConfig {
    @property('port', Number) @defaultValue('8080') port!: number;
    @property('host', String) @defaultValue('localhost') host!: string;
    @nestedConfig db: DBConfig = new DBConfig();
}

class DBConfig {
    @property('url', String) @defaultValue('postgres://localhost') url!: string;
}

@configuration
class AppConfig {} // register the app; ServerConfig is bound too
// ...
const serverConfig = await app.run(); // auto-registered
const port = serverConfig.getValue('serverConfig').port; // number, fail-loud
```

- `@property(path, Type)` declares the conversion target (Number/Boolean/Date/String).
- `@defaultValue('...')` is string-then-converted, same path as real values.
- `@nestedConfig` binds a sub-object under the field name (`db` → `server.db.url`).
- Missing-required or conversion failure **fails refresh** naming class.field.
- `@imports(...classes)` composes configurations: imported `@configuration`
  classes register their entries, and imported `@configurationProperties`
  classes bind even when only the importing class is a boot source.

```ts
import { configuration, imports } from '@ndigo/context';

@configuration
@imports(ServerConfig) // ServerConfig binds without being listed separately
class AppConfig {}
```

- On a plain `@configuration` class, `@property(path, Type)` converts as well
  (a numeric field receives a number). Without a `Type` the raw environment
  value is kept, so declare the type when you need conversion.

### 3.1 Schema mode

Declare the shape once as a zod schema and the class binds from it — keys,
coercion, requiredness and defaults all come from the schema:

```ts
import { z } from 'zod';
import { configurationProperties } from '@ndigo/boot';

const serverSchema = z.object({
    name: z.string().default('ndigo-api'),
    port: z.coerce.number().default(3000),
});

@configurationProperties('server', { schema: serverSchema })
class ServerConfig {
    name!: string; // no @property / @defaultValue needed
    port!: number;
}
```

- Each schema key resolves `${prefix}.${key}`; `z.coerce` converts the
  stringly env values, `z.default` fills missing keys, required keys fail
  boot naming the class (fail-loud, same as field mode).
- `@property`/`@defaultValue`/`@nestedConfig` are ignored in schema mode — the
  schema is the single source of truth.
- The relaxed (kebab/snake) fallback applies to kebab/snake _field paths_ in field-decorator mode; schema keys are camelCase shape keys resolved exactly as `${prefix}.${key}` — schema mode does not probe kebab spellings (D-3).

### 3.2 Typed reads — `typedConfig` and `propertyKeys`

Programmatic reads get the same schema semantics on the context or
environment:

```ts
context.typedConfig('server', serverSchema); // z.infer → { name, port } | undefined
context.environment.typedConfig('server.port', z.coerce.number()); // leaf mode → number
```

`propertyKeys(shape)` types `@property` paths as template literals, so a
typo fails at compile time:

```ts
import { propertyKeys } from '@ndigo/context';
const keys = propertyKeys({ server: { name: '', port: 0 } });
@property(keys.server.port, Number) port!: number; // 'server.port'
```

## 4. Placeholders & typed reads

```ts
environment.getProperty('endpoint'); // 'https://${HOST:local.dev}/api'
environment.getPropertyAs('port', Number); // 8080 (string → number)
environment.getRequiredPropertyAs('port', Number); // throws if missing/unconvertible
```

Placeholders support `${key}`, `${key:default}`, nesting, and cycle detection;
unresolvable ones pass through literally (no escape syntax — a literal
`${x}` is self-escaped when `x` is not a property).

## 5. Validate the environment

```ts
import { z } from 'zod';
import { environment } from '@ndigo/context';

@environment(
    z.object({
        server: z.object({ port: z.coerce.number().min(1) }),
        mode: z.string().optional(),
    })
)
class AppConfig {}
```

Boot now **fails loudly with every violation listed** (path, expected,
actual) — aggregate, not first-error. Ad-hoc:

```ts
import { validateEnvironment } from '@ndigo/context';
const { valid, issues } = validateEnvironment(environment, schema);
```

## 6. Extending the environment

Customizers adjust the prepared environment before the context reads it —
reorder sources, inject test doubles:

```ts
builder.customizers({
    customize(environment) {
        environment.getPropertySources().addFirst('stub', { server: { port: 1 } });
    },
});
```

`environment.refresh` recomputes from current sources (clears caches +
rebuilds); `NodeEnvironment.refresh` also re-snapshots `process.env`. An
environment refresh **emits `config:refresh`** — the trigger behind the live
rebind (next section).

## 7. Live configuration, secrets, and remote config

Live rebinding, at-rest `{cipher:...}` secrets, and the remote config server are
covered in [Live Configuration & Secrets](live-configuration-and-secrets.md). Everything above is
the boot-time source/binding pipeline; everything in 43 is the running-app
surface.

## Editor support

`@ndigo/boot` ships a JSON Schema for the config-file convention so editors give
completion and validation for the framework keys with no language server:

```json
{
    "$schema": "../node_modules/@ndigo/boot/schema/application.schema.json",
    "server": { "port": 8080 },
    "profiles": { "active": ["prod"] },
    "api": { "secretToken": "{cipher:v1:…}" }
}
```

The `$schema` path is relative to the file that contains it. The schema is
permissive by design (application keys are unconstrained) and documents the
framework namespaces; keys not read from config files carry
`"x-ndigo-read-from-config": false`. The full key table lives in the schema
itself:
[`packages/ndigo-boot/schema/application.schema.json`](../../packages/ndigo-boot/schema/application.schema.json).

## See also

- [Live Configuration & Secrets](live-configuration-and-secrets.md) — refresh, secrets, and the config server
- [Building a Node API](building-a-node-api.md) for the surrounding bootstrap
