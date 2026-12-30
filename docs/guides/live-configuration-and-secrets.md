# Live Configuration & Secrets

Some settings must change while the app is running, and some values must never sit in plain text. Ndigo supports live rebinding, encrypted secrets at rest, and remote config polling — without restarting the process.

**Use for:** runtime configuration changes, encrypted secrets, and remote config updates.

**Not for:** boot-time configuration ([Environment & Configuration](environment-configuration.md)) or feature toggles ([Feature Flags](feature-flags.md)). Secrets in source control; use a secret manager instead.

This guide covers three surfaces: `@refreshScope`, `{cipher:...}` secrets, and remote JSON config with ETag polling.

**Audience:** Node application developers and operators · **Prerequisites:** [Environment & Configuration](environment-configuration.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Opt a configuration class into live rebinding with `@refreshScope`.
- Understand what refreshes and what keeps its boot-time snapshot.
- Store secrets as `{cipher:...}` values with a separate `NDIGO_SECRET_KEY`.
- Add a remote JSON config source with ETag polling.
- Shut polling down with the context.

## 1. Live rebind — `@refreshScope`

Configuration is no longer a boot-time snapshot: environments emit
`config:refresh` after every `refresh`, and entries opt in to re-binding on
it. Mark a `@configurationProperties` class:

```ts
import { refreshScope, configurationProperties, property } from '@ndigo/context';

@refreshScope // re-binds on every environment refresh
@configurationProperties('server')
class ServerConfig {
    @property('port', Number) @defaultValue('8080') port!: number;
}
```

- `@refreshScope` = a scope (`scope('refresh')`): its cached instance is
  discarded on `config:refresh`; the next `getValue` re-creates from the
  factory.
- The boot rebind listener re-runs `resolveConfigurationProperties` +
  `setValue` for refresh-scoped classes — `getValue('serverConfig')` returns
  the fresh snapshot; unmarked classes keep the boot-time instance
  (snapshot identity).
- Scope-level entries (constructor-registered classes) clear their caches on
  the event too.
- **Freshness is on re-fetch, not on the reference**: an entry that captured
  a config object in its constructor keeps the old object until it
  re-looks up. No proxy machinery (repo posture) — documented, deliberate.
- Coverage is config classes only in v1; `@entry` method
  results are not re-run.

### Refresh snapshot semantics

`config:refresh` re-binds the opt-in surface only — it does **not**
re-inject consumers. After a refresh:

- singleton entries and consumers that captured a value **at construction**
  keep the **old** value for their lifetime;
- only `@refreshScope` entries and re-bound `@configurationProperties` names
  see the new values (from their next lookup);
- an entry that injects the environment / property accessor (or reads
  `environment.getPropertyAs(...)` at call time) always observes the
  current source state.

The recommended consumer pattern is therefore to **inject the environment
(or another property accessor) rather than the value**: reads at call time
see fresh state after any number of refreshes, while captured values go
stale the moment a refresh lands. Dependency re-injection of captured
values is a designed follow-up (plan ARC-3) — v1 consumers must re-look-up
or read through the environment.

Implementation note: `@refreshScope` is realized by **two listeners** —
the context's scope-clear (`RefreshScope.clear` on `config:refresh`) and
boot's config-class rebind (`resolveConfigurationProperties` + `setValue`)
— whose relative order is their subscription order.

## 2. At-rest secrets — `{cipher:...}` values and `NDIGO_SECRET_KEY`

Encrypted config values keep secrets out of repos/backups/logs: the
**ciphertext** lives in the file, the **key** lives in a separate channel.
This defends read-only access to stored artifacts (repo leak, backup, paste)
— it does NOT defend against full host compromise (documented threat model,
).

```json
{ "db": { "password": "{cipher:v1:…}" } }
```

```ts
import { getEnv } from '@ndigo/util';
import { AESGCMCipher, NDIGO_SECRET_KEY } from '@ndigo/platform-node';

// Node bootstrap: decrypt only when NDIGO_SECRET_KEY is present, so a keyless
// local boot still starts instead of throwing from fromEnvironment().
const app = new ApplicationBuilder([/* configurations */]);
if (getEnv(NDIGO_SECRET_KEY)) {
    app.secrets(AESGCMCipher.fromEnvironment()); // reads NDIGO_SECRET_KEY
}
```

The CLI ships both deployer steps — generate the key, then encrypt each value
for its key path (the AAD binding means the marker only decrypts under the
same path):

```bash
export NDIGO_SECRET_KEY=$(ndigo secrets keygen)       # fresh 32-byte key (base64url)
ndigo secrets encrypt 'hunter2' db.password            # prints {cipher:v1:…}
```

`ndigo secrets encrypt` reads `NDIGO_SECRET_KEY` from the environment and exits
`1` with the reason when the key is missing or malformed.

- `NDIGO_SECRET_KEY` is **base64 or base64url** of **exactly 32 bytes**
  (AES-256) — decoding uses Node's `base64url` decoder, which also accepts
  the standard `+`/`/`/`=` alphabet, and padding is optional. Malformed or
  wrong-length keys fail at construction, never a passive field. Passphrases
  are rejected.
- An **empty-string** `NDIGO_SECRET_KEY=` is treated as unset — `fromEnvironment()`
  reports `is not set` rather than a length error (the `getEnv(...)` guard
  above skips it too); whitespace or a wrong-length value reaches the
  constructor and fails with the byte count.
- Values resolve to plaintext at every lookup and in
  `@configurationProperties` binding; the key path (`db.password`) is bound
  as GCM AAD — moving a ciphertext between keys fails auth at lookup.
- Fail-loud everywhere: wrong key, tampered value, or an unknown
  marker scheme throws; decrypted values never reach error text or logs.
- The marker's `scheme` segment is the dispatch key — a deployment can mix
  schemes (old `cipher:v1` + future `jwe:` values) during migration; an
  adapter whose capabilities can't honor key-path AAD is refused at wiring.
- With no decryptor wired, markers pass through as raw text (local binding
  does not fail) — the two-channel posture is deployer-driven, not
  enforced; wires are the signal. The first marker lookup logs a warning to
  logger `ndigo-context:property-resolver`; the warning is **one-shot per
  process** (`secretFailOpenWarned`), so later marker reads — and other
  contexts — stay silent. Do not treat a missing warning as proof the
  decryptor is wired.

## 3. Config server — remote sources and the poll loop

Fetch a plain JSON document over HTTPS and make it a named source — changes
merge live and rebind refresh-scoped entries:

```ts
builder.configServer({
    url: 'https://config.internal/ndigo-api.json', // https enforced
    pollMs: 30_000, // 0/absent = fetch once
    headers: { Authorization: `Bearer ${process.env.NDIGO_CONFIG_SERVER_TOKEN}` },
    optional: false, // fail boot when unreachable
});
```

- Precedence slot: `commandLine > boot > systemEnvironment > configServer >
   dotenv > application-{profile} > application > defaults` (documented
  chain, pinned by a real-boot order spec; the `dotenv` entry is a reserved
  slot — nothing reads `.env`, see §1).
- **Change detection**: ETag/`If-None-Match` (304 → nothing happens) or
  body-text comparison. A real change replaces the source in place and
  fires `environment.refresh` → `config:refresh` → `@refreshScope` entries
  rebind. No change → no event → no rebinding.
- `optional: true` (default): a dead server at boot warns and proceeds on
  local sources; later poll failures keep last-good. `optional: false`
  fails startup loudly naming the URL. Remote-source warnings (boot
  `optional: true` failures and keep-last-good poll failures) go to logger
  `ndigo-context:remote-property-source`; tests that need silence or to
  assert no warnings can switch `LoggerFactory.setType('none')` (restore
  `'console'` in teardown) or capture them with the memory logger
  (`LoggerFactory.setType('memory')`).
- `{cipher:...}` values inside a fetched document decrypt when `secrets(...)`
  is also wired.
- Lifecycle: polling starts after boot succeeds and stops when the returned
  context closes.
- Runtime delivery (e.g. Vault): use a custom `fetch` seam with a
  `vault://`-style URL — documented extension point, no Vault-specific
  code in v1.

### Operator environment contract

Do not invent a per-app env schema — the framework owns the
`NDIGO_CONFIG_SERVER_*` contract. `configServerFromEnvironment()` reads it
into `RemoteSourceInit`; `builder.configServerFromEnvironment()` wires it as a
no-op when the URL is unset:

```ts
import { ApplicationBuilder, configServerFromEnvironment } from '@ndigo/boot';

// In configureBuilder: wires only when NDIGO_CONFIG_SERVER_URL is set.
builder.configServerFromEnvironment();

// Or explicit, when the config server is required:
const options = configServerFromEnvironment();
if (options) builder.configServer(options);
```

| Variable                            | Meaning                                                                                                   |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `NDIGO_CONFIG_SERVER_URL`           | Remote JSON URL. Unset/blank → helper returns `null` (builder method is a no-op); `https:` enforced.      |
| `NDIGO_CONFIG_SERVER_POLL_MS`       | Poll interval (non-negative integer; `0`/unset = fetch once, no polling).                                 |
| `NDIGO_CONFIG_SERVER_OPTIONAL`      | `'true'` (default) or `'false'` — `'false'` fails boot when the first fetch fails.                        |
| `NDIGO_CONFIG_SERVER_TIMEOUT_MS`    | Per-fetch timeout (positive integer; default `10_000`).                                                   |
| `NDIGO_CONFIG_SERVER_TOKEN`         | Bearer token — sets `Authorization: Bearer <token>`.                                                      |
| `NDIGO_CONFIG_SERVER_AUTHORIZATION` | Literal `Authorization` header for non-Bearer schemes. Mutually exclusive with `TOKEN` — both fails loud. |

Malformed numbers or an invalid `OPTIONAL` value throw an `IllegalStateError`
naming the variable; blank/whitespace values count as unset. A key/header is a
deployment secret — deliver it from the environment, never from
`application.json`.

### Test seams — `fetch`, `scheduler`, and a local HTTP stub

Two `RemoteSourceInit` fields are injectable for suites:

- **`fetch`** — defaults to `globalThis.fetch`. A fake function returning
  `{ ok, status, headers, text }` tests change detection in-process; passing
  `fetch: globalThis.fetch` explicitly **skips the `https:` scheme check**, so
  a suite can point the source at a local `http://127.0.0.1` stub. Never
  inject a fetch in production wiring unless you own the transport — the
  scheme guard is off whenever a fetch is supplied.
- **`scheduler`** — `{ setInterval(cb, ms), clearInterval(handle) }`,
  defaults to the globals. Capture the callback and pump poll ticks by hand.

```ts
import { createServer } from 'node:http';

let doc = JSON.stringify({ server: { port: '4100' } });
let etag = '"v1"';
const server = createServer((req, res) => {
    if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag }).end();
        return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag }).end(doc);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address() as AddressInfo;

const ticks: Array<() => void> = [];
const scheduler = {
    setInterval: (callback: () => void) => ticks.push(callback) - 1,
    clearInterval: () => {},
};

const builder = new ApplicationBuilder([ServerConfig]);
builder.configServerFromEnvironment({
    env: {
        NDIGO_CONFIG_SERVER_URL: `http://127.0.0.1:${port}/config.json`,
        NDIGO_CONFIG_SERVER_POLL_MS: '1000',
        NDIGO_CONFIG_SERVER_TOKEN: 'stub-token',
    },
    fetch: globalThis.fetch, // explicit seam → https check skipped for the stub
    scheduler,
});
const context = await builder.run();

doc = JSON.stringify({ server: { port: '4200' } });
etag = '"v2"';
ticks[0]!(); // one poll tick: 200 + new ETag → refresh → @refreshScope rebind
```

A `304` (matching `If-None-Match`) or an unchanged body is a no-op — no
refresh event, no rebind.

### Boot failure shape

`Application.run()` wraps every boot failure in
`IllegalStateError('Application startup failed: <reason>', { cause })`: the
outer message carries the underlying reason — for `optional: false` that
names the failing URL — and the original error stays reachable as `cause`:

```ts
try {
    await builder.run();
} catch (error) {
    // error.message: 'Application startup failed: Remote config fetch failed (503) for "https://…" …'
    // error.cause:   the original remote-fetch IllegalStateError
}
```

`configureBuilder` runs before `run()`, so its errors propagate unwrapped
(the Node preset logs `Startup failed: …` and rethrows).

## See also

- [Environment & Configuration](environment-configuration.md) — the boot-time pipeline
- [Injection & Lifecycle](dependency-injection-and-lifecycle.md) — the refresh scope
- [Security Hardening](security-hardening.md) — secret delivery and production posture
