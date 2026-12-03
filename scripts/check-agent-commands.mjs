#!/usr/bin/env node
/**
 * Agent command contract: every `ndigo …` reference in agent-facing content
 * must resolve against the CLI's own route map, and every catalog id it names
 * (`ndigo add <id>`, `ndigo verify --capability <id>`,
 * `ndigo capabilities get <id>`) must resolve against the shipped catalog.
 *
 * Agent content is the CLI's contract with authoring agents. A skill that
 * teaches a verb the binary rejects — or a capability the catalog does not
 * ship — is worse than no skill: the agent retries, improvises, or reports a
 * framework bug. This gate imports the built CLI, walks every route map
 * (hidden entries, default commands, and aliases included), and reports
 * unknown verbs and ids with `file:line`.
 *
 * Scans `tools/agent-content/skills/**`, `instructions/*.md`, the shipped CLI
 * README, and `SECURITY.md`; `--docs` adds `docs/guides/*.md`. Run after
 * `pnpm build`, via `pnpm check:commands`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    buildCommandTree,
    collectCatalogReferences,
    collectCommandReferences,
    commandTokens,
    parseCommandSegments,
    resolveCommand,
} from '../tools/agent-content/_commands.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_ENTRY = join(ROOT, 'packages/ndigo-cli/lib/index.js');
const CAPABILITIES_DIR = join(ROOT, 'packages', 'ndigo-cli', 'assets', 'capabilities');

/** Every maintained source directory whose commands agents read. */
const SOURCES = [
    { directory: join(ROOT, 'tools/agent-content/skills'), accept: (name) => name === 'SKILL.md' },
    { directory: join(ROOT, 'tools/agent-content/instructions'), accept: (name) => name.endsWith('.md') },
    ...(process.argv.includes('--docs')
        ? [{ directory: join(ROOT, 'docs/guides'), accept: (name) => name.endsWith('.md') }]
        : []),
];

/** Shipped prose that agents read outside the agent-content tree. */
const FILES = [join(ROOT, 'packages/ndigo-cli/README.md'), join(ROOT, 'SECURITY.md')].filter((file) =>
    existsSync(file)
);

if (!existsSync(CLI_ENTRY)) {
    console.error(`agent command contract: ${relative(ROOT, CLI_ENTRY)} is missing — run \`pnpm build\` first`);
    process.exit(1);
}

const { buildCliApp } = await import(pathToFileURL(CLI_ENTRY).href);
const tree = buildCommandTree(buildCliApp().root);

/** The shipped catalog ids: `ndigo add` and `ndigo verify` take capabilities. */
const capabilityIds = new Set(
    readdirSync(CAPABILITIES_DIR).filter((entry) => existsSync(join(CAPABILITIES_DIR, entry, 'capability.json')))
);
/** `ndigo capabilities get` resolves capabilities and UI items alike. */
const itemIds = new Set(
    JSON.parse(readFileSync(join(CAPABILITIES_DIR, 'items.json'), 'utf8')).items.map((item) => item.id)
);

const files = [...SOURCES.flatMap(({ directory, accept }) => collectFiles(directory, accept)), ...FILES];
const failures = [];
let referenceCount = 0;
let commandCount = 0;
let catalogCount = 0;

for (const file of files) {
    const markdown = readFileSync(file, 'utf8');
    for (const reference of collectCommandReferences(markdown)) {
        for (const segment of parseCommandSegments(reference.text)) {
            referenceCount++;
            const result = resolveCommand(tree, commandTokens(segment));
            if (result.ok) {
                commandCount++;
                for (const catalog of collectCatalogReferences(segment)) {
                    catalogCount++;
                    const known =
                        catalog.kind === 'capability' ? capabilityIds : new Set([...capabilityIds, ...itemIds]);
                    if (known.has(catalog.id)) continue;
                    const noun = catalog.kind === 'capability' ? 'capability' : 'capability or item';
                    failures.push(
                        `${relative(ROOT, file)}:${reference.line} -> \`${segment}\`: ` +
                            `'${catalog.id}' is not a shipped ${noun} (list them with \`ndigo capabilities --json\`)`
                    );
                }
                continue;
            }
            const prefix = result.path.length === 0 ? 'ndigo' : `ndigo ${result.path.join(' ')}`;
            failures.push(
                `${relative(ROOT, file)}:${reference.line} -> \`${segment}\`: ` +
                    `'${result.token}' is not a command under \`${prefix}\``
            );
        }
    }
}

if (failures.length > 0) {
    console.error(`Unknown command or catalog references (${failures.length}):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    console.error('Use a verb from `ndigo commands --json` and an id from `ndigo capabilities --json`.');
    process.exit(1);
}

console.log(
    `agent command contract: ${files.length} files, ${referenceCount} \`ndigo\` references ` +
        `(${commandCount} resolved, ${catalogCount} catalog ids checked) — OK`
);

/**
 * Walks a directory and returns accepted files, sorted for stable output.
 *
 * @param {string} directory - Directory to walk.
 * @param {(name: string) => boolean} accept - File-name predicate.
 * @returns {string[]} Absolute file paths.
 */
function collectFiles(directory, accept) {
    const found = [];
    for (const entry of readdirSync(directory)) {
        const full = join(directory, entry);
        if (statSync(full).isDirectory()) found.push(...collectFiles(full, accept));
        else if (accept(entry)) found.push(full);
    }
    return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
