/**
 * Unit coverage for the agent command-contract parser.
 *
 * The parser feeds `scripts/check-agent-commands.mjs`, which resolves the real
 * route map after a build. These probes pin the resolution rules with a fake
 * tree: hidden default commands, route families, aliases, shell chains, and
 * the placeholder/flag filtering that keeps prose from producing false hits.
 *
 * Runs under `pnpm test:tooling` (`node --test`, no build required).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    buildCommandTree,
    collectCatalogReferences,
    collectCommandReferences,
    commandTokens,
    parseCommandSegments,
    resolveCommand,
} from '../tools/agent-content/_commands.mjs';

/** A leaf command stub with the shape Stricli exposes. */
function command() {
    return { brief: 'probe command', parameters: {} };
}

/** A route-map stub with the shape Stricli exposes. */
function routeMap(entries, defaultCommand) {
    return { getAllEntries: () => entries, getDefaultCommand: () => defaultCommand };
}

/** A route-map entry stub. */
function entry(name, target, options = {}) {
    return {
        name: { original: name },
        target,
        aliases: options.aliases ?? [],
        hidden: options.hidden ?? false,
    };
}

/**
 * Mirrors the CLI surface the rules depend on: a default command on `lint`, a
 * route family on `ai`, and the `g` alias for `generate`.
 */
function fixtureTree() {
    return buildCommandTree(
        routeMap([
            entry('generate', command(), { aliases: ['g'] }),
            entry('config', command()),
            entry('lint', routeMap([entry('run', command(), { hidden: true }), entry('init', command())], command())),
            entry('ai', routeMap([entry('init', command()), entry('check', command()), entry('update', command())])),
        ])
    );
}

const tree = fixtureTree();

void test('a route map with a default command resolves on its own', () => {
    assert.deepEqual(resolveCommand(tree, ['lint']), { ok: true, path: ['lint'] });
});

void test('the hidden default command resolves by name', () => {
    assert.deepEqual(resolveCommand(tree, ['lint', 'run']), { ok: true, path: ['lint', 'run'] });
});

void test('a route family and its subcommands resolve', () => {
    assert.deepEqual(resolveCommand(tree, ['ai']), { ok: true, path: ['ai'] });
    assert.deepEqual(resolveCommand(tree, ['ai', 'update']), { ok: true, path: ['ai', 'update'] });
});

void test('the colon form of a subcommand is rejected', () => {
    assert.deepEqual(resolveCommand(tree, ['ai:init']), { ok: false, path: [], token: 'ai:init' });
});

void test('an unknown subcommand under a route family is rejected', () => {
    assert.deepEqual(resolveCommand(tree, ['ai', 'bogus']), { ok: false, path: ['ai'], token: 'bogus' });
});

void test('positional arguments after a leaf command are accepted', () => {
    assert.deepEqual(resolveCommand(tree, ['generate', 'app']), { ok: true, path: ['generate'] });
    assert.deepEqual(resolveCommand(tree, ['config', 'set', 'db.primary', 'analytics']), {
        ok: true,
        path: ['config'],
    });
});

void test('route aliases resolve to the same node', () => {
    assert.deepEqual(resolveCommand(tree, ['g', 'app']), { ok: true, path: ['g'] });
});

void test('positional arguments after a default command are accepted', () => {
    assert.deepEqual(resolveCommand(tree, ['lint', 'stray']), { ok: true, path: ['lint'] });
});

void test('shell chains split into independent ndigo segments', () => {
    assert.deepEqual(parseCommandSegments('ndigo lint && ndigo typecheck'), ['ndigo lint', 'ndigo typecheck']);
    assert.deepEqual(parseCommandSegments('pnpm build; ndigo test || true'), ['ndigo test']);
});

void test('an escaped table pipe stops the segment at the first alternative', () => {
    assert.deepEqual(parseCommandSegments('ndigo config get\\|set\\|list'), ['ndigo config get']);
});

void test('a prompt marker and leading spaces are ignored', () => {
    assert.deepEqual(parseCommandSegments('  $ ndigo doctor --json'), ['ndigo doctor --json']);
});

void test('the pnpm exec invocation form normalizes to a bare segment', () => {
    assert.deepEqual(parseCommandSegments('pnpm exec ndigo verify --capability agent-surface'), [
        'ndigo verify --capability agent-surface',
    ]);
    assert.deepEqual(parseCommandSegments('  $ pnpm exec ndigo doctor --json'), ['ndigo doctor --json']);
});

void test('catalog id references are collected from add, verify, and get', () => {
    assert.deepEqual(collectCatalogReferences('ndigo add agent-surface --apply'), [
        { kind: 'capability', id: 'agent-surface' },
    ]);
    assert.deepEqual(collectCatalogReferences('ndigo verify --capability agent-model'), [
        { kind: 'capability', id: 'agent-model' },
    ]);
    assert.deepEqual(collectCatalogReferences('ndigo verify --capability=agent-model --json'), [
        { kind: 'capability', id: 'agent-model' },
    ]);
    assert.deepEqual(collectCatalogReferences('ndigo capabilities get background-jobs --json'), [
        { kind: 'any', id: 'background-jobs' },
    ]);
});

void test('placeholders and flag-only forms are not catalog references', () => {
    assert.deepEqual(collectCatalogReferences('ndigo verify --capability <id>'), []);
    assert.deepEqual(collectCatalogReferences('ndigo add'), []);
    assert.deepEqual(collectCatalogReferences('ndigo add <capability> --apply'), []);
    assert.deepEqual(collectCatalogReferences('ndigo capabilities get'), []);
    assert.deepEqual(collectCatalogReferences('ndigo doctor --json'), []);
});

void test('non-ndigo programs are ignored', () => {
    assert.deepEqual(parseCommandSegments('pnpm lint'), []);
});

void test('flags, placeholders, and shell marks are not verbs', () => {
    assert.deepEqual(commandTokens('ndigo ai init [dir] --json'), ['ai', 'init']);
    assert.deepEqual(commandTokens('ndigo verify --capability <id>'), ['verify']);
    assert.deepEqual(commandTokens('ndigo db new [dir] <slug>'), ['db', 'new']);
    assert.deepEqual(commandTokens('ndigo serve \\'), ['serve']);
});

void test('inline and fenced references keep their line numbers', () => {
    const markdown = [
        '# Probe',
        '',
        'Run `ndigo lint` and `ndigo ai:init`.',
        '',
        '```bash',
        'ndigo test',
        '# ndigo bogus is a comment',
        'ndigo serve',
        '```',
    ].join('\n');
    assert.deepEqual(collectCommandReferences(markdown), [
        { line: 3, text: 'ndigo lint' },
        { line: 3, text: 'ndigo ai:init' },
        { line: 6, text: 'ndigo test' },
        { line: 8, text: 'ndigo serve' },
    ]);
});

void test('inline spans inside fenced prompt prose are collected too', () => {
    const markdown = ['```text', 'Use `ndigo add agent-surface` here.', '```'].join('\n');
    assert.deepEqual(collectCommandReferences(markdown), [
        { line: 2, text: 'Use `ndigo add agent-surface` here.' },
        { line: 2, text: 'ndigo add agent-surface' },
    ]);
});
