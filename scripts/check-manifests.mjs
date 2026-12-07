/**
 * Manifest conformance checker for publishable Ndigo packages.
 *
 * Enforced contract (release + standalone-install correctness):
 *   1. Every runtime import (in `src/`) must be declared in `dependencies` —
 *      a package installed from the registry must resolve its own closure.
 *      (Allowlisted host-provided peers excepted, see PEER_ALLOWLIST.)
 *   2. No dependency may be declared but imported nowhere in the package
 *      (dead dependencies).
 *   3. Every test/bench/config import must be declared in `dependencies` or
 *      `devDependencies`.
 *   4. `peerDependencies` is reserved for host-provided plugin contracts and
 *      host-provided types, allowlisted per package below. Consumers must not
 *      be required to hand-assemble the framework graph.
 *   5. `devDependencies` entries must be used by tests/bench or be tooling
 *      (`@types/*`, typescript, vitest, nx, oxlint, tsx, jsdom, msw).
 *   6. Legacy contract: license ISC, `type: module`, exports map with
 *      `.` -> `types` + `default`, explicit `sideEffects`, and `@ndigo/*`
 *      workspace deps pinned to `~0.0.1` in every section.
 *   7. README standard: the required H2 set
 *      (Installation, Getting Started, Usage, API, Development, Contributing,
 *      License) is present and in order — see
 *      docs/guides/package-documentation.md.
 *   8. Root manifest: devDependencies obey the same dead-dependency rule,
 *      judged against workspace-wide import usage (root scripts/configs, the
 *      repo-only root `src/` tree, plus every project's src/test/bench);
 *      implicitly-resolved tooling (ROOT_TOOLING) is allowlisted.
 *   9. Vitest alias targets: every alias `replacement` in a test-bearing config
 *      must resolve on disk — the hand-maintained alias table silently drifts
 *      as packages are renamed or removed (TOL-F6). Checked across
 *      `vitest.config.*`, the shared `vitest.aliases.ts`, and any
 *      `vite.config.*` that carries a `test` block (APP-C). Recognized
 *      spellings are `resolve(__dirname, '<path>')`,
 *      `fileURLToPath(new URL('<path>', import.meta.url))`, the repo-root
 *      `resolve(<identifier>, '<path>')` form used by the shared table, and a
 *      bare quoted path; anything else after `replacement:` warns.
 *  10. App manifests (`apps/*`, private): the same closure/dead-dependency
 *      discipline applies — every import in an app source dir (src/test/
 *      client/views/e2e) and in the app-root `*.config.{ts,mts,mjs,js}` files
 *      must be declared, and no declared dependency may be imported nowhere.
 *      Build tooling invoked by name (APP_TOOLING) and asset-only runtime deps
 *      (APP_ASSET_DEPS) are exempt.
 *  11. Alias coverage: every workspace package has an entry in the root
 *      `vitest.aliases.ts` `ndigoAliases` table, so tests resolve `@ndigo/*`
 *      imports to `src/` rather than a stale built `lib/` (TST-B).
 *  12. No relative import escapes the repository root: a tracked relative
 *      specifier that resolves outside the checkout makes its lane
 *      irreproducible on a fresh clone (BLK-1). Bare/alias specifiers and
 *      `node:` builtins are host-provided and exempt.
 *  13. Publishable surface: every directory under `packages/` is a consumer
 *      package — a `package.json` must exist, must not be `private: true`,
 *      and must carry the consumer artifacts (legacy contract + docs
 * standard).
 *  14. Capability facts: an optional `ndigo` block declares `surfaces`,
 *      `capabilities`, and an optional `skill`. Unknown keys are rejected, and
 *      every capability reference must agree with the shipped catalog in both
 *      directions (the capability names the package; the package declares it).
 *
 * Run: `node scripts/check-manifests.mjs` (wired into `pnpm manifest:check`
 * and `.github/workflows/ci.yml`).
 */

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importsOf, extractImports, tokenize, SKIP_DIRS, SOURCE_DIRS, DEV_DIRS } from './import-scanner.mjs';
import { surfaceViolations } from './package-surface.mjs';
import {
    crossCheckEntryPackages,
    entryManifestProblems,
    parseEntryCatalog,
    parsePackageMap,
} from './entry-packages.mjs';
import { ndigoBlockProblems, readCapabilityCatalog } from '../tools/agent-content/_capabilities.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PACKAGES = join(ROOT, 'packages');
const APPS = join(ROOT, 'apps');
const NDIGO_PREFIX = '@ndigo/';

