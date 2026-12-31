#!/usr/bin/env node
/**
 * Adds explicit `.js` / `/index.js` extensions to relative specifiers in the
 * built ESM output.
 *
 * TypeScript runs with `moduleResolution: "Bundler"`, so source imports are
 * extensionless. `tsx` and Vite resolve them, but native Node ESM does not.
 * This post-build pass rewrites the built `.js` and `.d.ts` files in place,
 * leaving authored source untouched. It is idempotent: a specifier that already
 * has an extension or resolves to a directory index is left alone.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';

const roots = process.argv.slice(2);
const packagesDir = resolve('packages');
const packageDirs =
    roots.length > 0
        ? roots.map((root) => resolve(root))
        : readdirSync(packagesDir).map((name) => join(packagesDir, name));
const results = { files: 0, specifiers: 0, unresolved: [] };

for (const packageDir of packageDirs) {
    const lib = join(packageDir, 'lib');
    if (!existsSync(lib)) continue;
    for (const file of walk(lib)) {
        if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
        const source = readFileSync(file, 'utf8');
        const { text, changes, unresolved } = rewrite(source, dirname(file), file);
        if (changes > 0) {
            writeFileSync(file, text);
            results.files += 1;
            results.specifiers += changes;
        }
        results.unresolved.push(...unresolved);
    }
}

if (results.unresolved.length > 0) {
    for (const entry of results.unresolved) {
        process.stderr.write(
            `fix-lib-esm: cannot resolve ${entry.specifier} in ${relative(process.cwd(), entry.file)}\n`
        );
    }
    process.exit(1);
}

process.stdout.write(`fix-lib-esm: ${results.specifiers} specifiers in ${results.files} files\n`);

function rewrite(source, directory, file) {
    let changes = 0;
    const unresolved = [];
    const lines = source.split('\n').map((line) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('*') || trimmed.startsWith('//')) return line;

        let next = line;
        // Any line, not just one starting with import/export: a multi-line
        // import closes with `} from './x';`, which the old guard skipped.
        next = next.replace(/(\bfrom\s*["'])(\.\.?\/[^"']+)(["'])/g, (match, prefix, specifier, quote) => {
            const resolved = resolveSpecifier(specifier, directory);
            if (resolved === undefined) {
                unresolved.push({ file, specifier });
                return match;
            }
            if (resolved !== specifier) changes += 1;
            return `${prefix}${resolved}${quote}`;
        });
        next = next.replace(/(\bimport\s*\(\s*["'])(\.\.?\/[^"']+)(["'])/g, (match, prefix, specifier, quote) => {
            const resolved = resolveSpecifier(specifier, directory);
            if (resolved === undefined) {
                unresolved.push({ file, specifier });
                return match;
            }
            if (resolved !== specifier) changes += 1;
            return `${prefix}${resolved}${quote}`;
        });
        if (trimmed.startsWith('import ')) {
            next = next.replace(/(^import\s*["'])(\.\.?\/[^"']+)(["'])/, (match, prefix, specifier, quote) => {
                const resolved = resolveSpecifier(specifier, directory);
                if (resolved === undefined) {
                    unresolved.push({ file, specifier });
                    return match;
                }
                if (resolved !== specifier) changes += 1;
                return `${prefix}${resolved}${quote}`;
            });
        }
        return next;
    });
    return { text: lines.join('\n'), changes, unresolved };
}

function resolveSpecifier(specifier, directory) {
    if (extname(specifier) !== '') {
        return specifier;
    }
    if (existsSync(resolve(directory, `${specifier}.js`))) {
        return `${specifier}.js`;
    }
    if (existsSync(resolve(directory, specifier, 'index.js'))) {
        return `${specifier}/index.js`;
    }
    return undefined;
}

function* walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) yield* walk(path);
        else yield path;
    }
}
