/**
 * Root-tooling lane for the consumer agent content: the per-package
 * `docs/llms.txt` export index, the skill frontmatter `package` field, and
 * the direct-dependency read paths an installed application relies on.
 *
 * Runs under `pnpm test:tooling` (`node --test` — no vitest, no nx). The name
 * deliberately escapes vitest's `*.test.*` glob.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { collectPublicExports, renderPackageIndex } from '../tools/agent-content/_package-index.mjs';
import {
    capabilityProblems,
    readCapabilityCatalog,
    renderCapabilityLine,
    renderCapabilityTable,
} from '../tools/agent-content/_capabilities.mjs';
import { readSkills } from '../tools/agent-content/_skills.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Creates a throwaway skills tree with one probe skill. */
function fixtureSkills(packageLine, compatibilityLine = 'compatibility: ">=0.0.1 <0.1.0"', id = 'ndigo-probe') {
    const root = mkdtempSync(join(tmpdir(), 'ndigo-skills-'));
    mkdirSync(join(root, id));
    const frontmatter = [
        '---',
        `name: ${id}`,
        'description: Probe skill.',
        compatibilityLine,
        packageLine,
        '---',
        '',
        '# Probe',
        '',
    ].join('\n');
    writeFileSync(join(root, id, 'SKILL.md'), frontmatter, 'utf8');
    return root;
}

