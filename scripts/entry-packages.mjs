/**
 * Entry-package catalog rule for `entry-packages.json`.
 *
 * An entry package is one a new application installs directly; every other
 * package arrives transitively or is added when its feature is used. The
 * catalog is the single source of truth: the app generator renders scaffold
 * manifests from it, the Package Map marks the same set, and
 * `scripts/check-manifests.mjs` fails when the three drift apart.
 */

export const ENTRY_KINDS = ['browser', 'node'];
export const ENTRY_MARKER = '—';

const packageNameRe = /^@ndigo\/[a-z][a-z0-9-]*$/;

/**
 * Parses the catalog and returns one entry per package with the kinds that
 * install it. Overlap is expected (`@ndigo/context` is in both kinds), so the
 * result is keyed by package name rather than flattened per kind.
 *
 * @param {unknown} raw - parsed `entry-packages.json` contents.
 * @returns {{ entries: { name: string, kinds: string[] }[], problems: string[] }}
 *   packages in name order, plus every catalog-shape violation.
 */
export function parseEntryCatalog(raw) {
    const problems = [];
    const byName = new Map();
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return { entries: [], problems: ['entry-packages.json must be a JSON object'] };
    }
    for (const key of Object.keys(raw)) {
        if (key !== '$comment' && !ENTRY_KINDS.includes(key)) {
            problems.push(`entry-packages.json has unknown key "${key}" (expected "node", "browser", or "$comment")`);
        }
    }
    for (const kind of ENTRY_KINDS) {
        const list = raw[kind];
        if (!Array.isArray(list) || list.length === 0) {
            problems.push(`entry-packages.json "${kind}" must be a non-empty array of package names`);
            continue;
        }
        for (const name of list) {
            if (typeof name !== 'string' || !packageNameRe.test(name)) {
                problems.push(
                    `entry-packages.json "${kind}" contains an invalid package name: ${JSON.stringify(name)}`
                );
                continue;
            }
            const kinds = byName.get(name) ?? [];
            if (kinds.includes(kind)) {
                problems.push(`entry-packages.json lists ${name} twice under "${kind}"`);
                continue;
            }
            byName.set(name, [...kinds, kind]);
        }
    }
    const entries = [...byName.entries()]
        .map(([name, kinds]) => ({ name, kinds }))
        .sort((left, right) => left.name.localeCompare(right.name));
    return { entries, problems };
}

/**
 * Reads the Package Map's `Entry` column.
 *
 * @param {string} markdown - `docs/architecture/package-map.md` contents.
 * @returns {{ rows: Map<string, string>, problems: string[] }} each package's
 *   raw Entry cell, plus table-shape violations.
 */
export function parsePackageMap(markdown) {
    const rows = new Map();
    const problems = [];
    let header = null;
    for (const line of markdown.split('\n')) {
        if (!line.trim().startsWith('|')) continue;
        const cells = line
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => cell.trim());
        if (header === null) {
            if (cells[0] === 'Package' && cells.includes('Entry')) header = cells;
            continue;
        }
        if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
        if (cells.length !== header.length) {
            problems.push(`Package Map row "${cells[0]}" has ${cells.length} cells; the table has ${header.length}`);
            continue;
        }
        rows.set(cells[0].replace(/`/g, ''), cells[header.indexOf('Entry')]);
    }
    if (header === null) problems.push('Package Map has no table with an "Entry" column');
    return { rows, problems };
}

/**
 * Splits an `Entry` cell into kind names. The marker cell means "not an entry".
 *
 * @param {string} cell - raw table cell, e.g. `node · browser`.
 * @returns {string[]} kind names in cell order.
 */
export function parseEntryCell(cell) {
    const value = cell.replace(/`/g, '').trim();
    if (value === '' || value === ENTRY_MARKER || value === '-') return [];
    return value
        .toLowerCase()
        .split(/[·,/]/)
        .map((kind) => kind.trim())
        .filter((kind) => kind.length > 0);
}

/**
 * Publishable-shape problems for one declared entry package. Consumer entry
 * packages must be installable from the registry: public, with a root export
 * and the compiled `lib/` plus generated `api/` artifacts.
 *
 * @param {object} manifest - the entry package's parsed `package.json`.
 * @returns {string[]} shape violations (empty when publishable-shaped).
 */
export function entryManifestProblems(manifest) {
    const problems = [];
    if (manifest.private === true) {
        problems.push('entry package must be publishable (remove "private": true)');
    }
    const rootExport = manifest.exports?.['.'];
    if (!rootExport?.types || !(rootExport.default || rootExport.import)) {
        problems.push('entry package must export "." with "types" plus a "default" or "import" entry');
    }
    if (!Array.isArray(manifest.files) || !manifest.files.includes('api') || !manifest.files.includes('lib')) {
        problems.push('entry package must ship "api" and "lib" in files');
    }
    return problems;
}

/**
 * Compares the catalog with the Package Map in both directions.
 *
 * @param {{ name: string, kinds: string[] }[]} entries - parsed catalog.
 * @param {Map<string, string>} mapRows - Package Map Entry cells by package.
 * @returns {string[]} drift violations (empty when the two agree).
 */
export function crossCheckEntryPackages(entries, mapRows) {
    const problems = [];
    const expected = new Map(entries.map((entry) => [entry.name, new Set(entry.kinds)]));

    for (const [name, cell] of mapRows) {
        const kinds = parseEntryCell(cell);
        const unknown = kinds.filter((kind) => !ENTRY_KINDS.includes(kind));
        if (unknown.length > 0) {
            problems.push(`Package Map row ${name} has unknown Entry value(s) ${unknown.join(', ')}`);
            continue;
        }
        if (kinds.length === 0) {
            if (expected.has(name)) {
                problems.push(`${name} is listed in entry-packages.json but is not marked in the Package Map`);
            }
            continue;
        }
        const wanted = expected.get(name);
        if (wanted === undefined) {
            problems.push(
                `Package Map marks ${name} as an entry (${kinds.join(', ')}) but entry-packages.json does not list it`
            );
            continue;
        }
        const missing = [...wanted].filter((kind) => !kinds.includes(kind));
        const extra = kinds.filter((kind) => !wanted.has(kind));
        if (missing.length > 0) {
            problems.push(
                `${name} is an entry for ${missing.join(', ')} in entry-packages.json but the Package Map omits it`
            );
        }
        if (extra.length > 0) {
            problems.push(
                `Package Map marks ${name} as an entry for ${extra.join(', ')} but entry-packages.json does not`
            );
        }
    }

    for (const entry of entries) {
        if (!mapRows.has(entry.name)) {
            problems.push(`${entry.name} is listed in entry-packages.json but has no Package Map row`);
        }
    }
    return problems;
}
