#!/usr/bin/env node
/**
 * Packs the public `@ndigo/*` packages into a consumer mirror.
 *
 * A separate repository cannot install `@ndigo/*` from npm before 1.0. This
 * script builds the workspace, packs every public package under `packages/*`,
 * and writes the `pnpm.overrides` block a consumer needs. It is deliberately
 * outside the package graph: it adds no runtime dependency and changes no
 * published artifact.
 *
 * Usage:
 *   node scripts/pack-consumer-mirror.mjs --out /tmp/ndigo-mirror
 *   node scripts/pack-consumer-mirror.mjs --out /tmp/ndigo-mirror --skip-build
 *   node scripts/pack-consumer-mirror.mjs --out /tmp/ndigo-mirror --verify
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

/**
 * External tooling tarballs packed beside the @ndigo packages so an offline
 * consumer can resolve a test dependency declared by a shipped package.
 * `@ndigo/test` depends on axe-core; the override in `overrides.yaml` pins it
 * to this tarball instead of the public registry.
 */
const EXTERNAL_MIRROR_PACKAGES = ['axe-core'];

function option(name) {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
}

const outArg = option('--out');
if (outArg === undefined || outArg.startsWith('--')) {
    process.stderr.write('usage: node scripts/pack-consumer-mirror.mjs --out <dir> [--skip-build] [--verify]\n');
    process.exit(2);
}

const out = resolve(outArg);
if (out === root || out.startsWith(`${root}${sep}`)) {
    process.stderr.write('refusing to write the mirror inside the framework checkout\n');
    process.exit(2);
}

const skipBuild = args.includes('--skip-build');
const verify = args.includes('--verify');

mkdirSync(out, { recursive: true });
for (const entry of readdirSync(out)) {
    if (entry.endsWith('.tgz')) rmSync(join(out, entry));
}

if (!skipBuild) {
    run('pnpm', ['build'], root, 'inherit');
}

const pack = spawnSync('pnpm', ['-r', '--filter', './packages/*', 'pack', '--pack-destination', out], {
    cwd: root,
    encoding: 'utf8',
});
if (pack.status !== 0) {
    process.stderr.write(pack.stdout ?? '');
    process.stderr.write(pack.stderr ?? '');
    process.exit(pack.status ?? 1);
}

const packages = [];
for (const tarball of readdirSync(out)
    .filter((entry) => entry.endsWith('.tgz'))
    .sort()) {
    const path = join(out, tarball);
    const pkg = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json'], { encoding: 'utf8' }));
    if (!String(pkg.name ?? '').startsWith('@ndigo/') || pkg.private === true) {
        rmSync(path, { force: true });
        continue;
    }
    const serialized = JSON.stringify(pkg);
    if (serialized.includes(root) || serialized.includes('link:')) {
        process.stderr.write(`mirror: ${pkg.name} package.json leaks a source path or link protocol\n`);
        process.exit(1);
    }
    const contents = execFileSync('tar', ['-tzf', path], { encoding: 'utf8' });
    if (!contents.includes('package/lib/')) {
        process.stderr.write(`mirror: ${pkg.name} has no packaged lib/ (run the build)\n`);
        process.exit(1);
    }
    packages.push({ name: pkg.name, version: pkg.version, tarball });
}

if (packages.length === 0) {
    process.stderr.write('mirror: no public @ndigo packages were packed\n');
    process.exit(1);
}

