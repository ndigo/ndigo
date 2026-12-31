# Quality Guardrails

Ndigo ships guardrails at three levels: lint rules that catch wrong framework
usage, an inspection manifest that answers “what does this app expose?”, and the
validation lanes that keep the repository itself honest. This guide is the map
to those checks and how to wire them into an app.

**Use for:** enabling lint rules, the inspection manifest, and validation lanes in your app.

**Not for:** CI/CD pipeline design; use your platform's tooling for that.

**Audience:** Application developers and framework contributors · **Prerequisites:** Workspace bootstrapped; [Building a Node API](building-a-node-api.md) or [Building a Browser App](building-a-browser-app.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Enable the consumer lint rules and know what each one guards.
- Tell the consumer rule set from the repo-only internal rules.
- Generate and consume the application inspection manifest.
- Run the same validation lanes CI runs.
- Add a package surface without breaking the manifest/API gates.

## 1. Two rule sets

| Rule set         | Package                           | Scope                                  |
| ---------------- | --------------------------------- | -------------------------------------- |
| Consumer guards  | `@ndigo/oxlint-plugin`            | Framework API misuse in any app        |
| Repo-only guards | root `src/oxlint/` (`internal/*`) | This monorepo's layout and house style |

The split is deliberate: a rule belongs to the consumer plugin only if
it guards use of the framework API. Rules keyed to `packages/ndigo-*`, the
internal-file convention, doc headers, or repository naming stay internal.

## 2. Enabling the consumer rules

Spread the preset in `oxlint.config.ts`:

```ts
import { defineConfig } from 'oxlint';
import { recommended } from '@ndigo/oxlint-plugin/recommended';

export default defineConfig({ extends: [recommended] });
```

On JSON config, write the same six rules — `ndigo new` and `ndigo lint init`
render this block for you:

```jsonc
// .oxlintrc.json
{
    "jsPlugins": ["@ndigo/oxlint-plugin"],
    "rules": {
        "@ndigo/no-mixed-decorator-paradigms": "error",
        "@ndigo/no-scheduled-in-browser": "error",
        "@ndigo/no-signals-in-entity": "error",
        "@ndigo/no-string-token-lookup": "error",
        "@ndigo/no-unsafe-view-name-literal": "error",
        "@ndigo/no-duplicate-mapping": "error",
    },
    "overrides": [
        {
            "files": ["**/*.spec.ts", "**/*.test.ts", "**/test/**"],
            "rules": { "@ndigo/no-duplicate-mapping": "off" },
        },
    ],
}
```

| Rule                           | Catches                                                         |
| ------------------------------ | --------------------------------------------------------------- |
| `no-mixed-decorator-paradigms` | Decorator families mixed outside their paradigm                 |
| `no-scheduled-in-browser`      | `@ndigo/scheduler` imports in browser-platform files            |
| `no-signals-in-entity`         | `@ndigo/signals` reactivity leaking into ORM entities           |
| `no-string-token-lookup`       | String-literal context-token lookups where a token is available |
| `no-unsafe-view-name-literal`  | Absolute/`..`/NUL view names; invalid island tags               |
| `no-duplicate-mapping`         | Duplicate same-method mappings in one class                     |

The duplicate-mapping rule is class-local and syntactic: it compares mapping
decorators attached to methods of one class, groups by normalized path and
resolved method identity, and skips mappings with extra conditions. It is
best-effort by design; do not rely on it to see base-class or dynamically built
paths.

Two rules are **opt-in** because where they apply depends on the platform split.
Both are layout-blind; scope them with `overrides`:

| Rule                 | Catches                                                        |
| -------------------- | -------------------------------------------------------------- |
| `no-raw-console`     | `console.log`/`warn`/`error` bypassing `@ndigo/log`            |
| `no-browser-globals` | Unguarded `window`/`document`/… in code that also runs on Node |

Every rule carries `meta.docs.url` and ends each diagnostic with
`https://ndigo.dev/lint/<rule>`; the pages live in
[`docs/lint/`](../lint/README.md).

## 3. The repo-only rules

The internal plugin runs from TypeScript with no build step and is loaded by the
root `.oxlintrc.json`. It enforces:

- `internal/no-direct-integration-imports` — no encapsulated library (e.g. `ai`) outside its integration layer.
- `internal/no-internal-file-imports` / `-exports` — `_*.ts` stays private.
- `internal/no-uppercase-regexp-constants` — regex constants use the agreed form.
- `internal/no-abstract-class-without-prefix` — `Abstract*` naming.
- `internal/no-mixed-case-acronyms` — acronym casing.
- `internal/require-doc-header` — the module summary block.
- `internal/no-global-state-in-create-factories` — `create*` stays global-free.
- `internal/no-hand-rolled-annotations` — decorator metadata is written only by the annotation primitives and their write helpers in `@ndigo/core` (`methodAnnotation` / `classAnnotation` / `fieldAnnotation` / `dualAnnotation` / `annotationHandle`, or `appendMetadata` / `prependMetadata` / `writeMetadata`). A decorator body never assigns `context.metadata` directly; reads are unaffected.

Two rules that used to live here — the raw-console policy and the browser-global
guard — are now consumer rules (`no-raw-console`, `no-browser-globals`) because
they describe framework usage, not this repository's layout. The root config
reproduces the old scoping with `overrides`: package source only, the logging
bridge and leaf utility exempt, browser-only packages exempt from the global
guard, specs exempt from both.

Run them with the same command as the consumer rules: `pnpm lint`.

## 4. The inspection manifest

`@ndigo/inspect` reads the live application and emits a deterministic JSON
description of routes, handler mappings, jobs, and declared configuration keys.
It never reads or decrypts values — only presence and the winning source — so
the manifest is safe to print and diff.

```bash
ndigo inspect ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)
ndigo routes ./[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)   # alias
```

```ts
import { inspectApplication } from '@ndigo/inspect';

const manifest = inspectApplication({
    context,
    routes,
    mappings: context.getValue(DISPATCHER),
    configurationClasses: [ServerConfig],
    now: '2026-01-01T00:00:00.000Z', // optional: byte-identical snapshots
});
```

Manifest shape: `version`, `app`, `routes`, `mappings`, `config`. Everything is
sorted and de-duplicated; `generatedAt` is the only run-to-run difference unless
you inject `now`. Use it for:

- a route/mapping inventory in CI or release notes;
- drift checks against a committed manifest;
- answering “which config keys does this app declare?” without reading secrets.

## 5. The validation lanes

The same commands run locally and in CI:

```bash
pnpm build           # tsc -b per package
pnpm typecheck       # per-project build + spec lane
pnpm lint            # oxlint, zero warnings
pnpm test            # unit + integration
pnpm format:check    # oxfmt
pnpm docs:links      # relative links and anchors
pnpm docs:integrity  # decisions/migrations/architecture index integrity
pnpm guides:check    # guide contract
pnpm doc:coverage    # TSDoc depth gate
pnpm doc:api         # TypeDoc, zero warnings
pnpm manifest:check  # package/README/metadata conformance
pnpm agents:check    # generated agent files
pnpm audit:cycles    # fallow, import/re-export/package cycles only
pnpm audit:dead      # knip, unused files/exports/dependencies
```

`pnpm doc:api` writes the per-package `api/` trees; CI compares them and fails
on drift. `pnpm manifest:check` enforces the README skeleton and package
metadata. `pnpm doc:coverage` is the zero-tolerance member-docs gate.

`pnpm audit:cycles` is the only cycle check: `tsc -b` does not fail on ESM
import cycles. It runs fallow with `--cycles` so dead code stays knip's job and
fallow's complexity/duplication analyses stay advisory, not gates.

## 6. Adding a package or public symbol

1. Scaffold with the generators (`ndigo generate` / the package generator).
2. Fill the README skeleton and manifest fields.
3. Write TSDoc on every public symbol and member (`@param`/`@returns`).
4. Run `pnpm doc:api` and commit the generated tree.
5. Add the package to the API index and, if it has a guide, to the guide index.
6. Run the validation lanes; `manifest:check` and the docs freshness diff are
   the usual failures.

## 7. Pitfalls

- **Enabling a consumer rule as `warn` does not fail CI.** The lane runs with
  `--deny-warnings`; use `error`.
- **The internal rules are not published.** Do not reference `internal/*` from
  an app's config.
- **The manifest is not a config dump.** Values are deliberately absent; do not
  add a “show values” switch.
- **Duplicate-path lint is class-local.** A duplicate across base classes or
  dynamic paths still reaches the dispatcher.
- **Generated docs are not hand-edited.** Regenerate after API changes.

## See also

- [The Ndigo CLI](ndigo-cli.md) — command surface
- [Package Documentation](package-documentation.md) — README/API standard
- [`@ndigo/oxlint-plugin`](../../packages/ndigo-oxlint-plugin/README.md) — the consumer rules
- [`@ndigo/inspect`](../../packages/ndigo-inspect/README.md) — the manifest
