/**
 * Root-tooling lane for `entry-packages.mjs` — the catalog and Package Map
 * agreement behind the entry-package rule in `manifest:check`.
 *
 * Runs under `pnpm test:tooling` (`node --test` — no vitest, no nx). The name
 * deliberately escapes vitest's `*.test.*` glob.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    crossCheckEntryPackages,
    entryManifestProblems,
    parseEntryCatalog,
    parseEntryCell,
    parsePackageMap,
} from './entry-packages.mjs';

function catalog(overrides = {}) {
    return { node: ['@ndigo/boot'], browser: ['@ndigo/platform-web'], ...overrides };
}

function packageMap(entries) {
    const rows = entries.map(([name, entry]) => `| \`${name}\` | 0 | iso | ${entry} | Purpose | — |`);
    return [
        '| Package | Layer | Platform | Entry | Purpose | Runtime deps |',
        '| :--- | :--- | :--- | :--- | :--- | :--- |',
        ...rows,
    ].join('\n');
}

void test('a valid catalog yields one entry per package with every installing kind', () => {
    const result = parseEntryCatalog({
        $comment: 'x',
        node: ['@ndigo/util', '@ndigo/context'],
        browser: ['@ndigo/context'],
    });

    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.entries, [
        { name: '@ndigo/context', kinds: ['browser', 'node'] },
        { name: '@ndigo/util', kinds: ['node'] },
    ]);
});

void test('the catalog rejects unknown keys, bad names, duplicates, and empty kinds', () => {
    const result = parseEntryCatalog({
        electron: ['@ndigo/context'],
        node: ['@ndigo/context', '@ndigo/context', 'not-a-package'],
        browser: [],
    });

    assert.equal(result.entries.length, 1);
    assert.deepEqual(result.problems, [
        'entry-packages.json has unknown key "electron" (expected "node", "browser", or "$comment")',
        'entry-packages.json "browser" must be a non-empty array of package names',
        'entry-packages.json lists @ndigo/context twice under "node"',
        'entry-packages.json "node" contains an invalid package name: "not-a-package"',
    ]);
});

void test('the catalog rejects a non-object root', () => {
    assert.deepEqual(parseEntryCatalog([]).problems, ['entry-packages.json must be a JSON object']);
});

void test('the Entry cell splits kinds and treats the em dash as not-an-entry', () => {
    assert.deepEqual(parseEntryCell('node · browser'), ['node', 'browser']);
    assert.deepEqual(parseEntryCell('Node, Browser'), ['node', 'browser']);
    assert.deepEqual(parseEntryCell('—'), []);
    assert.deepEqual(parseEntryCell(''), []);
});

void test('a map with an Entry column yields one row per package', () => {
    const result = parsePackageMap(packageMap([['@ndigo/boot', 'node']]));

    assert.deepEqual(result.problems, []);
    assert.deepEqual([...result.rows], [['@ndigo/boot', 'node']]);
});

void test('a map without an Entry column is a problem', () => {
    const result = parsePackageMap('| Package | Layer |\n| :--- | :--- |\n| `@ndigo/boot` | 1 |');

    assert.deepEqual(result.problems, ['Package Map has no table with an "Entry" column']);
});

void test('an entry package must be publishable-shaped', () => {
    assert.deepEqual(
        entryManifestProblems({
            private: true,
            exports: {},
            files: ['dist'],
        }),
        [
            'entry package must be publishable (remove "private": true)',
            'entry package must export "." with "types" plus a "default" or "import" entry',
            'entry package must ship "api" and "lib" in files',
        ]
    );
    assert.deepEqual(
        entryManifestProblems({
            exports: { '.': { types: './lib/index.d.ts', default: './lib/index.js' } },
            files: ['api', 'lib'],
        }),
        []
    );
});

void test('catalog and map agree when both directions match', () => {
    const { entries } = parseEntryCatalog(catalog());
    const { rows } = parsePackageMap(
        packageMap([
            ['@ndigo/boot', 'node'],
            ['@ndigo/platform-web', 'browser'],
        ])
    );

    assert.deepEqual(crossCheckEntryPackages(entries, rows), []);
});

void test('a catalog entry with no map marker is drift', () => {
    const { entries } = parseEntryCatalog(catalog());
    const { rows } = parsePackageMap(
        packageMap([
            ['@ndigo/boot', '—'],
            ['@ndigo/platform-web', 'browser'],
        ])
    );

    assert.deepEqual(crossCheckEntryPackages(entries, rows), [
        '@ndigo/boot is listed in entry-packages.json but is not marked in the Package Map',
    ]);
});

void test('a map marker absent from the catalog is drift', () => {
    const { entries } = parseEntryCatalog(catalog());
    const { rows } = parsePackageMap(
        packageMap([
            ['@ndigo/boot', 'node'],
            ['@ndigo/platform-web', 'browser'],
            ['@ndigo/core', 'node'],
        ])
    );

    assert.deepEqual(crossCheckEntryPackages(entries, rows), [
        'Package Map marks @ndigo/core as an entry (node) but entry-packages.json does not list it',
    ]);
});

void test('a kind mismatch in either direction is drift', () => {
    const { entries } = parseEntryCatalog(catalog());
    const { rows } = parsePackageMap(
        packageMap([
            ['@ndigo/boot', 'node · browser'],
            ['@ndigo/platform-web', 'node'],
        ])
    );

    assert.deepEqual(crossCheckEntryPackages(entries, rows), [
        'Package Map marks @ndigo/boot as an entry for browser but entry-packages.json does not',
        '@ndigo/platform-web is an entry for browser in entry-packages.json but the Package Map omits it',
        'Package Map marks @ndigo/platform-web as an entry for node but entry-packages.json does not',
    ]);
});

void test('a catalog entry with no map row is drift', () => {
    const { entries } = parseEntryCatalog(catalog());
    const { rows } = parsePackageMap(packageMap([['@ndigo/boot', 'node']]));

    assert.deepEqual(crossCheckEntryPackages(entries, rows), [
        '@ndigo/platform-web is listed in entry-packages.json but has no Package Map row',
    ]);
});

void test('an unknown Entry value is drift', () => {
    const { entries } = parseEntryCatalog(catalog());
    const { rows } = parsePackageMap(
        packageMap([
            ['@ndigo/boot', 'node · electron'],
            ['@ndigo/platform-web', 'browser'],
        ])
    );

    assert.deepEqual(crossCheckEntryPackages(entries, rows), [
        'Package Map row @ndigo/boot has unknown Entry value(s) electron',
    ]);
});
