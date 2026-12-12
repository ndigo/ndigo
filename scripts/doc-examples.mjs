#!/usr/bin/env node
/**
 * TSDoc and README example checker.
 *
 * Extracts fenced code blocks from `@example` tags in package source, then:
 *
 * - **Syntax-checks** every block as TypeScript (a diagnostic is an error).
 * - **Type-checks** every block that is self-contained — one that imports what
 *   it uses. Self-contained examples are the standard for class-level
 *   documentation (see STYLE_GUIDE §5), because a reader can copy them as-is;
 *   checking them against the package's own declarations catches renamed
 *   symbols and changed signatures that a syntax check cannot see.
 *
 * Fragments (method-level examples that reference an enclosing context) stay
 * syntax-checked only: they are intentionally partial.
 *
 * Package READMEs get the same treatment for their ```ts fences, with three
 * adjustments for how README examples are written:
 *
 * - A fence that quotes a relative specifier references the reader's own
 *   files, and a fence whose diagnostics are only `Cannot find name` uses
 *   ambient context (`context`, `dispatcher`, ...) — both are contextual
 *   fragments, listed as warnings, never fatal.
 * - A `Cannot find module` failure is fatal unless the specifier is real — a
 *   workspace package (READMEs may illustrate composition with siblings the
 *   package itself does not depend on) or an installed dependency.
 * - Every named import from an `@ndigo/*` specifier is checked against the
 *   target package's declaration surface (its `exports` d.ts, via the type
 *   checker), so renamed exports are caught even when the fence cannot
 *   resolve from the README's own package.
 *
 * Every `ndigo` command span in a package README resolves against the CLI's
 * route map, and every capability id it names resolves against the shipped
 * catalog — the same contract `check-agent-commands.mjs` enforces on agent
 * content.
 *
 * Requires built declarations (`pnpm build`) for cross-package imports and the
 * CLI route map to resolve, the same precondition as `pnpm doc:api`.
 */
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    buildCommandTree,
    collectCatalogReferences,
    collectCommandReferences,
    commandTokens,
    parseCommandSegments,
    resolveCommand,
} from '../tools/agent-content/_commands.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript-6');

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const PACKAGES = join(ROOT, 'packages');
const CLI_ENTRY = join(PACKAGES, 'ndigo-cli', 'lib', 'index.js');
const CAPABILITIES_DIR = join(PACKAGES, 'ndigo-cli', 'assets', 'capabilities');

if (!existsSync(CLI_ENTRY)) {
    console.error(`doc examples: ${CLI_ENTRY.replace(ROOT + '/', '')} is missing — run \`pnpm build\` first`);
    process.exit(1);
}
const { buildCliApp } = await import(pathToFileURL(CLI_ENTRY).href);
const commandTree = buildCommandTree(buildCliApp().root);
/** `ndigo add` and `ndigo verify --capability` take capability ids. */
const capabilityIds = new Set(
    readdirSync(CAPABILITIES_DIR).filter((entry) => existsSync(join(CAPABILITIES_DIR, entry, 'capability.json')))
);
/** `ndigo capabilities get` resolves capabilities and UI items alike. */
const itemIds = new Set(
    JSON.parse(readFileSync(join(CAPABILITIES_DIR, 'items.json'), 'utf8')).items.map((item) => item.id)
);

function walk(dir, out = []) {
    for (const entry of readdirSync(dir)) {
        if (['node_modules', 'lib', 'dist', 'api'].includes(entry)) continue;
        const p = join(dir, entry);
        const st = statSync(p);
        if (st.isDirectory()) walk(p, out);
        else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts') && !entry.startsWith('_')) out.push(p);
    }
    return out;
}

/** Strips the leading ` * ` that TSDoc puts on every line of a block. */
function uncomment(code) {
    return code
        .split('\n')
        .map((line) => line.replace(/^\s*\*\s?/, ''))
        .join('\n');
}

/** Every `@example` fenced block in a source file, in order. */
function examplesOf(text) {
    const blocks = [];
    const exampleRe = /@example\b[\s\S]*?```(?:ts|typescript)?\n([\s\S]*?)```/g;
    let match;
    while ((match = exampleRe.exec(text)) !== null) blocks.push(uncomment(match[1]));
    return blocks;
}