const externalPackages = [];
for (const name of EXTERNAL_MIRROR_PACKAGES) {
    const requireFromTest = createRequire(join(root, 'packages', 'ndigo-test', 'package.json'));
    let packageJsonPath;
    try {
        packageJsonPath = requireFromTest.resolve(`${name}/package.json`);
    } catch {
        process.stderr.write(`mirror: cannot resolve external package ${name} — run pnpm install first\n`);
        process.exit(1);
    }
    const packageDir = dirname(packageJsonPath);
    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    const before = new Set(readdirSync(out).filter((entry) => entry.endsWith('.tgz')));
    const packed = spawnSync('pnpm', ['pack', '--pack-destination', out], {
        cwd: packageDir,
        encoding: 'utf8',
    });
    if (packed.status !== 0) {
        process.stderr.write(packed.stdout ?? '');
        process.stderr.write(packed.stderr ?? '');
        process.exit(packed.status ?? 1);
    }
    const added = readdirSync(out).filter((entry) => entry.endsWith('.tgz') && !before.has(entry));
    if (added.length !== 1) {
        process.stderr.write(`mirror: packing ${name} produced ${added.length} tarballs (expected 1)\n`);
        process.exit(1);
    }
    externalPackages.push({ name: pkg.name, version: pkg.version, tarball: added[0] });
}

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const manifest = {
    generatedAt: new Date().toISOString(),
    commit,
    node: process.version,
    packages,
    externalPackages,
};
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const allPackages = [...packages, ...externalPackages];
const overrides = allPackages.map((pkg) => `  ${JSON.stringify(pkg.name)}: file:${join(out, pkg.tarball)}`);
writeFileSync(
    join(out, 'overrides.yaml'),
    `# Generated by scripts/pack-consumer-mirror.mjs at ${commit}.\n` +
        '# Merge this block into the consumer pnpm-workspace.yaml.\n' +
        `overrides:\n${overrides.join('\n')}\n`
);
writeFileSync(
    join(out, 'README.md'),
    `# Ndigo consumer mirror\n\n` +
        `Packed from \`${commit}\` on ${manifest.generatedAt}.\n\n` +
        `${packages.length} public \`@ndigo/*\` packages` +
        (externalPackages.length > 0
            ? ` plus ${externalPackages.length} external tooling tarball(s) (${externalPackages.map((pkg) => pkg.name).join(', ')})`
            : '') +
        `. Point a consumer's\n` +
        '`pnpm-workspace.yaml` at `overrides.yaml`; do not copy `src/`.\n'
);

process.stdout.write(`mirror: ${packages.length} packages in ${out}\n`);
if (externalPackages.length > 0) {
    process.stdout.write(
        `mirror: external tooling: ${externalPackages.map((pkg) => `${pkg.name}@${pkg.version}`).join(', ')}\n`
    );
}
process.stdout.write(`mirror: manifest.json, overrides.yaml, README.md\n`);

if (verify) {
    verifyConsumer();
}

function verifyConsumer() {
    const consumer = mkdtempSync(join(tmpdir(), 'ndigo-consumer-'));
    const required = ['@ndigo/core', '@ndigo/platform-node', '@ndigo/cli'];
    for (const name of required) {
        if (!packages.some((pkg) => pkg.name === name)) {
            process.stderr.write(`verify: ${name} is missing from the mirror\n`);
            process.exit(1);
        }
    }
    writeFileSync(
        join(consumer, 'package.json'),
        `${JSON.stringify(
            {
                name: 'ndigo-mirror-smoke',
                private: true,
                type: 'module',
                packageManager: 'pnpm@12.16.1',
                dependencies: Object.fromEntries(required.map((name) => [name, '0.0.1'])),
            },
            null,
            2
        )}\n`
    );
    writeFileSync(
        join(consumer, 'pnpm-workspace.yaml'),
        `allowBuilds:\n  "@scarf/scarf": false\n  esbuild: true\n  sharp: false\n\n${readFileSync(join(out, 'overrides.yaml'), 'utf8')}`
    );

    const install = spawnSync('pnpm', ['install', '--prefer-offline'], { cwd: consumer, stdio: 'inherit' });
    if (install.status !== 0) {
        process.stderr.write(`verify: pnpm install failed in ${consumer}\n`);
        process.exit(install.status ?? 1);
    }

    const lock = readFileSync(join(consumer, 'pnpm-lock.yaml'), 'utf8');
    if (lock.includes('link:') || lock.includes(root)) {
        process.stderr.write('verify: the consumer lockfile resolves into the framework checkout\n');
        process.exit(1);
    }

    const doctor = spawnSync('pnpm', ['exec', 'ndigo', 'doctor', '--json'], { cwd: consumer, encoding: 'utf8' });
    if (doctor.status !== 0) {
        process.stderr.write(doctor.stdout ?? '');
        process.stderr.write(doctor.stderr ?? '');
        process.exit(doctor.status ?? 1);
    }
    let parsed;
    try {
        parsed = JSON.parse(doctor.stdout);
    } catch {
        process.stderr.write('verify: ndigo doctor did not return JSON\n');
        process.exit(1);
    }
    if (parsed.ok !== true) {
        process.stderr.write(`verify: ndigo doctor reported ok=${String(parsed.ok)}\n`);
        process.exit(1);
    }
    process.stdout.write(`verify: clean consumer install + ndigo doctor in ${consumer}\n`);
}

function run(command, argv, cwd, stdio) {
    const result = spawnSync(command, argv, { cwd, stdio });
    if (result.status !== 0) process.exit(result.status ?? 1);
}
