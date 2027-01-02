/**
 * Plans and applies registry installs: dependency-ordered items, target
 * mapping, conflict checks, `ui.lock.json`, and npm dependency installation.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { compareBy, stringComparator } from '@ndigo/core';
import { usageError } from '../helpers/app-scripts.js';
import { addPackages } from '../helpers/package-manager.js';
import { createFileTransaction } from '../helpers/transaction.js';
import { findInstalledUIRegistry } from './catalog.js';
import { UI_LOCK_FILE, resolveTargetPath } from './config.js';
import type { UIAliases } from './config.js';
import { isRemoteSource, readRegistryFile, readRegistryReadme, resolveItemClosure } from './registry.js';
import type { LoadedRegistry } from './registry-types.js';

/**
 * One item in an install plan.
 *
 * @example
 * ```ts
 * const value = {} as InstallPlanItem;
 * ```
 */
export interface InstallPlanItem {
    /** Item name. */
    readonly name: string;
    /** Registry item type. */
    readonly type: string;
    /** Install/usage note, when declared. */
    readonly docs?: string;
    /** Application-relative README target, when the item ships one. */
    readonly readme?: string;
}

/**
 * One file in an install plan.
 *
 * @example
 * ```ts
 * const value = {} as InstallPlanFile;
 * ```
 */
export interface InstallPlanFile {
    /** Item that declared the file. */
    readonly item: string;
    /** Application-relative target path. */
    readonly target: string;
    /** File body. */
    readonly content: string;
    /** SHA-256 of the body, recorded in the lockfile. */
    readonly sha256: string;
}

/**
 * A resolved install plan, before any filesystem changes.
 *
 * @example
 * ```ts
 * const value = {} as InstallPlan;
 * ```
 */
export interface InstallPlan {
    /** Root registry source. */
    readonly source: string;
    /** Items in dependency-first order. */
    readonly items: readonly InstallPlanItem[];
    /** Files to write, sorted by target. */
    readonly files: readonly InstallPlanFile[];
    /** npm dependencies required by the items. */
    readonly dependencies: readonly string[];
}

/**
 * Options for applying an install plan.
 *
 * @example
 * ```ts
 * const value = {} as InstallOptions;
 * ```
 */
export interface InstallOptions {
    /** Application directory. */
    readonly dir: string;
    /** Report actions without writing files, the lockfile, or dependencies. */
    readonly dryRun?: boolean;
    /** Replace files that differ from the registry content. */
    readonly overwrite?: boolean;
    /** Install npm dependencies (default true). */
    readonly install?: boolean;
    /**
     * Where the package manager's stdout/stderr go (default `inherit`).
     * MCP servers must use `stderr`: stdout carries the JSON-RPC protocol.
     */
    readonly dependencyStdio?: 'inherit' | 'stderr';
}

/**
 * Result of applying an install plan.
 *
 * @example
 * ```ts
 * const value = {} as InstallResult;
 * ```
 */
export interface InstallResult {
    /** Files written (or that would be written in a dry run). */
    readonly written: readonly string[];
    /** Files that already matched the registry content. */
    readonly unchanged: readonly string[];
    /** Npm dependencies required by the installed items. */
    readonly dependencies: readonly string[];
    /** The lockfile path. */
    readonly lockPath: string;
}

/**
 * Lockfile entry for one installed item.
 *
 * @example
 * ```ts
 * const value = {} as UILockEntry;
 * ```
 */
export interface UILockEntry {
    /** Root registry source. */
    readonly registry: string;
    /** Registry item type. */
    readonly type: string;
    /** Install/usage note, when declared. */
    readonly docs?: string;
    /** Application-relative README target, when the item ships one. */
    readonly readme?: string;
    /** Installed files and their content hashes. */
    readonly files: readonly { readonly target: string; readonly sha256: string }[];
    /** Installation timestamp (ISO 8601). */
    readonly installedAt: string;
}

/**
 * Contents of `ui.lock.json`.
 *
 * @example
 * ```ts
 * const value = {} as UILockFile;
 * ```
 */
export interface UILockFile {
    /** Lockfile format version. */
    readonly version: 1;
    /** Installed items keyed by name. */
    readonly items: Record<string, UILockEntry>;
}