/** A quoted relative specifier: the fence references the reader's own files. */
const relativeSpecifier = /'(\.\.?\/[^']*)'/u;

/** Workspace packages by name: `@ndigo/core` -> `ndigo-core`. */
const workspacePackages = new Map();
for (const dir of readdirSync(PACKAGES)) {
    try {
        const name = JSON.parse(readFileSync(join(PACKAGES, dir, 'package.json'), 'utf8')).name;
        if (typeof name === 'string') workspacePackages.set(name, dir);
    } catch {
        // Not a package manifest — not a workspace package.
    }
}

/**
 * Whether an import specifier names something the workspace actually ships:
 * an `@ndigo/*` package (with the requested exports subpath) or an installed
 * dependency. READMEs may illustrate composition with packages their own
 * package does not depend on, so realness — not local resolvability — is the
 * bar.
 *
 * @param {string} specifier - the import specifier.
 * @returns {boolean} true when the workspace ships the specifier.
 */
function isRealSpecifier(specifier) {
    if (specifier.startsWith('@ndigo/')) {
        const cut = specifier.indexOf('/', '@ndigo/'.length);
        const name = cut === -1 ? specifier : specifier.slice(0, cut);
        if (!workspacePackages.has(name)) return false;
        const subpath = cut === -1 ? '.' : `.${specifier.slice(cut)}`;
        const exportsMap =
            JSON.parse(readFileSync(join(PACKAGES, workspacePackages.get(name), 'package.json'), 'utf8')).exports ?? {};
        return exportsMap[subpath] !== undefined;
    }
    return isInstalled(specifier);
}

/** Memoized dependency lookups, so one miss costs one scan. */
const installed = new Map();
/**
 * Whether a non-workspace specifier is installed in the workspace (root or
 * any package's node_modules).
 *
 * @param {string} specifier - the import specifier.
 * @returns {boolean} true when installed somewhere.
 */
function isInstalled(specifier) {
    let known = installed.get(specifier);
    if (known !== undefined) return known;
    known = existsSync(join(ROOT, 'node_modules', specifier));
    if (!known) {
        for (const dir of readdirSync(PACKAGES)) {
            if (existsSync(join(PACKAGES, dir, 'node_modules', specifier))) {
                known = true;
                break;
            }
        }
    }
    installed.set(specifier, known);
    return known;
}

/** Memoized declaration surfaces for `@ndigo/*` specifiers. */
const surfaces = new Map();

/**
 * The exported names of an `@ndigo/*` specifier's declaration surface, read
 * through the type checker so `export *` chains resolve.
 *
 * @param {string} specifier - the import specifier.
 * @returns {Set<string>|null} the exported names, or null when the specifier
 *   names no workspace package, subpath, or declaration file.
 */
function exportSurface(specifier) {
    let surface = surfaces.get(specifier);
    if (surface !== undefined) return surface;
    surface = null;
    const cut = specifier.indexOf('/', '@ndigo/'.length);
    const name = cut === -1 ? specifier : specifier.slice(0, cut);
    const subpath = cut === -1 ? '.' : `.${specifier.slice(cut)}`;
    const dir = workspacePackages.get(name);
    if (dir !== undefined) {
        const entry = (JSON.parse(readFileSync(join(PACKAGES, dir, 'package.json'), 'utf8')).exports ?? {})[subpath];
        const dts = typeof entry === 'string' ? entry : entry?.types;
        if (typeof dts === 'string') {
            const path = join(PACKAGES, dir, dts);
            const program = ts.createProgram([path], COMPILER_OPTIONS);
            const source = program.getSourceFile(path);
            const moduleSymbol =
                source === undefined ? undefined : program.getTypeChecker().getSymbolAtLocation(source);
            if (moduleSymbol !== undefined) {
                surface = new Set(
                    program
                        .getTypeChecker()
                        .getExportsOfModule(moduleSymbol)
                        .map((member) => member.getName())
                );
            }
        }
    }
    surfaces.set(specifier, surface);
    return surface;
}

/**
 * Checks every named import from an `@ndigo/*` specifier against its
 * declaration surface.
 *
 * @param {{file: string}} readme - the README, for error messages.
 * @param {number} line - the fence's first code line.
 * @param {string} code - the fence content.
 * @param {Set<string>|null} only - restrict the check to these specifiers,
 *   or null for every `@ndigo/*` import in the fence.
 */
