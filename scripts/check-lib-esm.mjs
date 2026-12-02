#!/usr/bin/env node
/**
 * Regression check: every relative specifier in packaged ESM output must carry
 * an extension (or `/index.js`), so `node --input-type=module` can load the
 * tarball without a loader. Run after `pnpm build`.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const packagesDir = resolve('packages');
const violations = [];

for (const packageName of readdirSync(packagesDir)) {
    const lib = join(packagesDir, packageName, 'lib');
    if (!existsSync(lib)) continue;
    for (const file of walk(lib)) {
        if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
        for (const line of readFileSync(file, 'utf8').split('\n')) {
            const trimmed = line.trimStart();
            if (trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
            for (const match of line.matchAll(/(?:\bfrom\s*|import\s*\(\s*|^import\s*)["'](\.\.?\/[^"']+)["']/g)) {
                const specifier = match[1];
                if (extname(specifier) === '') {
                    violations.push({ file: relative(process.cwd(), file), specifier });
                }
            }
        }
    }
}

if (violations.length > 0) {
    process.stderr.write(`check-lib-esm: ${violations.length} relative specifier(s) without an extension\n`);
    for (const violation of violations.slice(0, 25)) {
        process.stderr.write(`  ${violation.file}: ${violation.specifier}\n`);
    }
    if (violations.length > 25) process.stderr.write(`  …and ${violations.length - 25} more\n`);
    process.stderr.write('run `pnpm build` to rewrite them\n');
    process.exit(1);
}

process.stdout.write('check-lib-esm: packaged ESM specifiers are loadable by native Node\n');

function* walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) yield* walk(path);
        else yield path;
    }
}
