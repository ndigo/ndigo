#!/usr/bin/env node
/**
 * Structural documentation index checker.
 *
 * Verifies the cheap, deterministic parts of the docs index contract:
 * - every decisions index row matches its record's `**Status:**` line and uses
 *   a status defined in the legend;
 * - every decision record (including `archive/`) is linked from the index;
 * - every migration guide is linked from the migrations index;
 * - every architecture document is linked from the architecture index;
 * - every relative link in those three index files resolves.
 *
 * History paths are intentionally excluded from stale-package checks; the
 * guides may legitimately mention external packages that live in sibling
 * projects.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const normalize = (value) => value.split('\\').join('/');

function relativeTo(root, path) {
    return normalize(relative(root, path));
}

function linksOf(text) {
    const withoutFences = text.replace(/```[\s\S]*?```/g, '');
    const withoutInline = withoutFences.replace(/`[^`]*`/g, '');
    return [...withoutInline.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1].trim());
}

function localTarget(link) {
    const target = link.replace(/\s+["'][^"']*["']\s*$/, '').split('#')[0];
    if (!target || /^(?:https?:|mailto:|data:)/i.test(target)) {
        return null;
    }
    try {
        return decodeURIComponent(target);
    } catch {
        return target;
    }
}

function resolveLink(baseDir, link) {
    const target = localTarget(link);
    if (target === null) {
        return null;
    }
    return resolve(baseDir, target);
}

function exists(path) {
    try {
        return statSync(path).isFile() || statSync(path).isDirectory();
    } catch {
        return false;
    }
}

function indexLinks(root, indexPath, errors) {
    const baseDir = dirname(indexPath);
    const files = new Set();
    for (const link of linksOf(readFileSync(indexPath, 'utf8'))) {
        const resolved = resolveLink(baseDir, link);
        if (resolved === null) {
            continue;
        }
        if (!exists(resolved)) {
            errors.push(`${relativeTo(root, indexPath)} -> ${link} (missing)`);
            continue;
        }
        files.add(resolved);
    }
    return files;
}

function collectMarkdown(dir, recursive = false) {
    const files = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) {
            if (recursive) {
                files.push(...collectMarkdown(full, true));
            }
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
            files.push(full);
        }
    }
    return files;
}

function indexCompleteness(root, dir, indexPath, label, { recursive = false } = {}) {
    const errors = [];
    if (!exists(indexPath)) {
        return [`${relativeTo(root, indexPath)} is missing`];
    }
    const linked = indexLinks(root, indexPath, errors);
    const files = collectMarkdown(dir, recursive).filter((file) => file !== indexPath);
    for (const file of files) {
        if (!linked.has(file)) {
            errors.push(`${label} index is missing ${relativeTo(root, file)}`);
        }
    }
    return { errors, count: files.length };
}

function legendStatuses(readme) {
    const start = readme.indexOf('**Status legend**');
    if (start === -1) {
        return new Set();
    }
    const rest = readme.slice(start);
    const end = rest.search(/\n\s*\n/u);
    const legend = end === -1 ? rest : rest.slice(0, end);
    const statuses = new Set();
    for (const match of legend.matchAll(/_([^_\n]+)_/g)) {
        for (const part of match[1].split('/')) {
            if (part.trim()) {
                statuses.add(part.trim());
            }
        }
    }
    return statuses;
}

function statusPrefix(text, statuses) {
    const sorted = [...statuses].sort((a, b) => b.length - a.length);
    for (const status of sorted) {
        if (text === status) {
            return status;
        }
        if (text.startsWith(status) && /^[\s—,.;:(-]/u.test(text.slice(status.length))) {
            return status;
        }
    }
    return null;
}

function decisionsIntegrity(root) {
    const dir = resolve(root, 'docs/decisions');
    const indexPath = resolve(dir, 'README.md');
    const errors = [];
    if (!exists(indexPath)) {
        return { errors: ['docs/decisions/README.md is missing'], count: 0 };
    }
    const readme = readFileSync(indexPath, 'utf8');
    const statuses = legendStatuses(readme);
    if (statuses.size === 0) {
        errors.push('docs/decisions/README.md has no status legend');
    }

    const completeness = indexCompleteness(root, dir, indexPath, 'decisions', { recursive: true });
    errors.push(...completeness.errors);

    const rows = [];
    for (const line of readme.split('\n')) {
        const match = line.match(/^\|\s*\*\*(AD-\d+)\*\*\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*(.*?)\s*\|$/u);
        if (!match) {
            continue;
        }
        rows.push({ ad: match[1], date: match[2].trim(), status: match[3].trim(), record: match[4] });
    }

    const seen = new Set();
    for (const row of rows) {
        if (seen.has(row.ad)) {
            errors.push(`decisions index lists ${row.ad} more than once`);
        }
        seen.add(row.ad);
        if (!statuses.has(row.status)) {
            errors.push(`undefined status "${row.status}" for ${row.ad} in docs/decisions/README.md`);
        }
        const link = row.record.match(/\[[^\]]*\]\(([^)]+)\)/u);
        if (!link) {
            errors.push(`docs/decisions/README.md ${row.ad} has no record link`);
            continue;
        }
        const recordPath = resolve(dir, localTarget(link[1]) ?? link[1]);
        if (!exists(recordPath)) {
            errors.push(`docs/decisions/README.md ${row.ad} link does not resolve: ${link[1]}`);
            continue;
        }
        const recordText = readFileSync(recordPath, 'utf8');
        const statusLine = recordText.match(/^\*\*Status:\*\*\s*(.*)$/mu);
        if (!statusLine) {
            errors.push(`${row.ad} record has no **Status:** line: ${relativeTo(root, recordPath)}`);
            continue;
        }
        const recordStatus = statusPrefix(statusLine[1].trim(), statuses);
        if (recordStatus === null) {
            errors.push(`${row.ad} record uses undefined status: ${statusLine[1].trim()}`);
        } else if (recordStatus !== row.status) {
            errors.push(
                `${row.ad} status mismatch: index "${row.status}" vs record "${recordStatus}" (${relativeTo(root, recordPath)})`
            );
        }
    }

    return { errors, count: completeness.count };
}

/**
 * Runs all structural documentation checks against `root`.
 *
 * @param root - Repository root to check.
 * @returns Errors found and the number of checked records per index.
 */
export function checkDocIntegrity(root = ROOT) {
    const decisions = decisionsIntegrity(root);
    const migrations = indexCompleteness(
        root,
        resolve(root, 'docs/migrations'),
        resolve(root, 'docs/migrations/README.md'),
        'migrations'
    );
    const architecture = indexCompleteness(
        root,
        resolve(root, 'docs/architecture'),
        resolve(root, 'docs/architecture/README.md'),
        'architecture'
    );
    return {
        errors: [...decisions.errors, ...migrations.errors, ...architecture.errors],
        counts: {
            decisions: decisions.count,
            migrations: migrations.count,
            architecture: architecture.count,
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { errors, counts } = checkDocIntegrity(ROOT);
    if (errors.length > 0) {
        console.error(`Documentation integrity errors (${errors.length}):`);
        for (const error of errors) {
            console.error(`  - ${error}`);
        }
        process.exit(1);
    }
    console.log(
        `doc integrity: ${counts.decisions} decisions, ${counts.migrations} migrations, ` +
            `${counts.architecture} architecture docs indexed — OK`
    );
}