function checkImports(readme, line, code, only = null) {
    const source = ts.createSourceFile(`${readme.file}.ts`, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const specifier = statement.moduleSpecifier.text;
        if (!specifier.startsWith('@ndigo/') || (only !== null && !only.has(specifier))) continue;
        const surface = exportSurface(specifier);
        if (surface === null) {
            errors++;
            console.error(`${readme.file}:${line}: '${specifier}' names no workspace package or exports entry`);
            continue;
        }
        const clause = statement.importClause;
        if (clause === undefined) continue; // bare side-effect import
        if (clause.name !== undefined && !surface.has('default')) {
            errors++;
            console.error(`${readme.file}:${line}: '${specifier}' has no default export`);
        }
        if (ts.isNamedImports(clause.namedBindings)) {
            for (const element of clause.namedBindings.elements) {
                const name = (element.propertyName ?? element.name).text;
                if (!surface.has(name)) {
                    errors++;
                    console.error(`${readme.file}:${line}: '${specifier}' has no export '${name}'`);
                }
            }
        }
    }
}

/**
 * Every ```ts fence in a Markdown file, with the line of its first code line.
 *
 * Fence state is tracked for every language so a fence's content can never be
 * mistaken for markers; only TypeScript fences are returned.
 *
 * @param {string} markdown - the README content.
 * @returns {Array<{line: number, code: string[]}>} the TypeScript fences.
 */
function readmeTsFences(markdown) {
    const fences = [];
    let open = null;
    for (const [index, line] of markdown.split('\n').entries()) {
        if (!/^\s*```/u.test(line)) {
            if (open !== null && open.code !== null) open.code.push(line);
            continue;
        }
        if (open === null) {
            const lang = /^\s*```(\w+)/u.exec(line)?.[1] ?? '';
            open = ['ts', 'typescript'].includes(lang) ? { line: index + 2, code: [] } : { line: -1, code: null };
        } else {
            if (open.code !== null) fences.push(open);
            open = null;
        }
    }
    return fences;
}

/**
 * Validates every `ndigo` command span in a README against the CLI route map,
 * and every capability id it names against the shipped catalog.
 *
 * @param {{file: string, text: string}} readme - the README to scan.
 */
function scanCommands(readme) {
    for (const reference of collectCommandReferences(readme.text)) {
        for (const segment of parseCommandSegments(reference.text)) {
            const resolution = resolveCommand(commandTree, commandTokens(segment));
            if (!resolution.ok) {
                errors++;
                console.error(
                    `${readme.file}:${reference.line}: \`ndigo\` command not found: ${resolution.token} (${segment})`
                );
            }
            for (const { kind, id } of collectCatalogReferences(segment)) {
                const known = kind === 'any' ? capabilityIds.has(id) || itemIds.has(id) : capabilityIds.has(id);
                if (!known) {
                    errors++;
                    console.error(`${readme.file}:${reference.line}: unknown ${kind} id '${id}' (${segment})`);
                }
            }
        }
    }
}

const selfContainedExample = /^\s*import\s/m;

/**
 * Every exported class with a non-self-contained example.
 *
 * A class example must import what it uses (`selfContainedExample`) so a reader can
 * copy it as-is and `typeCheck` below can verify it. Functions keep
 * syntax-checked examples: a decorator or predicate is used where its arguments
 * already exist, so a fragment is the honest form.
 *
 * @returns `[{ file, name, kind }]` — empty when every class example is
 * self-contained.
 */
function stubSymbols(file, text) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    const stubs = [];
    for (const statement of source.statements) {
        if (!ts.isClassDeclaration(statement)) continue;
        if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
        const name = statement.name?.getText();
        if (!name) continue;
        const tags = [];
        for (const doc of ts.getJSDocCommentsAndTags(statement) ?? []) {
            if (doc.tags) tags.push(...doc.tags);
        }
        // `@internal` surface is exported for sibling modules, not consumers,
        // so it is exempt from the self-contained-example requirement.
        if (tags.some((tag) => tag.tagName.getText() === 'internal')) continue;
        const examples = tags
            .filter((tag) => tag.tagName.getText() === 'example')
            .map((tag) => commentText(tag.comment))
            .join('\n');
        if (!examples.trim()) continue; // presence is `doc-coverage`'s gate
        if (!selfContainedExample.test(examples)) {
            stubs.push({ file: file.replace(ROOT + '/', ''), name, kind: 'class' });
        }
    }
    return stubs;
}