/**
 * Packages whose peerDependencies must contain exactly these entries:
 * host-provided plugin contract or host-provided types the package
 * deliberately does not install itself.
 */
const PEER_ALLOWLIST = {
    '@ndigo/oxlint-plugin': ['oxlint'],
    // Optional instrumentation drivers: each wraps a sibling package's
    // contract when the app installs it, so they are app-provided peers —
    // never hard dependencies of the telemetry package.
    '@ndigo/telemetry-node': [
        'ws',
        '@ndigo/auth-server',
        '@ndigo/boot',
        '@ndigo/cluster',
        '@ndigo/orm-drizzle',
        '@ndigo/redis',
    ],
    '@ndigo/telemetry-web': ['@ndigo/auth-client'],
    // Asset-only runtime feature dep for the OpenAPI docs UI:
    // the platform serves the files but code never imports the module.
    '@ndigo/platform-node': ['swagger-ui-dist'],
    // Node-only capability subpaths: connection-only consumers need none of these.
    '@ndigo/redis': [
        '@ndigo/cache',
        '@ndigo/factory',
        '@ndigo/jobs',
        '@ndigo/locks',
        '@ndigo/rate-limit',
        '@ndigo/socket',
    ],
    // OPTIONAL peer:.toon config files decode through a lazy
    // variable-specifier dynamic import; consumers who never use TOON
    // install nothing and bundlers never resolve the module.
    '@ndigo/boot': ['@toon-format/toon'],
    // OpenFeature bridge: the SDKs are the app-installed provider
    // runtimes — one singleton copy per app; the `./web` subpath's consumer
    // installs only the web SDK.
    '@ndigo/flags-openfeature': ['@openfeature/server-sdk', '@openfeature/web-sdk'],
};

/** Dev-tooling that is imported/invoked by configs and tests but is not a package concern. */
const TOOLING = new Set(['typescript', 'vitest', 'tsx', 'nx', 'oxlint', 'oxfmt', 'jsdom', 'msw']);

/**
 * Implicitly-resolved tooling in the root manifest: binaries and plugins
 * invoked/loaded by name rather than imported, so the import scanner cannot
 * see them. Extends TOOLING for the root-manifest dead-devDep rule.
 */
const ROOT_TOOLING = new Set([
    ...TOOLING,
    'typedoc', // spawned by scripts/doc-api.mjs
    'typedoc-plugin-markdown', // typedoc `plugin` entry, loaded by name
    'oxlint-tsgolint', // oxlint --type-aware backend (declared peer of oxlint)
    'tsrs', // root `typecheck:fast` script — CLI invoked (tsrs -b), deliberately pinned to a 7.1-dev snapshot
    'typescript-6', // TypeDoc peer flavor — relink target for scripts/typedoc-ts-shim.mjs (not importable); keeps docs working where the `../todomvc` members (their TS 6.0.3) are absent, e.g. CI
    'esbuild', // Vite's esbuild transform path (app client builds need decorator lowering; oxc 0.153 passes them through)
    'knip', // root `audit:dead` script — CLI invoked (knip), never imported
    'fallow', // root `audit:cycles` script — CLI invoked (fallow architecture), never imported
    '@vitest/coverage-v8', // vitest `--coverage` backend, resolved by vitest at runtime (never imported in workspace code)
]);

/**
 * App source dirs. `src`/`client`/`views` ship in the built bundle; `test`/
 * `e2e` are dev-time inputs. A private app obeys the same closure discipline
 * as a publishable package.
 */
const APP_SOURCE_DIRS = new Set(['src', 'client', 'views']);
const APP_DEV_DIRS = new Set(['test', 'e2e']);

/**
 * App-only implicit dependencies the scanner cannot see: build/run tooling
 * invoked by name from package scripts (never imported) and asset-only runtime
 * deps copied by the bundler rather than imported by code.
 */
