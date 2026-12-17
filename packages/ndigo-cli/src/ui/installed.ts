/**
 * Reads installed registry items and their README markup contracts from
 * `ui.lock.json`, without needing a registry source.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { usageError } from '../helpers/app-scripts.js';
import { UI_LOCK_FILE } from './config.js';

/**
 * One installed item reconstructed from `ui.lock.json`, including its README
 * markup contract when the install captured one.
 *
 * @example
 * ```ts
 * const value = {} as InstalledUIItem;
 * ```
 */
export interface InstalledUIItem {
    /** Registry item name. */
    readonly name: string;
    /** Recorded registry source. */
    readonly registry: string;
    /** Registry item type. */
    readonly type: string;
    /** Install/usage note, when recorded. */
    readonly docs?: string;
    /** Installed files and their content hashes. */
    readonly files: readonly { readonly target: string; readonly sha256: string }[];
    /** Installation timestamp (ISO 8601). */
    readonly installedAt: string;
    /** Application-relative README target, when recorded. */
    readonly readmeTarget?: string;
    /** Installed README body, when the file exists. */
    readonly readme?: string;
}

/**
 * Reads one installed item from the application's `ui.lock.json`.
 * @param dir - Application directory.
 * @param name - Registry item name.
 * @returns The installed item with its README when present, or `undefined` when not installed.
 *
 * @example
 * ```ts
 * readInstalledItem('/app', 'select');
 * ```
 */
export function readInstalledItem(dir: string, name: string): InstalledUIItem | undefined {
    const lockPath = join(dir, UI_LOCK_FILE);
    if (!existsSync(lockPath)) return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
    } catch {
        throw usageError(`invalid lockfile: ${lockPath}`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw usageError(`invalid lockfile: ${lockPath}`);
    }
    const items = (parsed as { items?: unknown }).items;
    if (typeof items !== 'object' || items === null || Array.isArray(items)) {
        throw usageError(`invalid lockfile: ${lockPath}`);
    }
    const raw = (items as Record<string, unknown>)[name];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw usageError(`invalid lockfile entry '${name}': ${lockPath}`);
    }
    const entry = raw as Record<string, unknown>;
    if (typeof entry.type !== 'string') throw usageError(`invalid lockfile entry '${name}': ${lockPath}`);
    const files = readFiles(entry.files);
    const readmeTarget = readReadmeTarget(entry.readme, files);
    const readme = readmeTarget === undefined ? undefined : readInstalledFile(dir, readmeTarget);
    return {
        name,
        registry: typeof entry.registry === 'string' ? entry.registry : '',
        type: entry.type,
        ...(typeof entry.docs === 'string' ? { docs: entry.docs } : {}),
        files,
        installedAt: typeof entry.installedAt === 'string' ? entry.installedAt : '',
        ...(readmeTarget === undefined ? {} : { readmeTarget }),
        ...(readme === undefined ? {} : { readme }),
    };
}

function readFiles(value: unknown): { target: string; sha256: string }[] {
    if (!Array.isArray(value)) return [];
    const files: { target: string; sha256: string }[] = [];
    for (const file of value) {
        if (typeof file !== 'object' || file === null) continue;
        const { target, sha256 } = file as Record<string, unknown>;
        if (typeof target === 'string' && typeof sha256 === 'string') files.push({ target, sha256 });
    }
    return files;
}

function readReadmeTarget(value: unknown, files: readonly { target: string }[]): string | undefined {
    if (typeof value === 'string' && value.length > 0) return value;
    const candidate = files.find((file) => basename(file.target) === 'README.md');
    return candidate?.target;
}

function readInstalledFile(dir: string, target: string): string | undefined {
    const root = resolve(dir);
    const absolute = resolve(root, target);
    const rel = relative(root, absolute);
    if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) return undefined;
    if (!existsSync(absolute)) return undefined;
    return readFileSync(absolute, 'utf8');
}