/**
 * Flattens a JSDoc comment: TypeScript returns a NodeArray of parts when the
 * comment contains inline tags (`{@link …}`), not just a string.
 *
 * @param comment - The comment value from a JSDoc tag.
 * @returns The joined comment text.
 */
function commentText(comment) {
    if (typeof comment === 'string') {
        return comment;
    }
    if (!Array.isArray(comment)) {
        return '';
    }
    return comment
        .map((part) => {
            if (typeof part === 'string') return part;
            if (typeof part?.text === 'string') return part.text;
            return typeof part?.getText === 'function' ? part.getText() : '';
        })
        .join('');
}

const COMPILER_OPTIONS = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    // Examples span Node and browser packages, so both ambient libraries are
    // in scope: a `Buffer` snippet and a `document` snippet are equally valid.
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    types: ['node'],
    skipLibCheck: true,
    noEmit: true,
    strict: false,
};

/** `--package <name>[,<name>]` restricts the run, so one package can be checked alone. */
function packageFilter() {
    const index = process.argv.indexOf('--package');
    if (index === -1) return null;
    return new Set((process.argv[index + 1] ?? '').split(',').filter(Boolean));
}
const ONLY = packageFilter();

/**
 * Type-checks one package's self-contained examples as a single program.
 *
 * The snippets live in memory under the package's `src/` path so TypeScript's
 * own resolver finds the workspace symlinks (`@ndigo/*` -> built `lib/`), exactly
 * as a consumer's program would.
 *
 * @returns `[{ example, message }]` — empty when every snippet type-checks.
 */
function typeCheck(pkgDir, snippets) {
    if (snippets.length === 0) return [];
    const paths = snippets.map((snippet, index) => join(pkgDir, 'src', `__doc-example-${index}.ts`));
    const sources = new Map(paths.map((path, index) => [path, snippets[index].code]));

    const host = ts.createCompilerHost(COMPILER_OPTIONS);
    const { readFile, fileExists, getSourceFile } = host;
    host.fileExists = (file) => sources.has(file) || fileExists.call(host, file);
    host.readFile = (file) => sources.get(file) ?? readFile.call(host, file);
    host.getSourceFile = (file, languageVersion, onError, shouldCreate) =>
        sources.has(file)
            ? ts.createSourceFile(file, sources.get(file), languageVersion, true)
            : getSourceFile.call(host, file, languageVersion, onError, shouldCreate);

    const program = ts.createProgram(paths, COMPILER_OPTIONS, host);
    return ts
        .getPreEmitDiagnostics(program)
        .filter((diagnostic) => diagnostic.file && sources.has(diagnostic.file.fileName))
        .map((diagnostic) => {
            const index = paths.indexOf(diagnostic.file.fileName);
            const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
            const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1;
            return { example: snippets[index], message, position };
        });
}

/**
 * Syntax-checks a fence and reports diagnostics with README line numbers.
 *
 * @param {string} file - the README path, for error messages.
 * @param {number} line - the fence's first code line.
 * @param {string} code - the fence content.
 */
