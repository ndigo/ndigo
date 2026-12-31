# Annotation Key Space (2026-11-28)

Wave 6 of the annotation-consistency work ([#838](https://github.com/ndigo/ndigo/issues/838)):
every annotation key now follows the
`<namespace>:<name>[:<member>]` grammar, every decorator writes one key, and
annotations declare whether a method-advice rule is expected to claim them.

**Decorator names, call signatures, and the supported read functions are
unchanged.** Only code that reads the raw metadata keys must migrate.

## Renamed keys

| Before                                                              | After                                                             |
| :------------------------------------------------------------------ | :---------------------------------------------------------------- |
| `schedule:<method>`                                                 | `schedule:scheduled:<method>`                                     |
| `boot:configurationProperties` + `…Prefix` + `…Relaxed` + `…Schema` | `boot:configurationProperties` = `{ prefix?, relaxed?, schema? }` |
| `orm:entity` (`true`) + `orm:entityName`                            | `orm:entity` = `{ name }`                                         |
| `config:property:<field>` + `config:propertyType:<field>`           | `config:property:<field>` = `{ path, type? }`                     |
| `service:call` = `{ [method]: config }`                             | `service:call:<method>` = `config`                                |

Unchanged: `jobs:handler:<method>`, `config:defaultValue:<field>`,
`config:nested:<field>`, `config:propertySource`, the auth, flag, condition,
route, lifecycle, and scope keys.

## Reading the values

Use the supported readers — they keep working:

```ts
import { getScheduledSpec } from '@ndigo/scheduler'; // .of() through the handle
import { getJobHandlerMetadata } from '@ndigo/jobs';
import { getServiceCalls } from '@ndigo/service';
import { getEntityMetadata } from '@ndigo/orm';
import { getConfigurationPropertiesPrefix } from '@ndigo/boot';
import { declaredConfigurationProperties } from '@ndigo/context';
```

If you read raw keys, switch to the record shape:

```ts
// Before
const path = meta['config:property:port'] as string;
const type = meta['config:propertyType:port'];
const prefix = meta['boot:configurationPropertiesPrefix'];
const calls = meta['service:call'] as Record<string, CallConfig>;
const schedule = meta[`schedule:${method}`];

// After
import { getMetadata, type PropertyDeclaration } from '@ndigo/context';

const meta = getMetadata(Config);
const declaration = meta['config:property:port'] as PropertyDeclaration; // { path, type? }
const spec = meta['boot:configurationProperties'] as { prefix?: string; relaxed?: boolean };
const calls = getServiceCalls(Client); // walks the hierarchy — see below
const schedule = getScheduledSpec(Service, method);

// Value-free declaration listing (also accepts a constructor):
const declared = declaredConfigurationProperties(Config); // [{ key: 'server.port', type: 'number' }, …]
```

## Behaviour changes

- **Inheritance.** `@scheduled`, `@jobHandler`, and the `@*Call` family now
  resolve on decorated subclasses: schedules and handlers inherited from a
  base class register, and a subclass's call configs **union** with the ones
  it inherits (a redeclared method wins). Previously a subclass's own
  declarations hid all inherited ones.
- **Startup diagnostic.** `unadvisedAnnotationWarning` reports only
  annotations an advice rule is expected to claim (the key-space decision's
  advised marker). Routes, config properties, guards, and scanner metadata
  no longer produce false "runs unadvised" warnings; an unclaimed custom
  annotation still does. Custom scanner annotations opt out at the
  declaration: `methodAnnotation('my:scanned', { advised: false })`.

## Verification

`pnpm build && pnpm test && pnpm lint` — and if your code read raw keys,
`grep -rn "schedule:"` / `"service:call"` / `"orm:entityName"` /
`"config:propertyType"` / `"boot:configurationProperties"` over your sources
after updating.
