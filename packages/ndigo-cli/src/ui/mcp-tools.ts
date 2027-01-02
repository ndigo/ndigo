/**
 * Registry operations behind the `ndigo ui mcp` tools: discovery, inspection,
 * install planning, and validation.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chainComparisons, compareBy, stringComparator } from '@ndigo/core';
import { getErrorMessage } from '@ndigo/util';
import { resolveAppDir, usageError } from '../helpers/app-scripts.js';
import { resolveAliases, resolveRegistrySource } from './config.js';
import { readInstalledItem } from './installed.js';
import type { InstalledUIItem } from './installed.js';
import { applyInstall, planInstall } from './install.js';
import {
    INSTALLED_UI_REGISTRY,
    buildCatalog,
    findInstalledUIRegistry,
    readInstalledItems,
    readInstalledRegistries,
} from './catalog.js';
import {
    isRemoteSource,
    loadRegistry,
    normalizeRegistrySource,
    readRegistryReadme,
    validateRegistry,
} from './registry.js';
import type { LoadedRegistry, LocatedRegistryItem } from './registry-types.js';

/** Server-wide registry context. */
export interface RegistryToolContext {
    /** Application directory used for relative registry paths. */
    readonly dir: string;
    /** Default registry source (file, directory, or URL). */
    readonly registry?: string;
}

/** Optional filters for {@link listItems}. */
export interface ItemFilters {
    /** Exact registry type, e.g. `registry:ui`. */
    readonly type?: string;
    /** Category membership, e.g. `form`. */
    readonly category?: string;
    /** Case-insensitive text filter. */
    readonly query?: string;
}

interface Loaded {
    readonly registry: LoadedRegistry;
    readonly source: string;
}

/** Request for {@link installItems}. */
export interface InstallRequest {
    /** Registry item names to install. */
    readonly items: readonly string[];
    /** Application directory (defaults to the context directory). */
    readonly dir?: string;
    /** Registry source override. */
    readonly registry?: string;
    /** Plan only (default true). */
    readonly dryRun?: boolean;
    /** Replace files that differ from the registry content. */
    readonly overwrite?: boolean;
    /** Write files without installing npm dependencies. */
    readonly skipInstall?: boolean;
}

/**
 * Lists registry items, optionally filtered by type, category, or text.
 * @param context - Registry context.
 * @param filters - Optional filters.
 * @returns The source and compact item records.
 *
 * @example
 * ```ts
 * listItems();
 * ```
 */
export async function listItems(context: RegistryToolContext, filters: ItemFilters & { registry?: string }) {
    const { registry, source } = await loadFor(context, filters.registry);
    const items = filterItems(registry.items, filters).map(compactItem);
    return { source, count: items.length, items };
}

/**
 * Searches items by name, title, description, docs, or category.
 * @param context - Registry context.
 * @param query - Search text.
 * @param limit - Maximum results (default 10).
 * @param override - Optional registry source override.
 * @returns Ranked matches.
 *
 * @example
 * ```ts
 * searchItems();
 * ```
 */
export async function searchItems(context: RegistryToolContext, query: string, limit = 10, override?: string) {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) throw new Error('query must not be empty');
    const { registry, source } = await loadFor(context, override);
    const results = registry.items
        .map((item) => ({ item, score: scoreItem(item, needle) }))
        .filter(({ score }) => score > 0)
        .sort(
            chainComparisons(
                (left, right) => right.score - left.score,
                compareBy(({ item }) => item.name, stringComparator.compare)
            )
        )
        .slice(0, limit)
        .map(({ item, score }) => ({ ...compactItem(item), score }));
    return { source, query, count: results.length, results };
}

/**
 * Returns one item's metadata, targets, dependencies, docs, and README.
 * @param context - Registry context.
 * @param request - Item name, optional README switch, and registry override.
 * @returns The item record and README body when available.
 *
 * @example
 * ```ts
 * getItem();
 * ```
 */
export async function getItem(
    context: RegistryToolContext,
    request: { readonly name: string; readonly includeReadme?: boolean; readonly registry?: string }
) {
    const includeReadme = request.includeReadme !== false;
    let loaded: Loaded;
    try {
        loaded = await loadFor(context, request.registry);
    } catch (error) {
        if (request.registry !== undefined) throw error;
        const installed = readInstalledItem(context.dir, request.name);
        if (installed === undefined) throw error;
        return installedView(installed, includeReadme);
    }
    const { registry, source } = loaded;
    const item = registry.items.find((candidate) => candidate.name === request.name);
    if (item === undefined) {
        const installed = request.registry === undefined ? readInstalledItem(context.dir, request.name) : undefined;
        if (installed !== undefined) return installedView(installed, includeReadme);
        throw new Error(`unknown registry item '${request.name}'`);
    }
    let readme = includeReadme ? await readRegistryReadme(item) : undefined;
    if (includeReadme && readme === undefined && request.registry === undefined) {
        readme = readInstalledItem(context.dir, request.name)?.readme;
    }
    return {
        source,
        item: {
            ...compactItem(item),
            author: item.author,
            docs: item.docs,
            dependencies: item.dependencies,
            files: (item.files ?? []).map((file) => ({ path: file.path, type: file.type, target: file.target })),
        },
        readme,
    };
}

function installedView(installed: InstalledUIItem, includeReadme: boolean) {
    return {
        source: 'installed',
        item: {
            name: installed.name,
            type: installed.type,
            author: undefined,
            docs: installed.docs,
            dependencies: undefined,
            files: installed.files.map((file) => ({
                path: file.target,
                type: installed.type,
                target: file.target,
                sha256: file.sha256,
            })),
        },
        readme: includeReadme ? installed.readme : undefined,
    };
}