function reportSyntax(file, line, code) {
    const syntax =
        ts.transpileModule(code, {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, noEmit: true },
            reportDiagnostics: true,
        }).diagnostics ?? [];
    for (const diagnostic of syntax.filter((d) => d.category === ts.DiagnosticCategory.Error)) {
        errors++;
        const at =
            typeof diagnostic.start === 'number' ? line + code.slice(0, diagnostic.start).split('\n').length - 1 : line;
        console.error(`${file}:${at}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
    }
}

/**
 * Reports one type-check failure against a README fence, demoting the two
 * failure kinds that README examples legitimately produce: ambient names
 * (`context`, `dispatcher`, ...) mark the fence as a contextual fragment, and
 * a module that is real but not this package's dependency is a cross-package
 * illustration whose symbols the surface check covers instead.
 *
 * @param {{example: {file: string, line: number, code: string, unresolved: Set<string>}, message: string, position: number}} failure
 *   the type-check failure.
 */
function reportReadmeFailure(failure) {
    const at = `${failure.example.file}:${failure.example.line + failure.position - 1}`;
    const moduleMatch = /^Cannot find module '([^']+)'/.exec(failure.message);
    if (moduleMatch !== null) {
        const specifier = moduleMatch[1];
        failure.example.unresolved.add(specifier);
        if (isRealSpecifier(specifier)) {
            warning(
                `${at}: '${specifier}' does not resolve from this package — cross-package illustration; symbols checked against its surface`
            );
            return;
        }
        errors++;
        console.error(`${at}: ${failure.message}`);
        return;
    }
    if (failure.message.startsWith('Cannot find name ')) {
        warning(`${at}: ${failure.message.replace('Cannot find name ', 'ambient ')} — contextual fragment`);
        return;
    }
    errors++;
    console.error(`${at}: ${failure.message}`);
}

/**
 * Records a non-fatal finding: visible in output and the summary, never a
 * gate failure.
 *
 * @param {string} message - the finding.
 */
function warning(message) {
    warnings++;
    console.error(`⚠ ${message}`);
}

let files = 0;
let blocks = 0;
let checked = 0;
let errors = 0;
let readmeFiles = 0;
let readmeFences = 0;
let warnings = 0;
const stubs = [];

for (const pkg of readdirSync(PACKAGES)) {
    if (ONLY && !ONLY.has(pkg)) continue;
    const pkgDir = join(PACKAGES, pkg);
    const src = join(pkgDir, 'src');
    let filesHere;
    try {
        filesHere = walk(src);
    } catch {
        filesHere = [];
    }
    const selfContained = [];
    for (const file of filesHere) {
        files++;
        const text = readFileSync(file, 'utf8');
        stubs.push(...stubSymbols(file, text));
        examplesOf(text).forEach((code, index) => {
            const example = { file: file.replace(ROOT + '/', ''), index: index + 1, code };
            blocks++;
            const syntax =
                ts.transpileModule(code, {
                    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, noEmit: true },
                    reportDiagnostics: true,
                }).diagnostics ?? [];
            for (const diagnostic of syntax.filter((d) => d.category === ts.DiagnosticCategory.Error)) {
                errors++;
                console.error(
                    `${example.file}: example #${example.index}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`
                );
            }
            if (selfContainedExample.test(code)) selfContained.push(example);
        });
    }

    const readmePath = join(pkgDir, 'README.md');
    const readmeSnippets = [];
    if (existsSync(readmePath)) {
        readmeFiles++;
        const readme = { file: `packages/${pkg}/README.md`, text: readFileSync(readmePath, 'utf8') };
        scanCommands(readme);
        for (const fence of readmeTsFences(readme.text)) {
            readmeFences++;
            const code = fence.code.join('\n');
            if (selfContainedExample.test(code) && !relativeSpecifier.test(code)) {
                readmeSnippets.push({ file: readme.file, index: 0, line: fence.line, code, unresolved: new Set() });
                continue;
            }
            reportSyntax(readme.file, fence.line, code);
            checkImports(readme, fence.line, code);
        }
    }
    checked += selfContained.length + readmeSnippets.length;
    for (const failure of typeCheck(pkgDir, [...selfContained, ...readmeSnippets])) {
        if (failure.example.line === undefined) {
            errors++;
            console.error(`${failure.example.file}: example #${failure.example.index}: ${failure.message}`);
            continue;
        }
        reportReadmeFailure(failure);
    }
    for (const snippet of readmeSnippets) {
        if (snippet.unresolved.size > 0) checkImports(snippet, snippet.line, snippet.code, snippet.unresolved);
    }
}

if (process.argv.includes('--stubs')) {
    for (const stub of stubs) console.log(`${stub.file}: ${stub.kind} ${stub.name}`);
    console.log(`\n${stubs.length} class example(s) not self-contained`);
    process.exit(0);
}

for (const stub of stubs) {
    errors++;
    console.error(`${stub.file}: ${stub.kind} ${stub.name}: example is not self-contained (import what it uses)`);
}

console.log(
    `checked ${files} src files and ${readmeFiles} package READMEs, ${blocks} @example blocks + ${readmeFences} README fences (${checked} self-contained, type-checked), ${errors} error(s), ${warnings} contextual-fragment warning(s)`
);

process.exit(errors ? 1 : 0);
