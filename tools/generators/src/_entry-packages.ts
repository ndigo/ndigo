/**
 * Canonical entry-package catalog reader for the app generator.
 *
 * `entry-packages.json` at the repository root is the single source of truth
 * for the packages a new application installs directly; the generator renders
 * manifest dependency blocks from it so the scaffold, the Package Map, and
 * onboarding guidance cannot drift.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CATALOG_PATH = join(__dirname, '../../../entry-packages.json');

/** The app kinds the catalog declares an install set for. */
export type EntryKind = 'browser' | 'node';

/**
 * Reads the catalog's install set for one app kind.
 *
 * @param kind - The app kind (`browser` or `node`).
 * @returns The package names in stable alphabetical order.
 */
export function getEntryPackages(kind: EntryKind): string[] {
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as Record<string, unknown>;
    const packages = catalog[kind];
    if (!Array.isArray(packages) || packages.some((name) => typeof name !== 'string')) {
        throw new Error(`entry-packages.json has no "${kind}" package list`);
    }
    return [...(packages as string[])].sort((left, right) => left.localeCompare(right));
}