/**
 * Plans or applies a registry install into an application.
 * @param context - Registry context.
 * @param request - Items, target directory, and install flags.
 * @returns The plan and the installer result (a dry run by default).
 *
 * @example
 * ```ts
 * installItems();
 * ```
 */
export async function installItems(context: RegistryToolContext, request: InstallRequest) {
    const dir = resolveAppDir(request.dir ?? context.dir);
    const { registry, source } = await loadFor({ dir, registry: context.registry }, request.registry);
    const plan = await planInstall(registry, request.items, resolveAliases(dir));
    const dryRun = request.dryRun !== false;
    const result = await applyInstall(plan, {
        dir,
        dryRun,
        overwrite: request.overwrite === true,
        install: request.skipInstall !== true,
        dependencyStdio: 'stderr',
    });
    return {
        dryRun,
        source,
        dir,
        items: plan.items,
        files: plan.files.map((file) => ({ item: file.item, target: file.target, sha256: file.sha256 })),
        dependencies: plan.dependencies,
        written: result.written,
        unchanged: result.unchanged,
        lockPath: result.lockPath,
    };
}

/**
 * Validates a registry source without throwing on shape errors.
 * @param context - Registry context.
 * @param override - Optional registry source override.
 * @returns Validity, item count, and errors.
 *
 * @example
 * ```ts
 * validateRegistrySource();
 * ```
 */
export async function validateRegistrySource(context: RegistryToolContext, override?: string) {
    const source = registrySourceFor(context.dir, context.registry, override);
    const registry = await loadRegistry(source);
    const errors = validateRegistry(registry);
    return { source, valid: errors.length === 0, items: registry.items.length, errors };
}

/**
 * Returns the A2UI catalog of installed renderable registry items.
 *
 * @param context - Registry context.
 * @param override - Optional registry source override.
 * @returns The registry source, installed item names, and the catalog.
 *
 * @example
 * ```ts
 * getCatalog();
 * ```
 */
export async function getCatalog(context: RegistryToolContext, override?: string) {
    const installed = readInstalledItems(context.dir);
    if (override !== undefined || context.registry !== undefined) {
        return catalogFrom(context, installed, override);
    }
    try {
        const installedPackage = findInstalledUIRegistry(context.dir);
        if (installedPackage !== undefined) {
            return await catalogFrom(context, installed, installedPackage);
        }
        const recorded = readInstalledRegistries(context.dir).find((source) =>
            isRegistryCandidate(context.dir, source)
        );
        if (recorded !== undefined) {
            return await catalogFrom(context, installed, recorded);
        }
        return await catalogFrom(context, installed, undefined);
    } catch (error) {
        throw usageError(
            `${getErrorMessage(error)}\n` +
                `install @ndigo/ui or pass --registry <source> ` +
                `(for example --registry ${INSTALLED_UI_REGISTRY}) to use the offline registry`
        );
    }
}

async function catalogFrom(context: RegistryToolContext, installed: readonly string[], override: string | undefined) {
    const source = registrySourceFor(context.dir, context.registry, override);
    const registry = await loadRegistry(source);
    return { source, installed, catalog: buildCatalog(registry, installed) };
}

function isRegistryCandidate(dir: string, source: string): boolean {
    return isRemoteSource(source) || existsSync(resolve(dir, source));
}

async function loadFor(context: RegistryToolContext, override: string | undefined): Promise<Loaded> {
    const source = registrySourceFor(context.dir, context.registry, override);
    const registry = await loadRegistry(source);
    const errors = validateRegistry(registry);
    if (errors.length > 0) throw new Error(`registry validation failed:\n  ${errors.join('\n  ')}`);
    return { registry, source };
}

function registrySourceFor(dir: string, fallback: string | undefined, override: string | undefined): string {
    const candidate = override ?? fallback;
    if (candidate === undefined) return resolveRegistrySource(dir);
    if (isRemoteSource(candidate)) return candidate;
    return normalizeRegistrySource(resolve(dir, candidate));
}

function filterItems(items: readonly LocatedRegistryItem[], filters: ItemFilters): LocatedRegistryItem[] {
    const needle = filters.query?.trim().toLowerCase();
    return items
        .filter((item) => {
            if (filters.type !== undefined && item.type !== filters.type) return false;
            if (filters.category !== undefined && !(item.categories ?? []).includes(filters.category)) return false;
            if (needle === undefined || needle.length === 0) return true;
            return haystack(item).includes(needle);
        })
        .sort(compareBy((item) => item.name, stringComparator.compare));
}

function scoreItem(item: LocatedRegistryItem, needle: string): number {
    const name = item.name.toLowerCase();
    if (name === needle) return 100;
    if (name.startsWith(needle)) return 80;
    if (name.includes(needle)) return 60;
    return haystack(item).includes(needle) ? 20 : 0;
}

function haystack(item: LocatedRegistryItem): string {
    return [item.name, item.title, item.description, item.docs, ...(item.categories ?? [])]
        .filter((value): value is string => typeof value === 'string')
        .join(' ')
        .toLowerCase();
}

function compactItem(item: LocatedRegistryItem) {
    return {
        name: item.name,
        type: item.type,
        title: item.title,
        description: item.description,
        categories: item.categories,
        registryDependencies: item.registryDependencies,
    };
}
