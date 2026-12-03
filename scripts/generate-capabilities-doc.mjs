#!/usr/bin/env node
/**
 * Regenerates the capability table on the published capabilities page from the
 * authored manifests, so the site list cannot drift into a second inventory.
 *
 * The page keeps its prose by hand; only the block between the
 * `capability-table` markers is generated. A manifest edit that is not
 * followed by a regenerate fails `--check`, which the docs lane runs.
 *
 * Usage:
 *   node scripts/generate-capabilities-doc.mjs          # write
 *   node scripts/generate-capabilities-doc.mjs --check  # verify without writing
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readCapabilityCatalog, renderCapabilityTable } from '../tools/agent-content/_capabilities.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = join(root, 'docs', 'architecture', 'capabilities.md');
const catalogDir = join(root, 'packages', 'ndigo-cli', 'assets', 'capabilities');
const START = '<!-- capability-table:start -->';
const END = '<!-- capability-table:end -->';
const check = process.argv.includes('--check');

const catalog = readCapabilityCatalog(catalogDir);
if (catalog.errors.length > 0) {
    for (const problem of catalog.errors) process.stderr.write(`✗ ${problem}\n`);
    process.exit(1);
}

const current = readFileSync(page, 'utf8');
const next = renderPage(current, renderCapabilityTable(catalog.capabilities));

if (next === current) {
    process.stdout.write('docs:capabilities: page is current\n');
} else if (check) {
    process.stderr.write('✗ docs:capabilities: capability table is stale\n');
    process.stderr.write('run `pnpm docs:capabilities` and commit the page\n');
    process.exit(1);
} else {
    writeFileSync(page, next);
    process.stdout.write('wrote docs/architecture/capabilities.md\n');
}

/**
 * Replaces the marked block with a freshly rendered table.
 *
 * @param {string} text - the current page.
 * @param {string} table - the rendered Markdown table.
 * @returns {string} the page with the block replaced.
 */
function renderPage(text, table) {
    const start = text.indexOf(START);
    const end = text.indexOf(END);
    if (start === -1 || end === -1 || end < start) {
        throw new Error(`docs/architecture/capabilities.md: missing or reversed ${START} / ${END} markers`);
    }
    if (text.indexOf(START, start + START.length) !== -1 || text.indexOf(END, end + END.length) !== -1) {
        throw new Error('docs/architecture/capabilities.md: duplicate capability-table markers');
    }
    // The blank lines match `oxfmt`'s block spacing, so a generated page is already formatted.
    return `${text.slice(0, start + START.length)}\n\n${table}\n\n${text.slice(end)}`;
}