void test('a skill directory outside ndigo-<name> is rejected', () => {
    const root = fixtureSkills('', undefined, 'probe-skill');
    try {
        assert.throws(() => readSkills(root), /skill id must match/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('the 120-line budget counts physical lines', () => {
    const root = fixtureSkills('');
    try {
        const file = join(root, 'ndigo-probe', 'SKILL.md');
        const text = readFileSync(file, 'utf8');
        const current = text.split('\n').length - 1;
        writeFileSync(file, `${text}${'line\n'.repeat(120 - current)}`, 'utf8');
        assert.equal(readSkills(root).length, 1);
        writeFileSync(file, `${text}${'line\n'.repeat(121 - current)}`, 'utf8');
        assert.throws(() => readSkills(root), /at or below 120/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a quoted package frontmatter field is accepted and returned', () => {
    const root = fixtureSkills('package: "@ndigo/core"');
    try {
        const [skill] = readSkills(root);
        assert.equal(skill.package, '@ndigo/core');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a missing package frontmatter field stays undefined', () => {
    const root = fixtureSkills('');
    try {
        const [skill] = readSkills(root);
        assert.equal(skill.package, undefined);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a package frontmatter field outside @ndigo/<name> is rejected', () => {
    const root = fixtureSkills('package: plain-name');
    try {
        assert.throws(() => readSkills(root), /expected @ndigo\/<lower-case-name>/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a non-lower-case package name is rejected', () => {
    const root = fixtureSkills('package: "@ndigo/UI"');
    try {
        assert.throws(() => readSkills(root), /expected @ndigo\/<lower-case-name>/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a valid compatibility range is accepted and returned', () => {
    const root = fixtureSkills('');
    try {
        const [skill] = readSkills(root);
        assert.equal(skill.compatibility, '>=0.0.1 <0.1.0');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a missing compatibility range is rejected', () => {
    const root = fixtureSkills('', '');
    try {
        assert.throws(() => readSkills(root), /missing its compatibility range/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('a compatibility range without a concrete version is rejected', () => {
    const root = fixtureSkills('', 'compatibility: ">=0.1"');
    try {
        assert.throws(() => readSkills(root), /expected an npm-style range/u);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('the @ndigo/core index resolves named, star, and documented exports', () => {
    const entries = collectPublicExports(join(ROOT, 'packages', 'ndigo-core', 'src', 'index.ts'));
    assert.ok(entries.length >= 50, `expected a substantial export list, got ${entries.length}`);
    assert.ok(entries.some((entry) => entry.name === 'MediaTypes'));
    assert.ok(entries.some((entry) => entry.name === 'IllegalStateError'));
    assert.ok(entries.filter((entry) => typeof entry.doc === 'string').length >= 10);
    assert.ok(entries.every((entry) => /^[A-Za-z_$][\w$]*$/u.test(entry.name)));
});

void test('the rendered package index carries the header, subpaths, and exports', () => {
    const root = join(ROOT, 'packages', 'ndigo-core');
    const text = renderPackageIndex({ root, manifest: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) });
    assert.match(text, /^<!-- Generated by tools\/agent-content\/build\.mjs/u);
    assert.match(text, /# @ndigo\/core/u);
    assert.match(text, /## Public exports/u);
    assert.match(text, /- `MediaTypes`/u);
});

void test('a glob pattern in a doc example does not become the summary', () => {
    const root = mkdtempSync(join(tmpdir(), 'ndigo-package-'));
    try {
        mkdirSync(join(root, 'src'));
        writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@ndigo/probe' }), 'utf8');
        writeFileSync(
            join(root, 'src', 'index.ts'),
            [
                '/**',
                ' * Applies include/exclude patterns to a value.',
                ' *',
                ' * @example',
                ' * ```ts',
                " * const match = (pattern: string) => pattern === '/api/**';",
                " * console.log(matchesPathPatterns('/api/admin/users', match)); // false",
                ' * ```',
                ' */',
                'export const probe = 1;',
                '',
            ].join('\n'),
            'utf8'
        );
        const text = renderPackageIndex({ root, manifest: { name: '@ndigo/probe' } });
        assert.match(text, /- `probe` — Applies include\/exclude patterns to a value\./u);
        assert.ok(!text.includes("— '"), 'summary must not start inside the example');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

void test('the rendered package index carries composed capabilities', () => {
    const root = join(ROOT, 'packages', 'ndigo-mcp');
    const entry = {
        id: 'agent-surface',
        kind: 'capability',
        summary: 'Probe capability.',
        packages: ['@ndigo/mcp'],
        guide: '48-agent-facing-surfaces',
        ops: [],
        checks: [],
    };
    const text = renderPackageIndex({
        root,
        manifest: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
        capabilities: [entry],
    });
    assert.match(text, /## Capabilities/u);
    assert.ok(text.includes(renderCapabilityLine(entry)));
});

/** Reads every workspace package manifest the generator sees. */
function workspacePackages() {
    return readdirSync(join(ROOT, 'packages'))
        .filter((entry) => existsSync(join(ROOT, 'packages', entry, 'package.json')))
        .map((entry) => ({
            root: join(ROOT, 'packages', entry),
            manifest: JSON.parse(readFileSync(join(ROOT, 'packages', entry, 'package.json'), 'utf8')),
        }))
        .sort((left, right) => left.manifest.name.localeCompare(right.manifest.name));
}

void test('the shipped capability catalog passes reference integrity', () => {
    const catalogDir = join(ROOT, 'packages', 'ndigo-cli', 'assets', 'capabilities');
    const catalog = readCapabilityCatalog(catalogDir);
    assert.deepEqual(catalog.errors, []);
    const problems = capabilityProblems({
        root: ROOT,
        catalogDir,
        catalog,
        packages: workspacePackages(),
        skills: readSkills(join(ROOT, 'tools', 'agent-content', 'skills')),
    });
    assert.deepEqual(problems, []);
});

void test('the generated capability table covers every manifest and marks verified rows', () => {
    const catalogDir = join(ROOT, 'packages', 'ndigo-cli', 'assets', 'capabilities');
    const catalog = readCapabilityCatalog(catalogDir);
    const table = renderCapabilityTable(catalog.capabilities);
    const rows = table.split('\n');
    for (const capability of catalog.capabilities) {
        const row = rows.find((line) => line.includes(`\`ndigo add ${capability.id}\``));
        assert.ok(row !== undefined, `no table row for ${capability.id}`);
        assert.ok(row.includes(`\`ndigo add ${capability.id}\``), `no install command for ${capability.id}`);
        assert.ok(row.includes(`\`${capability.entry[0]}\``), `no entry symbol for ${capability.id}`);
        if (capability.status === 'verified') assert.ok(row.includes('**Verified**'), capability.id);
    }
    assert.ok(
        catalog.capabilities.some((capability) => capability.status !== 'verified'),
        'the table must keep exercisable cataloged rows'
    );
});

void test('a capability naming an unknown package fails validation', () => {
    const catalogDir = join(ROOT, 'packages', 'ndigo-cli', 'assets', 'capabilities');
    const catalog = readCapabilityCatalog(catalogDir);
    const [first] = catalog.capabilities;
    const broken = {
        ...catalog,
        capabilities: [{ ...first, packages: ['@ndigo/not-a-package'] }],
    };
    const problems = capabilityProblems({
        root: ROOT,
        catalogDir,
        catalog: broken,
        packages: workspacePackages(),
        skills: readSkills(join(ROOT, 'tools', 'agent-content', 'skills')),
    });
    assert.ok(
        problems.some((problem) => problem.includes('names unknown package "@ndigo/not-a-package"')),
        problems.join('; ')
    );
});

void test('an undeclared template placeholder fails validation', () => {
    const catalogDir = join(ROOT, 'packages', 'ndigo-cli', 'assets', 'capabilities');
    const catalog = readCapabilityCatalog(catalogDir);
    const surface = catalog.capabilities.find((capability) => capability.id === 'agent-surface');
    assert.ok(surface !== undefined);
    const broken = {
        ...catalog,
        capabilities: [{ ...surface, variables: [] }],
    };
    const problems = capabilityProblems({
        root: ROOT,
        catalogDir,
        catalog: broken,
        packages: workspacePackages(),
        skills: readSkills(join(ROOT, 'tools', 'agent-content', 'skills')),
    });
    assert.ok(
        problems.some((problem) => problem.includes('uses undeclared variable "{{configuration}}"')),
        problems.join('; ')
    );
});

void test('a direct dependency exposes the installed llms.txt through node_modules', () => {
    const index = join(ROOT, 'apps', '05-ndigo-api', 'node_modules', '@ndigo', 'core', 'docs', 'llms.txt');
    assert.ok(existsSync(index), `expected ${index}; run pnpm install and pnpm agent-content:build`);
    const text = readFileSync(index, 'utf8');
    assert.ok(text.length > 0);
    assert.match(text, /@ndigo\/core/u);
});

void test('every manifest guide ships with its body and manifest in the CLI assets', () => {
    const sourceDir = join(ROOT, 'docs', 'guides');
    const assetsDir = join(ROOT, 'packages', 'ndigo-cli', 'assets', 'agent');
    const manifestText = readFileSync(join(sourceDir, 'guides.json'), 'utf8');
    assert.equal(readFileSync(join(assetsDir, 'guides.json'), 'utf8'), manifestText);
    const manifest = JSON.parse(manifestText);
    const guides = [...manifest.groups.flatMap((group) => group.guides), ...(manifest.contributing ?? [])];
    assert.ok(guides.length >= 50, `expected a substantial guide set, got ${guides.length}`);
    assert.deepEqual(readdirSync(join(assetsDir, 'guides')).sort(), guides.map((guide) => `${guide.slug}.md`).sort());
    for (const guide of guides) {
        assert.equal(
            readFileSync(join(assetsDir, 'guides', `${guide.slug}.md`), 'utf8'),
            readFileSync(join(sourceDir, `${guide.slug}.md`), 'utf8'),
            guide.slug
        );
    }
});

void test('the docs index points agents at the shipped guides and published copies', () => {
    const sourceDir = join(ROOT, 'docs', 'guides');
    const manifest = JSON.parse(readFileSync(join(sourceDir, 'guides.json'), 'utf8'));
    const guides = [...manifest.groups.flatMap((group) => group.guides), ...(manifest.contributing ?? [])];
    const index = readFileSync(join(ROOT, 'packages', 'ndigo-cli', 'assets', 'agent', 'docs-index.md'), 'utf8');
    assert.match(index, /`ndigo docs <slug>`/u);
    assert.match(index, /assets\/agent\/guides\/<slug>\.md/u);
    assert.match(index, /https:\/\/ndigo\.dev\/guides\/<slug>\//u);
    for (const guide of guides) assert.ok(index.includes(`- \`${guide.slug}\` — `), guide.slug);
});