/**
 * Resolves the requested items and their registry dependencies, reads every
 * file body, and maps targets to application paths.
 * @param registry - Loaded registry.
 * @param names - Requested item names.
 * @param aliases - Alias table.
 * @returns The install plan.
 *
 * @example
 * ```ts
 * planInstall();
 * ```
 */
export async function planInstall(
    registry: LoadedRegistry,
    names: readonly string[],
    aliases: UIAliases
): Promise<InstallPlan> {
    const closure = resolveItemClosure(registry, names);
    const files = new Map<string, InstallPlanFile>();
    const items: InstallPlanItem[] = [];
    const dependencies = new Set<string>();

    for (const item of closure) {
        for (const dependency of item.dependencies ?? []) dependencies.add(dependency);
        let firstTarget: string | undefined;
        for (const file of item.files ?? []) {
            if (file.target === undefined) {
                throw usageError(`item '${item.name}' file '${file.path}' has no target`);
            }
            const target = resolveTargetPath(file.target, aliases);
            const normalizedTarget = normalize(target);
            if (isAbsolute(normalizedTarget) || normalizedTarget.startsWith('..')) {
                throw usageError(`refusing target outside the application: ${target}`);
            }
            firstTarget ??= normalizedTarget;
            // oxlint-disable-next-line no-await-in-loop -- reads stay sequential to bound remote fetches and keep error order deterministic
            const content = await readRegistryFile(item, file);
            const sha256 = createHash('sha256').update(content).digest('hex');
            const existing = files.get(target);
            if (existing !== undefined && existing.content !== content) {
                throw usageError(`two registry files target '${target}' with different content`);
            }
            if (existing === undefined) files.set(target, { item: item.name, target, content, sha256 });
        }

        // oxlint-disable-next-line no-await-in-loop -- README reads follow the item's file reads deterministically
        const readme = await readRegistryReadme(item);
        let readmeTarget: string | undefined;
        if (readme !== undefined && firstTarget !== undefined) {
            readmeTarget = normalize(join(dirname(firstTarget), 'README.md'));
            const sha256 = createHash('sha256').update(readme).digest('hex');
            const existing = files.get(readmeTarget);
            if (existing !== undefined && existing.content !== readme) {
                throw usageError(`two registry files target '${readmeTarget}' with different content`);
            }
            if (existing === undefined) {
                files.set(readmeTarget, { item: item.name, target: readmeTarget, content: readme, sha256 });
            }
        }
        items.push({
            name: item.name,
            type: item.type,
            ...(item.docs === undefined ? {} : { docs: item.docs }),
            ...(readmeTarget === undefined ? {} : { readme: readmeTarget }),
        });
    }

    return {
        source: registry.source,
        items,
        files: [...files.values()].sort(compareBy((file) => file.target, stringComparator.compare)),
        dependencies: [...dependencies].sort(stringComparator.compare),
    };
}

/**
 * Applies an install plan: writes files (refusing silent overwrites), updates
 * the lockfile, and installs dependencies unless disabled or dry-run.
 *
 * The apply is one transaction: staged writes commit before the package
 * manager runs, and a failure rolls every written file, the lockfile, and the
 * package manifest back — a failed install leaves the application unchanged
 * (apart from `node_modules`, which is inert).
 * @param plan - Resolved install plan.
 * @param options - Application directory and behavior flags.
 * @returns The written/unchanged files and dependencies.
 * @throws When a file conflicts (`usageError`, nothing written), a write
 * fails, or the package manager fails — every failure path rolls back.
 *
 * @example
 * ```ts
 * applyInstall();
 * ```
 */
