#!/usr/bin/env node
/**
 * TSDoc example checker.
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
 * Requires built declarations (`pnpm build`) for cross-package imports to
 * resolve, the same precondition as `pnpm doc:api`.
 */
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const ts = require('typescript-6');

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PACKAGES = join(ROOT, 'packages');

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
            .map((tag) => (typeof tag.comment === 'string' ? tag.comment : ''))
            .join('\n');
        if (!examples.trim()) continue; // presence is `doc-coverage`'s gate
        if (!selfContainedExample.test(examples)) {
            stubs.push({ file: file.replace(ROOT + '/', ''), name, kind: 'class' });
        }
    }
    return stubs;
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
            return { example: snippets[index], message };
        });
}

let files = 0;
let blocks = 0;
let checked = 0;
let errors = 0;
const stubs = [];

for (const pkg of readdirSync(PACKAGES)) {
    if (ONLY && !ONLY.has(pkg)) continue;
    const src = join(PACKAGES, pkg, 'src');
    let filesHere;
    try {
        filesHere = walk(src);
    } catch {
        continue;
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
    checked += selfContained.length;
    for (const failure of typeCheck(join(PACKAGES, pkg), selfContained)) {
        errors++;
        console.error(`${failure.example.file}: example #${failure.example.index}: ${failure.message}`);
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
    `checked ${files} files, ${blocks} example blocks (${checked} self-contained, type-checked), ${errors} error(s)`
);

process.exit(errors ? 1 : 0);
