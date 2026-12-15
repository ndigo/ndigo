#!/usr/bin/env node
/**
 * Regenerates the repetitive application indexes from `apps/manifest.json`, so
 * adding an app is one manifest edit plus one run instead of five hand-edits.
 *
 * Four blocks in `apps/README.md` (progression table, detail-section headers,
 * ports table, per-app README list) and two in the root `README.md` (app table
 * and the "All N apps" count) carry `apps-index` markers; everything between
 * them is rewritten from the manifest. Detail-section prose bodies are
 * preserved — only the headers are generated. A manifest edit that is not
 * followed by a regenerate fails `--check`, which CI runs.
 *
 * The checker also validates the manifest against reality: every `apps/NN-*`
 * directory must have an entry, ports must be unique, and each documented port
 * must appear in the app's own config sources, so the port registry cannot
 * drift from the code that binds it.
 *
 * Usage:
 *   node scripts/generate-app-index.mjs          # write
 *   node scripts/generate-app-index.mjs --check  # verify without writing
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appsDir = join(root, 'apps');
const manifestPath = join(appsDir, 'manifest.json');
const appReadmePath = join(appsDir, 'README.md');
const rootReadmePath = join(root, 'README.md');
const check = process.argv.includes('--check');

/** Files whose contents bind an app's primary dev port. */
const PORT_SOURCES = ['vite.config.ts', 'src/index.ts', 'package.json'];
/** Directories skipped when scanning an app for a secondary port literal. */
const SCAN_SKIPS = new Set(['node_modules', 'lib', 'dist', '.vite', 'coverage']);

const warnings = [];

const manifest = readManifest();
if (manifest.problems.length > 0) {
    for (const problem of manifest.problems) process.stderr.write(`✗ ${problem}\n`);
    process.exit(1);
}

const pkgNames = readPackageNames(manifest.apps);
if (pkgNames.problems.length > 0) {
    for (const problem of pkgNames.problems) process.stderr.write(`✗ ${problem}\n`);
    process.exit(1);
}

const portProblems = verifyPorts(manifest.apps);
if (portProblems.length > 0) {
    for (const problem of portProblems) process.stderr.write(`✗ ${problem}\n`);
    process.exit(1);
}

let stale = false;
stale =
    apply(appReadmePath, [
        ['progression', `\n\n${renderProgression(manifest.apps, pkgNames.names)}\n\n`],
        ['applications', `\n\n${renderApplications(appReadmePath, manifest.apps)}\n\n`],
        ['ports', `\n\n${renderPorts(manifest.apps)}\n\n`],
        ['readmes', `\n\n${renderReadmeList(manifest.apps)}\n\n`],
    ]) || stale;
stale =
    apply(rootReadmePath, [
        ['count', String(manifest.apps.length)],
        ['table', `\n\n${renderRootTable(manifest.apps)}\n\n`],
    ]) || stale;

for (const warning of warnings) process.stderr.write(`⚠ ${warning}\n`);

if (!stale) {
    process.stdout.write('apps indexes are current\n');
} else if (check) {
    process.stderr.write('✗ app indexes are stale\n');
    process.stderr.write('run `pnpm apps:index` and commit the regenerated READMEs\n');
    process.exit(1);
} else {
    process.stdout.write('regenerated the app indexes (apps/README.md, README.md)\n');
}

/**
 * Replaces each marked block in a file with freshly rendered content and
 * reports whether the file changed.
 *
 * @param {string} path - the file to update.
 * @param {Array<[string, string]>} blocks - marker names and their content.
 * @returns {boolean} true when the file content changed.
 */
function apply(path, blocks) {
    const current = readFileSync(path, 'utf8');
    let next = current;
    for (const [name, content] of blocks) next = splice(next, path, name, content);
    if (next === current) return false;
    if (!check) writeFileSync(path, next);
    return true;
}

