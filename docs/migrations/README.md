# Migration Guides

This directory contains migration guides documenting breaking changes and upgrade paths for major transitions in the ndigo project.

## Available Migrations

- [2026-12-21_INIT_NAMING.md](./2026-12-21_INIT_NAMING.md) - Constructor input bags renamed from `*Options`/`*Config` to `*Init` (106 types), constructor parameters renamed to `init`
- [2026-12-08_INTERCEPTOR_NAMES.md](./2026-12-08_INTERCEPTOR_NAMES.md) - Public interceptor classes and their options types are qualified by pipeline (`RetryInterceptor` → `RetryHTTPInterceptor` / `RetryMethodInterceptor`, and 29 more)
- [2026-11-28_ANNOTATION_KEY_SPACE.md](./2026-11-28_ANNOTATION_KEY_SPACE.md) - Annotation key space: grammar-complete `<namespace>:<name>[:<member>]` keys, one declaration per key, and the advised marker
- [2026-11-20_ANNOTATION_ADVICE_MODEL.md](./2026-11-20_ANNOTATION_ADVICE_MODEL.md) - Annotation and advice model: `@ndigo/proxy` → `@ndigo/advice`, rules instead of `matches`, shadow weaving by default, and the four wrapping decorators converted to declarations
- [2026-11-14_THEME_MODEL.md](./2026-11-14_THEME_MODEL.md) - Theme model: `ThemeResolver` registry → `ThemeSource`, per-request negotiation, and visual application via `@ndigo/ui-web` (now in the ndigo-ui project)
- [2026-11-04_LIBSQL_CLIENT_0_18_UPGRADE.md](./2026-11-04_LIBSQL_CLIENT_0_18_UPGRADE.md) - `@libsql/client` 0.17.4→0.18.0: pooled local driver, interactive-transaction boundary in `@ndigo/orm-drizzle`
- [2026-11-04_CRONER_11_I18NEXT_26_UPGRADE.md](./2026-11-04_CRONER_11_I18NEXT_26_UPGRADE.md) - Runtime deps: croner 10→11 (DST semantics) and i18next 24→26 (`initImmediate` removal)
- [2026-11-04_VITEST_5_UPGRADE.md](./2026-11-04_VITEST_5_UPGRADE.md) - Vitest 4.0.18→5.1.0: `bench` fixture rewrite, per-lane config wiring, decorator lowering in test lanes
- [2026-11-04_PNPM_12_NX_24_UPGRADE.md](./2026-11-04_PNPM_12_NX_24_UPGRADE.md) - Toolchain upgrade: pnpm 11.4.0→12.16.1 (Rust rewrite) and Nx 23.2.1→24.0.4
- [2026-08-22_MIGRATION_TO_1.0.md](./2026-08-22_MIGRATION_TO_1.0.md) - Legacy → ndigo 1.0 migration guide (TC39 decorators, API surface changes)
- [2026-08-12_ESLINT_TO_OXLINT.md](./2026-08-12_ESLINT_TO_OXLINT.md) - ESLint → oxlint migration
- [2026-06-18_CONTENT_NEGOTIATION_AND_TEMPLATE_VIEW_CONTRACT.md](./2026-06-18_CONTENT_NEGOTIATION_AND_TEMPLATE_VIEW_CONTRACT.md) - Wave 3 summary: content negotiation framework + template-view contract
- [2026-06-12_NATIVE_FIRST_REFACTOR.md](./2026-06-12_NATIVE_FIRST_REFACTOR.md) - Native-first refactor: Ramda/date-fns removed from `@ndigo/util`
- [2026-05-29_V1_MIGRATION.md](./2026-05-29_V1_MIGRATION.md) - V1 migration guide: breaking changes from the 10-wave roadmap
- [2026-05-27_PNPM_11_UPGRADE.md](./2026-05-27_PNPM_11_UPGRADE.md) - pnpm 11 upgrade (8.15.0→11.4.0), workspace config migration
- [2026-01-23_DEPENDENCIES.md](./2026-01-23_DEPENDENCIES.md) - Dependency modernization (Ramda, date-fns, etc.)
- [2026-01-28_ESM_ONLY.md](./2026-01-28_ESM_ONLY.md) - ESM-only module system migration

## Naming Convention

Migration files follow the format: `YYYY-MM-DD_DESCRIPTION.md`

Where:

- `YYYY-MM-DD` - Date the migration was completed (ISO 8601 format)
- `_` - Underscore separator (consistent with UPPER_SNAKE_CASE constants)
- `DESCRIPTION` - Brief description in ALL_CAPS with underscores for multi-word phrases