const APP_TOOLING = new Set([
    ...TOOLING,
    'vite',
    '@playwright/test',
    'storybook',
    '@storybook/addon-a11y',
    '@storybook/addon-docs',
    '@storybook/web-components-vite',
    'lit',
]);
const APP_ASSET_DEPS = new Set([
    'swagger-ui-dist', // ndigo-api serves the docs UI assets (asset-only, like the platform peer)
    'todomvc-app-css', // ndigo-todo-web copies the TodoMVC stylesheet
    '@ndigo/ui', // Storybook consumes tokens/base CSS only
]);

/**
 * Required H2 sections of every package README, in order. `Configuration` and
 * `See Also` are optional; see docs/guides/package-documentation.md.
 */
const REQUIRED_README_SECTIONS = [
    'Installation',
    'Getting Started',
    'Usage',
    'API',
    'Development',
    'Contributing',
    'License',
];

const failures = [];
const warnings = [];
const packageManifests = new Map();

function fail(pkg, message) {
    failures.push(`${pkg}: ${message}`);
}

function warn(configPath, message) {
    warnings.push(`${relative(ROOT, configPath)}: ${message}`);
}

/** Comment-free source (code + string tokens, comments dropped) — a
 * `replacement:` mentioned in a comment is never read as a real alias entry. */
function stripComments(source) {
    return tokenize(source)
        .filter((token) => token.kind !== 'comment')
        .map((token) => token.text)
        .join('');
}

/**
 * Relative import/export/dynamic-import/require specifiers, captured from code
 * context only: a string is read as a specifier solely when the preceding code
 * token ends on `from`/`import`/`require(`, so fixture code inside strings or
 * comments can never be mistaken for a real import.
 * @returns {Set<string>} specifiers beginning with `.`
 */