/**
 * Replaces the text between a marker pair with new content, keeping the
 * markers and their surrounding blank lines intact.
 *
 * @param {string} text - the current file content.
 * @param {string} path - the file path, for error messages.
 * @param {string} name - the marker name (e.g. `progression`).
 * @param {string} content - the rendered block content.
 * @returns {string} the file content with the block replaced.
 */
function splice(text, path, name, content) {
    const start = `<!-- apps-index:${name}:start -->`;
    const end = `<!-- apps-index:${name}:end -->`;
    const at = text.indexOf(start);
    const to = text.indexOf(end);
    if (at === -1 || to === -1 || to < at) {
        throw new Error(`${path}: missing or reversed ${start} / ${end}`);
    }
    if (text.indexOf(start, at + start.length) !== -1 || text.indexOf(end, to + end.length) !== -1) {
        throw new Error(`${path}: duplicate apps-index:${name} markers`);
    }
    return `${text.slice(0, at + start.length)}${content}${text.slice(to)}`;
}

/**
 * Renders the progression table rows.
 *
 * @param {Array<object>} apps - the manifest entries in reading order.
 * @param {Map<string, string>} names - directory to package name.
 * @returns {string} the Markdown table.
 */
function renderProgression(apps, names) {
    const header = ['#', 'Directory', 'Package', 'Runtime', 'Dev port', 'Demonstrates'];
    const rows = apps.map((app, index) => [
        String(index + 1),
        `\`${app.dir}\``,
        `\`${names.get(app.dir)}\``,
        app.runtime,
        portLabel(app),
        app.demonstrates,
    ]);
    return renderTable(header, rows);
}

/**
 * Renders the detail-section headers, preserving the prose bodies already in
 * the file. A body is matched by its exact `### <dir>` header; a manifest
 * entry without a body renders as a bare header for the author to fill in.
 *
 * @param {string} path - the apps README path, for reading current bodies.
 * @param {Array<object>} apps - the manifest entries in reading order.
 * @returns {string} the section list.
 */