export async function applyInstall(plan: InstallPlan, options: InstallOptions): Promise<InstallResult> {
    const { dir, dryRun = false, overwrite = false, install = true, dependencyStdio = 'inherit' } = options;
    const written: string[] = [];
    const unchanged: string[] = [];

    // Classify first: an overwrite conflict throws before anything is staged.
    for (const file of plan.files) {
        const absolute = join(dir, file.target);
        const existing = existsSync(absolute) ? readFileSync(absolute, 'utf8') : null;
        if (existing === file.content) {
            unchanged.push(file.target);
            continue;
        }
        if (existing !== null && !overwrite) {
            throw usageError(`refusing to overwrite ${file.target} (use --overwrite)`);
        }
        written.push(file.target);
    }
    if (dryRun) return { written, unchanged, dependencies: plan.dependencies, lockPath: join(dir, UI_LOCK_FILE) };

    const transaction = createFileTransaction(dir);
    try {
        const toWrite = new Set(written);
        for (const file of plan.files) {
            if (toWrite.has(file.target)) transaction.stage(file.target, file.content);
        }
        const lock = lockDocument(dir, plan, new Set(written));
        transaction.stageJson(UI_LOCK_FILE, lock.document, lock.baseSha256);
        transaction.commit();
        if (install && plan.dependencies.length > 0) {
            transaction.snapshotPackageManagerFiles();
            await installDependencies(dir, plan.dependencies, dependencyStdio);
        }
    } catch (error) {
        transaction.rollback();
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${message} (rolled back — the application is unchanged)`, { cause: error });
    }

    return { written, unchanged, dependencies: plan.dependencies, lockPath: join(dir, UI_LOCK_FILE) };
}

/**
 * The merged lock document the install would write, plus the hash of the
 * lockfile it was derived from (absent on first install).
 *
 * An item whose recorded entry already matches the plan is left untouched:
 * re-installing a dependency whose files are all present and unchanged must
 * not refresh its `installedAt` or add files the earlier install did not
 * record (a dependency README, for example).
 */
function lockDocument(
    dir: string,
    plan: InstallPlan,
    written: ReadonlySet<string>
): { document: UILockFile; baseSha256: string | undefined } {
    const path = join(dir, UI_LOCK_FILE);
    const lock = readLockFile(path);
    const installedAt = new Date().toISOString();
    const registry = portableSource(plan.source, dir);
    for (const item of plan.items) {
        const itemFiles = plan.files
            .filter((file) => file.item === item.name)
            .map((file) => ({ target: file.target, sha256: file.sha256 }));
        const existing = lock.items[item.name];
        if (existing !== undefined) {
            const recorded = new Map(existing.files.map((file) => [file.target, file.sha256]));
            const removed = existing.files.some((file) => !itemFiles.some((entry) => entry.target === file.target));
            const changed = itemFiles.some(
                (file) =>
                    written.has(file.target) || (recorded.has(file.target) && recorded.get(file.target) !== file.sha256)
            );
            const metadataChanged =
                existing.registry !== registry ||
                existing.type !== item.type ||
                existing.docs !== item.docs ||
                existing.readme !== item.readme;
            if (!removed && !changed && !metadataChanged) continue;
        }
        lock.items[item.name] = {
            registry,
            type: item.type,
            ...(item.docs === undefined ? {} : { docs: item.docs }),
            ...(item.readme === undefined ? {} : { readme: item.readme }),
            files: itemFiles,
            installedAt,
        };
    }
    return { document: lock, baseSha256: existsSync(path) ? sha256Of(readFileSync(path)) : undefined };
}

function sha256Of(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Local sources are stored relative to the app so the lockfile is portable.
 * A source outside the app is replaced by the installed `@ndigo/ui` package's
 * registry when present, so the lock never pins a sibling-checkout path.
 */
function portableSource(source: string, dir: string): string {
    if (isRemoteSource(source)) return source;
    const relativeSource = relative(dir, source);
    const escapesDirectory =
        relativeSource === '..' || relativeSource.startsWith(`..${sep}`) || isAbsolute(relativeSource);
    if (escapesDirectory) {
        const installed = findInstalledUIRegistry(dir);
        if (installed !== undefined) return relative(dir, installed);
    }
    return relativeSource;
}

function readLockFile(path: string): UILockFile {
    if (!existsSync(path)) return { version: 1, items: {} };
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<UILockFile>;
        if (parsed.version !== 1 || parsed.items === undefined || parsed.items === null) {
            throw new Error('unsupported lockfile');
        }
        return { version: 1, items: parsed.items };
    } catch {
        throw usageError(`invalid lockfile: ${path}`);
    }
}

/**
 * Adds the plan's dependencies with the application's package manager. The
 * manager's failure propagates as-is: it is a runtime failure (exit `1`), not
 * a usage error, and the caller's rollback wraps it with the rollback notice.
 */
async function installDependencies(
    dir: string,
    dependencies: readonly string[],
    dependencyStdio: 'inherit' | 'stderr'
): Promise<void> {
    await addPackages(dir, dependencies, dependencyStdio);
}