function relativeSpecifiers(source) {
    const specs = new Set();
    let pending = false;
    for (const token of tokenize(source)) {
        if (token.kind === 'comment') continue;
        if (token.kind === 'str') {
            if (pending) {
                const content = token.text.slice(1, -1);
                if (content.startsWith('.')) specs.add(content);
                pending = false;
            }
            continue;
        }
        pending = /(?:(?<![.\w$])from|(?<![.\w$])import|(?<![.\w$])require(?:\.resolve)?)\b\s*\(?\s*$/.test(token.text);
    }
    return specs;
}

const sourceFileRe = /\.(ts|mts|cts|tsx|mjs|js|cjs|jsx)$/;

/** True when a committed .js/.cjs/.jsx file is emitted output (a TS twin exists). */
function hasTsTwin(dir, file) {
    const base = file.replace(/\.(js|cjs|jsx)$/, '');
    return ['.ts', '.mts', '.cts', '.tsx'].some((ext) => existsSync(join(dir, base + ext)));
}

/** Every tracked source file under `dir` (recursively), skipping build output. */
function walkSourceFiles(dir, out = []) {
    let entries;
    try {
        entries = readdirSync(dir);
    } catch {
        return out;
    }
    for (const entry of entries) {
        const path = join(dir, entry);
        const stat = statSync(path);
        if (stat.isDirectory()) {
            if (!SKIP_DIRS.has(entry)) walkSourceFiles(path, out);
        } else if (sourceFileRe.test(entry) && !(/\.(js|cjs|jsx)$/.test(entry) && hasTsTwin(dir, entry))) {
            out.push(path);
        }
    }
    return out;
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolve an alias `replacement` expression to its on-disk target.
 * Recognized spellings:
 *   - `resolve(__dirname, '<path>')`                              (base: config dir)
 *   - `fileURLToPath(new URL('<path>', import.meta.url))`         (base: config dir)
 *   - `resolve(<identifier>, '<path>')` for any other identifier  (base: repo root,
 *     the shared `vitest.aliases.ts` table is repo-root-absolute)
 *   - a bare quoted `'<path>'`
 * @returns {{base: 'config'|'root', path: string}|null}
 */
function aliasTargetFromReplacement(tail) {
    let match;
    if ((match = /^(?:path\.)?resolve\(\s*__dirname\s*,\s*(['"])([^'"]+)\1\s*\)/.exec(tail))) {
        return { base: 'config', path: match[2] };
    }
    if ((match = /^fileURLToPath\(\s*new\s+URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)\s*\)/.exec(tail))) {
        return { base: 'config', path: match[2] };
    }
    if ((match = /^(?:path\.)?resolve\(\s*[A-Za-z_$][\w$]*\s*,\s*(['"])([^'"]+)\1\s*\)/.exec(tail))) {
        return { base: 'root', path: match[2] };
    }
    if ((match = /^(['"])([^'"]+)\1/.exec(tail))) {
        return { base: 'config', path: match[2] };
    }
    return null;
}

/** Every specifier imported anywhere in the workspace — feeds the root rule. */
const workspaceUsage = importsOf(ROOT, DEV_DIRS);
// Root `src/` is repo-only source: its imports count as usage too.
for (const spec of importsOf(ROOT, SOURCE_DIRS)) workspaceUsage.add(spec);

// Repo-only tooling under `tools/` is workspace code too: its imports
// count as usage for the root manifest's shared tooling pool (e.g. @nx/devkit).
const toolsRoot = join(ROOT, 'tools');
if (existsSync(toolsRoot)) {
    for (const dir of readdirSync(toolsRoot)) {
        const toolDir = join(toolsRoot, dir);
        if (!statSync(toolDir).isDirectory()) continue;
        for (const spec of importsOf(toolDir, SOURCE_DIRS)) workspaceUsage.add(spec);
        for (const spec of importsOf(toolDir, DEV_DIRS)) workspaceUsage.add(spec);
    }
}

// Rule 13: `packages/` is the published surface — every directory in
// it must be a consumer package: a `package.json` must exist and must not be
// `private` (the `files`/`exports` requirement is the legacy contract checked
// below).
//
// Rule 14 reads the shipped capability catalog once: the `ndigo` blocks in
// package manifests are validated against the same authored entries the CLI
// serves, so a stale fact fails here rather than in the consumer's editor.
const capabilityCatalog = readCapabilityCatalog(join(PACKAGES, 'ndigo-cli', 'assets', 'capabilities'));
const capabilityIds = new Set(capabilityCatalog.capabilities.map((capability) => capability.id));
const skillsDir = join(ROOT, 'tools', 'agent-content', 'skills');
const skillIds = new Set(
    existsSync(skillsDir)
        ? readdirSync(skillsDir).filter((entry) => existsSync(join(skillsDir, entry, 'SKILL.md')))
        : []
);
for (const dir of readdirSync(PACKAGES)) {
    const pkgPath = join(PACKAGES, dir, 'package.json');
    if (!existsSync(pkgPath)) {
        for (const violation of surfaceViolations(dir, null)) fail(dir, violation);
        continue;
    }
    let manifest;
    try {
        manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
        fail(dir, 'unparseable package.json');
        continue;
    }
    const name = manifest.name ?? dir;
    packageManifests.set(name, { dir, manifest });
    for (const violation of surfaceViolations(dir, manifest)) fail(name, violation);
    const runtime = importsOf(join(PACKAGES, dir), SOURCE_DIRS);
    const dev = importsOf(join(PACKAGES, dir), DEV_DIRS);
    for (const spec of runtime) workspaceUsage.add(spec);
    for (const spec of dev) workspaceUsage.add(spec);
    const ndigoSelf = name; // manifest.name already carries the @ndigo/ scope

    const dependencies = manifest.dependencies ?? {};
    const devDependencies = manifest.devDependencies ?? {};
    const peerDependencies = manifest.peerDependencies ?? {};

    // Legacy contract
    if (manifest.license !== 'ISC') fail(name, `license is ${String(manifest.license)}, expected ISC`);
    if (manifest.type !== 'module') fail(name, `type must be "module"`);
    if (typeof manifest.sideEffects === 'undefined') fail(name, `sideEffects must be declared`);
    if (!manifest.exports?.['.']?.types || !(manifest.exports['.'].default || manifest.exports['.'].import)) {
        fail(name, `exports["."] must carry "types" plus a "default" or "import" entry`);
    }
    for (const [section, deps] of [
        ['dependencies', dependencies],
        ['devDependencies', devDependencies],
        ['peerDependencies', peerDependencies],
    ]) {
        for (const [dep, version] of Object.entries(deps)) {
            if (dep.startsWith(NDIGO_PREFIX) && !version.startsWith('~0.0.1')) {
                fail(name, `${section}.${dep} uses ${version}, expected ~0.0.1`);
            }
        }
    }

    // Documentation standard (see docs/guides/package-documentation.md)
    const readmePath = join(PACKAGES, dir, 'README.md');
    const readme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';
    if (readme.trim().length < 200) {
        fail(name, `README.md must exist with real content (docs/guides/package-documentation.md)`);
    } else {
        const h2s = readme
            .split('\n')
            .filter((line) => line.startsWith('## '))
            .map((line) => line.slice(3).trim());
        const positions = REQUIRED_README_SECTIONS.map((section) => h2s.indexOf(section));
        const missing = REQUIRED_README_SECTIONS.filter((_, index) => positions[index] === -1);
        if (missing.length > 0) {
            fail(
                name,
                `README.md is missing required section(s) ${missing.map((s) => `"## ${s}"`).join(', ')} — the required H2 set is defined in docs/guides/package-documentation.md`
            );
        } else if (positions.some((position, index) => index > 0 && position < positions[index - 1])) {
            fail(
                name,
                `README.md required sections are out of order — expected ${REQUIRED_README_SECTIONS.map((s) => `"## ${s}"`).join(' → ')} (docs/guides/package-documentation.md)`
            );
        }
    }
    const desc = manifest.description ?? '';
    if (desc.length < 25 || /^ndigo\s+\w+$/i.test(desc.trim())) {
        fail(name, `description is generic or too short: "${desc}" (docs standard)`);
    }
    if (!manifest.author) fail(name, `author is required (docs standard)`);
    if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) {
        fail(name, `keywords must be a non-empty array (docs standard)`);
    }
    if (Array.isArray(manifest.keywords) && new Set(manifest.keywords).size !== manifest.keywords.length) {
        fail(name, `keywords contain duplicates (docs standard)`);
    }
    // Documentation standard (see docs/guides/package-documentation.md): every
    // publishable package ships its compiled lib/ and generated api/.
    if (!Array.isArray(manifest.files) || !manifest.files.includes('api') || !manifest.files.includes('lib')) {
        fail(name, `files must include "api" and "lib" (docs standard)`);
    }

    // Rule 14: the optional `ndigo` block agrees with the shipped catalog.
    if (manifest.ndigo !== undefined) {
        for (const problem of ndigoBlockProblems(manifest.ndigo, {
            packageName: name,
            capabilityIds,
            skillIds,
            capabilities: capabilityCatalog.capabilities,
        })) {
            fail(name, problem);
        }
    }

    // Rule 1: runtime closure — every src/ import is a dependency
    // (allowlisted host-provided peers excepted, e.g. telemetry-node's `ws`).
    for (const spec of runtime) {
        if (spec === ndigoSelf) continue;
        if (!dependencies[spec] && !peerDependencies[spec]) {
            fail(name, `runtime import "${spec}" is not declared in dependencies`);
        }
    }

    // Rule 2: no dead dependencies.
    for (const dep of Object.keys(dependencies)) {
        if (dep === ndigoSelf) continue;
        if (!runtime.has(dep) && !peerDependencies[dep]) {
            fail(name, `dependencies.${dep} is imported nowhere in src/`);
        }
    }

    // Rule 3: every dev-time import is declared.
    for (const spec of dev) {
        if (spec === ndigoSelf) continue;
        if (!dependencies[spec] && !devDependencies[spec] && !TOOLING.has(spec) && !peerDependencies[spec]) {
            fail(name, `test/bench import "${spec}" is not declared (add to devDependencies or dependencies)`);
        }
    }

    // Rule 4: peerDependencies is allowlisted.
    const allowed = PEER_ALLOWLIST[name] ?? [];
    for (const dep of Object.keys(peerDependencies)) {
        if (!allowed.includes(dep)) fail(name, `peerDependencies.${dep} is not in the peer allowlist for this package`);
    }
    for (const dep of allowed) {
        if (!peerDependencies[dep]) fail(name, `peerDependencies must declare "${dep}" (allowlisted contract)`);
    }

    // Rule 5: devDependencies entries must be used or tooling.
    for (const [dep, version] of Object.entries(devDependencies)) {
        if (dep === ndigoSelf) continue;
        if (dep.startsWith('@types/') || TOOLING.has(dep)) continue;
        if (!dev.has(dep) && !runtime.has(dep) && !peerDependencies[dep]) {
            fail(name, `devDependencies.${dep} (${version}) is imported nowhere in test/bench`);
        }
    }
}

// Rule 10: app manifests obey the closure/dead-dependency rules too, and
// contribute to root tooling usage. `used` is the union of runtime and dev
// imports, so a dependency consumed only by tests is not flagged dead.
for (const dir of readdirSync(APPS)) {
    const pkgDir = join(APPS, dir);
    const pkgPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    let manifest;
    try {
        manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch {
        fail(dir, 'unparseable package.json');
        continue;
    }
    const name = manifest.name ?? dir;
    const runtime = importsOf(pkgDir, APP_SOURCE_DIRS);
    const dev = importsOf(pkgDir, APP_DEV_DIRS);
    // Rule 10 closure (APP-C): an app's root-level config files (vite.config.ts,
    // playwright.config.ts, …) are real import sites too — an undeclared or dead
    // dependency there is otherwise invisible to the scanner.
    for (const entry of readdirSync(pkgDir)) {
        if (!/\.config\.(ts|mts|mjs|js)$/.test(entry)) continue;
        for (const spec of extractImports(readFileSync(join(pkgDir, entry), 'utf8'))) dev.add(spec);
    }
    for (const spec of runtime) workspaceUsage.add(spec);
    for (const spec of dev) workspaceUsage.add(spec);

    const dependencies = manifest.dependencies ?? {};
    const devDependencies = manifest.devDependencies ?? {};
    const used = new Set([...runtime, ...dev]);

    // Undeclared: every app-source import must resolve from the manifest.
    // `@/` and `@registry/` are in-repo aliases: the first is the app-local
    // alias the registry installs target (see `ndigo ui add`), the second
    // points Storybook stories at the un-installed registry sources. Neither
    // is ever an npm package.
    for (const spec of used) {
        if (
            APP_TOOLING.has(spec) ||
            spec.startsWith('@types/') ||
            spec.startsWith('@/') ||
            spec.startsWith('@registry/')
        ) {
            continue;
        }
        if (!dependencies[spec] && !devDependencies[spec]) {
            fail(name, `app import "${spec}" is not declared in dependencies or devDependencies`);
        }
    }

    // Dead `dependencies`: declared but imported nowhere in the app.
    for (const dep of Object.keys(dependencies)) {
        if (APP_TOOLING.has(dep) || APP_ASSET_DEPS.has(dep)) continue;
        if (!used.has(dep)) fail(name, `dependencies.${dep} is imported nowhere in app sources`);
    }

    // Dead `devDependencies`: declared but used by no app source.
    for (const dep of Object.keys(devDependencies)) {
        if (APP_TOOLING.has(dep) || APP_ASSET_DEPS.has(dep) || dep.startsWith('@types/')) continue;
        if (!used.has(dep)) fail(name, `devDependencies.${dep} is imported nowhere in app sources`);
    }
}

// Rule 9: every alias `replacement` in a test-bearing config must resolve to an
// existing path. The alias tables are hand-maintained, so a rename or removal
// leaves a silently-dead entry (and an aspirational subpath alias can land
// before its `src/` directory). Checked per-config so each target resolves from
// the right base. Scanned set (APP-C):
//   - `vitest.config.*` for the root, every package and every app;
//   - the shared `vitest.aliases.ts` table;
//   - `vite.config.*` that carries a `test` block, where an app's vitest
//     aliases live (ndigo-todo-web's in-config test block was previously skipped).
// Recognized replacement spellings are resolved by `aliasTargetFromReplacement`;
// an unrecognized, alias-looking value warns instead of passing silently.
const aliasConfigs = new Set([join(ROOT, 'vitest.config.ts'), join(ROOT, 'vitest.aliases.ts')]);
for (const base of [PACKAGES, APPS]) {
    for (const dir of readdirSync(base)) {
        for (const ext of ['ts', 'mts', 'mjs', 'js']) {
            const vitestConfig = join(base, dir, `vitest.config.${ext}`);
            if (existsSync(vitestConfig)) aliasConfigs.add(vitestConfig);
            const viteConfig = join(base, dir, `vite.config.${ext}`);
            if (existsSync(viteConfig) && /\btest\s*:/.test(readFileSync(viteConfig, 'utf8'))) {
                aliasConfigs.add(viteConfig);
            }
        }
    }
}
for (const configPath of aliasConfigs) {
    if (!existsSync(configPath)) continue;
    const source = stripComments(readFileSync(configPath, 'utf8'));
    for (const match of source.matchAll(/replacement\s*:\s*/g)) {
        // Only object-literal members are alias entries; a `replacement` in a TS
        // type literal (`{ find: RegExp; replacement: string }`) is not a value
        // and must not warn.
        const preceding = source.slice(0, match.index).trimEnd().slice(-1);
        if (preceding !== '{' && preceding !== ',') continue;
        const tail = source.slice(match.index + match[0].length);
        const alias = aliasTargetFromReplacement(tail);
        if (!alias) {
            const preview = tail.split('\n', 1)[0].trim().slice(0, 60);
            warn(configPath, `unrecognized alias replacement "${preview}" — cannot verify its target`);
            continue;
        }
        const target = alias.base === 'root' ? resolve(ROOT, alias.path) : resolve(dirname(configPath), alias.path);
        if (!existsSync(target)) {
            fail(relative(ROOT, configPath), `alias target "${alias.path}" does not exist`);
        }
    }
}

// Rule 11: every workspace package has an entry in the root `vitest.aliases.ts`
// `ndigoAliases` table, so its tests resolve `@ndigo/*` imports to `src/` rather
// than a stale built `lib/` (TST-B). Read as text and compared by package name —
// tolerant of regex-literal keys (`^@ndigo\/core$`) and quoted keys.
const aliasesPath = join(ROOT, 'vitest.aliases.ts');
if (!existsSync(aliasesPath)) {
    fail(
        '@ndigo/js (root)',
        'vitest.aliases.ts is missing — the alias-coverage gate (TST-B) requires it; it is owned by the Wave-1 aliases workstream'
    );
} else {
    const aliasText = readFileSync(aliasesPath, 'utf8').replaceAll('\\/', '/');
    for (const dir of readdirSync(PACKAGES)) {
        const pkgPath = join(PACKAGES, dir, 'package.json');
        if (!existsSync(pkgPath)) continue;
        let name;
        try {
            name = JSON.parse(readFileSync(pkgPath, 'utf8')).name ?? dir;
        } catch {
            continue; // unparseable manifests are already reported by the loop above
        }
        // Require a standalone alias name: `@ndigo/util` must not be satisfied by
        // the deeper `@ndigo/util/string` entry.
        if (!new RegExp(`${escapeRegExp(name)}(?![\\w/-])`).test(aliasText)) {
            fail(name, `no entry in the root vitest.aliases.ts ndigoAliases table (required so tests resolve src/)`);
        }
    }
}

// Rule 12: no relative import may escape the repository root. A tracked
// relative specifier that resolves outside the checkout makes its lane
// irreproducible on a fresh clone (BLK-1). Bare/alias specifiers and `node:`
// builtins are host-provided and exempt.
const trackedSourceDirs = [];
for (const dir of readdirSync(PACKAGES)) {
    if (!existsSync(join(PACKAGES, dir, 'package.json'))) continue;
    trackedSourceDirs.push([dir, join(PACKAGES, dir, 'src')], [dir, join(PACKAGES, dir, 'test')]);
}
for (const dir of readdirSync(APPS)) {
    if (!existsSync(join(APPS, dir, 'package.json'))) continue;
    for (const sub of ['src', 'client', 'test', 'e2e', 'views']) {
        trackedSourceDirs.push([dir, join(APPS, dir, sub)]);
    }
}
for (const [label, dir] of trackedSourceDirs) {
    for (const file of walkSourceFiles(dir)) {
        for (const spec of relativeSpecifiers(readFileSync(file, 'utf8'))) {
            const target = resolve(dirname(file), spec.replace(/[?#].*$/, ''));
            if (relative(ROOT, target).startsWith('..')) {
                fail(
                    label,
                    `relative import "${spec}" in ${relative(ROOT, file)} resolves outside the repository root`
                );
            }
        }
    }
}

// Root manifest — devDependencies are the workspace's shared tooling pool
// (tooling binaries resolve from the root install for every project), so the
// same dead-dependency rule applies: an entry must be imported somewhere in
// the workspace (root scripts/configs or any project's src/test/bench) or be
// implicitly-resolved tooling (ROOT_TOOLING).
const rootManifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
for (const [dep, version] of Object.entries(rootManifest.devDependencies ?? {})) {
    if (dep.startsWith('@types/') || ROOT_TOOLING.has(dep)) continue;
    if (!workspaceUsage.has(dep)) {
        fail('@ndigo/js (root)', `devDependencies.${dep} (${version}) is imported nowhere in the workspace`);
    }
}

// Rule 15: the entry-package catalog is the single source of truth for the
// packages a new application installs directly. It must agree with the
// Package Map's Entry column, every entry must be a publishable package, and
// the app generator must render its manifests from the catalog rather than
// restating the list.
const entryCatalogPath = join(ROOT, 'entry-packages.json');
if (!existsSync(entryCatalogPath)) {
    fail('entry-packages.json', 'is missing — the entry set must be written down once');
} else {
    let entryCatalog = null;
    try {
        entryCatalog = JSON.parse(readFileSync(entryCatalogPath, 'utf8'));
    } catch {
        fail('entry-packages.json', 'is not valid JSON');
    }
    if (entryCatalog !== null) {
        const { entries, problems } = parseEntryCatalog(entryCatalog);
        for (const problem of problems) fail('entry-packages.json', problem);
        for (const entry of entries) {
            const found = packageManifests.get(entry.name);
            if (found === undefined) {
                fail(entry.name, 'declared entry package has no package.json under packages/');
                continue;
            }
            for (const problem of entryManifestProblems(found.manifest)) fail(entry.name, problem);
        }
        const packageMapPath = join(ROOT, 'docs/architecture/package-map.md');
        const packageMapText = existsSync(packageMapPath) ? readFileSync(packageMapPath, 'utf8') : '';
        const packageMap = parsePackageMap(packageMapText);
        for (const problem of packageMap.problems) fail('docs/architecture/package-map.md', problem);
        for (const problem of crossCheckEntryPackages(entries, packageMap.rows)) {
            fail('entry-packages.json', problem);
        }
    }
}
const rootReadme = join(ROOT, 'README.md');
if (existsSync(rootReadme) && !readFileSync(rootReadme, 'utf8').includes('entry-packages.json')) {
    fail('README.md', 'must link entry-packages.json from the Getting Started path');
}
for (const kind of ['node', 'browser']) {
    const templatePath = join(ROOT, 'tools/generators/src/generators/app/files', kind, 'package.json.template');
    if (!existsSync(templatePath)) {
        fail('@ndigo/generators', `missing app template ${relative(ROOT, templatePath)}`);
        continue;
    }
    const template = readFileSync(templatePath, 'utf8');
    if (!template.includes('<%- entryDependencyLines %>')) {
        fail(
            '@ndigo/generators',
            `${relative(ROOT, templatePath)} must render entryDependencyLines from entry-packages.json`
        );
    }
    const dependencyBlock = /"dependencies"\s*:\s*\{([\s\S]*?)\}/.exec(template)?.[1] ?? '';
    if (/"@ndigo\/[a-z][a-z0-9-]*"\s*:/.test(dependencyBlock)) {
        fail(
            '@ndigo/generators',
            `${relative(ROOT, templatePath)} restates entry dependencies instead of reading entry-packages.json`
        );
    }
}

if (warnings.length > 0) {
    console.warn(`Manifest conformance: ${warnings.length} warning(s)`);
    for (const message of warnings) console.warn(`  ! ${message}`);
}

if (failures.length > 0) {
    console.error(`Manifest conformance: ${failures.length} deviation(s)`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
}
console.log('Manifest conformance: all packages and the root manifest conform.');