function renderApplications(path, apps) {
    const block = markedBlock(readFileSync(path, 'utf8'), path, 'applications');
    const bodies = new Map();
    const headers = [...block.matchAll(/^### (\S+)$/gm)];
    for (let index = 0; index < headers.length; index++) {
        const from = headers[index].index + headers[index][0].length;
        const to = index + 1 < headers.length ? headers[index + 1].index : block.length;
        bodies.set(headers[index][1], block.slice(from, to).trim());
    }
    return apps
        .map((app) => {
            const body = bodies.get(app.dir);
            if (!body) {
                warnings.push(`apps/README.md: no prose under ### ${app.dir} — add a paragraph`);
                return `### ${app.dir}`;
            }
            return `### ${app.dir}\n\n${body}`;
        })
        .join('\n\n');
}

/**
 * Renders the ports table, sorted by port, with the static smoke-probe range
 * as the closing row.
 *
 * @param {Array<object>} apps - the manifest entries.
 * @returns {string} the Markdown table.
 */
function renderPorts(apps) {
    const header = ['Port', 'App'];
    const rows = [...apps]
        .sort((a, b) => a.port - b.port)
        .map((app) => [portLabel(app), `\`${app.dir}\`` + (app.portNote ? ` (${app.portNote})` : '')]);
    // Covers every probe port registered in scripts/apps-smoke.mjs (highest
    // currently 4210); keep the two in sync when adding an app.
    rows.push(['4000–4220', 'dedicated `pnpm apps:smoke` probe ports (never reused as dev ports)']);
    return renderTable(header, rows);
}

/**
 * Renders the per-app README list.
 *
 * @param {Array<object>} apps - the manifest entries in reading order.
 * @returns {string} the Markdown list.
 */
function renderReadmeList(apps) {
    return apps.map((app) => `- [${app.dir}](${app.dir}/README.md)`).join('\n');
}

/**
 * Renders the root README app table.
 *
 * @param {Array<object>} apps - the manifest entries in reading order.
 * @returns {string} the Markdown table.
 */
function renderRootTable(apps) {
    const header = ['App', 'What it demonstrates'];
    const rows = apps.map((app) => [`[${slugOf(app.dir)}](apps/${app.dir}/README.md)`, app.blurb]);
    return renderTable(header, rows);
}

/**
 * Renders a Markdown table with cells padded to the column width, matching
 * `oxfmt`'s table formatting so a regenerated file is already format-clean.
 *
 * @param {string[]} header - the header cells.
 * @param {string[][]} rows - the body rows.
 * @returns {string} the Markdown table.
 */
function renderTable(header, rows) {
    const widths = header.map((cell, i) => Math.max(cell.length, ...rows.map((row) => row[i].length), 3));
    const line = (cells) => `| ${cells.map((cell, i) => cell.padEnd(widths[i])).join(' | ')} |`;
    const divider = `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`;
    return [line(header), divider, ...rows.map(line)].join('\n');
}

/** @returns {string} the primary and optional secondary port, e.g. `3160 / 3161`. */
function portLabel(app) {
    return String(app.port) + (app.extraPort !== undefined ? ` / ${app.extraPort}` : '');
}

/** @returns {string} the app slug: the directory without its reading-order number. */
function slugOf(dir) {
    return dir.replace(/^\d{2}-/, '');
}

/** @returns {string} the package slug: the directory without its number and `ndigo-` prefix. */
function pkgSlugOf(dir) {
    return dir.replace(/^\d{2}-ndigo-/, '');
}

/**
 * Reads the manifest and validates its shape and correspondence with the app
 * directories.
 *
 * @returns {{apps: Array<object>, problems: string[]}} the entries and any
 *   validation problems.
 */
function readManifest() {
    const problems = [];
    let parsed;
    try {
        parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
        return { apps: [], problems: [`apps/manifest.json: invalid JSON (${getErrorMessage(error)})`] };
    }
    const apps = Array.isArray(parsed?.apps) ? parsed.apps : [];
    if (apps.length === 0) problems.push('apps/manifest.json: no apps array');

    const seen = new Map();
    for (const app of apps) {
        if (typeof app.dir !== 'string' || !/^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(app.dir)) {
            problems.push(`apps/manifest.json: bad dir ${JSON.stringify(app.dir)} (expected NN-kebab-slug)`);
            continue;
        }
        if (seen.has(app.dir)) problems.push(`apps/manifest.json: duplicate entry for ${app.dir}`);
        seen.set(app.dir, app);
        for (const field of ['runtime', 'demonstrates', 'blurb']) {
            if (typeof app[field] !== 'string' || app[field].trim() === '') {
                problems.push(`apps/manifest.json: ${app.dir} needs a non-empty ${field}`);
            }
        }
        if (app.portNote !== undefined && (typeof app.portNote !== 'string' || app.portNote.trim() === '')) {
            problems.push(`apps/manifest.json: ${app.dir} has an empty portNote`);
        }
        for (const field of ['port', 'extraPort']) {
            if (app[field] === undefined) continue;
            if (!Number.isInteger(app[field]) || app[field] < 1024 || app[field] > 65535) {
                problems.push(`apps/manifest.json: ${app.dir} has an invalid ${field} (${app[field]})`);
            }
        }
        if (app.port === undefined) problems.push(`apps/manifest.json: ${app.dir} needs a port`);
    }

    const directories = readdirSync(appsDir).filter((name) => /^\d{2}-/.test(name) && isDirectory(join(appsDir, name)));
    for (const dir of directories) {
        if (!seen.has(dir)) problems.push(`apps/manifest.json: apps/${dir} has no manifest entry`);
    }
    for (const dir of seen.keys()) {
        if (!directories.includes(dir)) problems.push(`apps/manifest.json: ${dir} has no apps/ directory`);
    }

    for (let index = 0; index < apps.length; index++) {
        if (Number(apps[index].dir.slice(0, 2)) !== index + 1) {
            problems.push(
                `apps/manifest.json: ${apps[index].dir} is out of reading order (expected number ${index + 1})`
            );
        }
    }

    const owners = new Map();
    for (const app of apps) {
        for (const port of app.extraPort !== undefined ? [app.port, app.extraPort] : [app.port]) {
            if (owners.has(port))
                problems.push(`apps/manifest.json: port ${port} is claimed by both ${owners.get(port)} and ${app.dir}`);
            owners.set(port, app.dir);
        }
    }
    return { apps, problems };
}

/**
 * Reads each app's package name and verifies it follows the
 * `@ndigo/<slug>` convention.
 *
 * @param {Array<object>} apps - the manifest entries.
 * @returns {{names: Map<string, string>, problems: string[]}} the names and
 *   any convention problems.
 */
function readPackageNames(apps) {
    const names = new Map();
    const problems = [];
    for (const app of apps) {
        let name;
        try {
            name = JSON.parse(readFileSync(join(appsDir, app.dir, 'package.json'), 'utf8')).name;
        } catch {
            problems.push(`apps/${app.dir}: unreadable package.json`);
            continue;
        }
        const expected = `@ndigo/${pkgSlugOf(app.dir)}`;
        if (name !== expected) {
            problems.push(
                `apps/${app.dir}: package name ${JSON.stringify(name)} does not match the convention ${expected}`
            );
        }
        names.set(app.dir, name);
    }
    return { names, problems };
}

/**
 * Verifies each documented port is bound somewhere in the app: the primary
 * port must appear in a config source, a secondary port anywhere in the app
 * (e.g. an e2e config or the app README).
 *
 * @param {Array<object>} apps - the manifest entries.
 * @returns {string[]} any drift problems.
 */
function verifyPorts(apps) {
    const problems = [];
    for (const app of apps) {
        const sources = PORT_SOURCES.map((file) => join(appsDir, app.dir, file))
            .filter((file) => {
                try {
                    return statSync(file).isFile();
                } catch {
                    return false;
                }
            })
            .map((file) => readFileSync(file, 'utf8'));
        if (!sources.some((source) => source.includes(String(app.port)))) {
            problems.push(`apps/${app.dir}: documented dev port ${app.port} not found in ${PORT_SOURCES.join(' / ')}`);
        }
        if (app.extraPort !== undefined && !dirContains(join(appsDir, app.dir), String(app.extraPort))) {
            problems.push(
                `apps/${app.dir}: documented secondary port ${app.extraPort} not found anywhere under apps/${app.dir}/`
            );
        }
    }
    return problems;
}

/**
 * Scans an app directory for a literal, skipping build output.
 *
 * @param {string} dir - the app directory.
 * @param {string} literal - the port literal to find.
 * @returns {boolean} true when some file contains the literal.
 */
function dirContains(dir, literal) {
    for (const name of readdirSync(dir)) {
        if (SCAN_SKIPS.has(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            if (dirContains(path, literal)) return true;
            continue;
        }
        try {
            if (statSync(path).size < 1_000_000 && readFileSync(path, 'utf8').includes(literal)) return true;
        } catch {
            // Unreadable or binary file — not a port source.
        }
    }
    return false;
}

/**
 * Returns the content between a marker pair in a file.
 *
 * @param {string} text - the file content.
 * @param {string} path - the file path, for error messages.
 * @param {string} name - the marker name.
 * @returns {string} the block content between the markers.
 */
function markedBlock(text, path, name) {
    const start = `<!-- apps-index:${name}:start -->`;
    const end = `<!-- apps-index:${name}:end -->`;
    const at = text.indexOf(start);
    const to = text.indexOf(end);
    if (at === -1 || to === -1 || to < at) {
        throw new Error(`${path}: missing or reversed ${start} / ${end}`);
    }
    return text.slice(at + start.length, to);
}

/** @returns {boolean} true when the path is an existing directory. */
function isDirectory(path) {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

/** @returns {string} the message of an unknown error value. */
function getErrorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
