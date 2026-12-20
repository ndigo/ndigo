/**
 * Loads and validates shadcn-compatible registry chunks from a local path or
 * an HTTP(S) URL. File bodies are read lazily so `list`/`view`/`validate` do
 * not fetch every payload.
 */
import { getErrorMessage } from '@ndigo/util';
import { existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { usageError } from '../helpers/app-scripts.js';
import type { LoadedRegistry, LocatedRegistryItem, RegistryChunk, RegistryFile } from './registry-types.js';

/**
 * Reports whether a registry source is an HTTP(S) URL.
 * @param source - Registry source.
 * @returns True for `http://` and `https://`.
 *
 * @example
 * ```ts
 * isRemoteSource();
 * ```
 */
export function isRemoteSource(source: string): boolean {
    return /^https?:\/\//u.test(source);
}

/**
 * Upper bound on the size of one fetched registry chunk, so a hostile or
 * misbehaving host cannot exhaust memory via a single response.
 */
const MAX_REGISTRY_BYTES = 10 * 1024 * 1024;

/**
 * Whether `target` is `root` or lies beneath it. Compares whole path
 * segments: a plain prefix test would accept `/root-evil` for `/root`.
 *
 * @param root - The containing directory (canonical).
 * @param target - The path to test.
 * @returns True when `target` cannot escape `root` via `..` or an absolute path.
 */
function isPathInside(root: string, target: string): boolean {
    const relativePath = relative(root, target);
    return (
        relativePath === '' ||
        (relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
    );
}

/**
 * Resolves a chunk-relative registry path and keeps it inside `rootSource`.
 * Absolute paths and symlink escapes are rejected, so a remote-provided
 * include or file path cannot read outside the selected registry.
 *
 * @param rootSource - Registry source file.
 * @param candidate - Registry path relative to the chunk or item's base.
 * @param readRoot - The registry source the file path was declared under.
 * @returns The canonical path, or the HTTP(S) URL when `candidate` is remote.
 */
function ensureRegistryPathInsideRoot(
    rootSource: string,
    base: string,
    candidate: string,
    scope: 'include' | 'item'
): string {
    if (isRemoteSource(candidate)) {
        const url = new URL(candidate);
        if (!/^https?:$/iu.test(url.protocol)) {
            throw usageError(`registry includes must use https or http: ${candidate}`);
        }
        return url.href;
    }
    if (isRemoteSource(base)) {
        return new URL(candidate, base).href;
    }
    const root = dirname(realpathSync(rootSource));
    const directory = scope === 'item' ? base : dirname(base);
    // Canonicalize the directory too: a pnpm-installed registry reaches the
    // store through a `node_modules/@ndigo/ui` symlink, so the root above is
    // canonical while the candidate's base would not be (#1109).
    const canonicalDirectory = existsSync(directory) ? realpathSync(directory) : directory;
    const absolute = resolve(isAbsolute(candidate) ? root : canonicalDirectory, candidate);
    if (!isPathInside(root, absolute)) {
        throw usageError(`registry includes must stay within the selected registry: ${candidate}`);
    }
    const real = existsSync(absolute) ? realpathSync(absolute) : absolute;
    if (!isPathInside(root, real)) {
        throw usageError(`registry includes must stay within the selected registry: ${candidate}`);
    }
    return real;
}

/**
 * Normalizes a registry source: relative paths become absolute, and a
 * directory resolves to its `registry.json`.
 * @param source - Registry file, directory, or URL.
 * @returns The normalized source.
 *
 * @example
 * ```ts
 * normalizeRegistrySource();
 * ```
 */
export function normalizeRegistrySource(source: string): string {
    if (isRemoteSource(source)) return source;
    const absolute = resolve(source);
    if (!existsSync(absolute)) throw usageError(`registry not found: ${absolute}`);
    return statSync(absolute).isDirectory() ? join(absolute, 'registry.json') : absolute;
}

/**
 * Loads a registry and every chunk it includes.
 * @param source - Registry file, directory, or URL.
 * @returns The merged registry.
 *
 * @example
 * ```ts
 * loadRegistry();
 * ```
 */
export async function loadRegistry(source: string): Promise<LoadedRegistry> {
    const normalized = normalizeRegistrySource(source);
    const items: LocatedRegistryItem[] = [];
    await loadChunk(normalized, normalized, new Set<string>(), items);
    return { source: normalized, items };
}

/**
 * Reads one item file, preferring inlined content over the path.
 * @param item - Item that declared the file.
 * @param file - File entry to read.
 * @returns The file body.
 *
 * @example
 * ```ts
 * readRegistryFile();
 * ```
 */
export async function readRegistryFile(item: LocatedRegistryItem, file: RegistryFile): Promise<string> {
    if (file.content !== undefined) return file.content;
    const location = ensureRegistryPathInsideRoot(item.source, item.base, file.path, 'item');
    if (isRemoteSource(location)) {
        const content = await fetchRegistryText(location, false);
        if (content === undefined) throw usageError(`registry file fetch failed: ${location}`);
        return content;
    }
    if (!existsSync(location)) throw usageError(`registry file not found: ${location}`);
    return readFileSync(location, 'utf8');
}

/**
 * Reads an item's README markup contract: inline `readme` when declared,
 * otherwise `README.md` beside the item's first file. A missing README is not
 * an error, and remote registries treat a `404` as absent.
 * @param item - Item whose README to read.
 * @returns The README body, or `undefined` when the item has none.
 *
 * @example
 * ```ts
 * await readRegistryReadme(item);
 * ```
 */
export async function readRegistryReadme(item: LocatedRegistryItem): Promise<string | undefined> {
    if (item.readme !== undefined) return item.readme;
    const first = item.files?.[0];
    if (first === undefined) return undefined;
    const candidate = isRemoteSource(first.path)
        ? new URL('README.md', first.path).href
        : join(dirname(first.path), 'README.md');
    const location = ensureRegistryPathInsideRoot(item.source, item.base, candidate, 'item');
    if (isRemoteSource(location)) return fetchRegistryText(location, true);
    if (!existsSync(location)) return undefined;
    if (statSync(location).size > MAX_REGISTRY_BYTES) {
        throw usageError(`registry file is larger than the ${MAX_REGISTRY_BYTES} byte cap: ${location}`);
    }
    return readFileSync(location, 'utf8');
}

async function fetchRegistryText(location: string, optional: boolean): Promise<string | undefined> {
    const response = await fetch(location, { signal: AbortSignal.timeout(10_000) });
    if (optional && response.status === 404) return undefined;
    if (!response.ok) throw usageError(`registry file fetch failed (${response.status}): ${location}`);
    const content = await response.text();
    if (Buffer.byteLength(content, 'utf8') > MAX_REGISTRY_BYTES) {
        throw usageError(`registry file is larger than the ${MAX_REGISTRY_BYTES} byte cap: ${location}`);
    }
    return content;
}

/**
 * Validates the merged registry shape and local file existence.
 * @param registry - Loaded registry.
 * @returns One message per problem; empty when valid.
 *
 * @example
 * ```ts
 * validateRegistry();
 * ```
 */
export function validateRegistry(registry: LoadedRegistry): string[] {
    const errors: string[] = [];
    const names = new Set<string>();
    for (const item of registry.items) {
        if (item.name.length === 0) {
            errors.push('item with an empty name');
            continue;
        }
        if (names.has(item.name)) errors.push(`duplicate item '${item.name}'`);
        names.add(item.name);
        if (item.type.length === 0) errors.push(`item '${item.name}' has no type`);
        for (const file of item.files ?? []) {
            errors.push(...validateFile(item, file));
        }
    }
    return errors;
}

/**
 * Resolves an item's registry dependencies in install order (dependencies
 * first), rejecting cycles and unknown names.
 * @param registry - Loaded registry.
 * @param names - Requested item names.
 * @returns Items in dependency-first order.
 *
 * @example
 * ```ts
 * resolveItemClosure();
 * ```
 */
export function resolveItemClosure(registry: LoadedRegistry, names: readonly string[]): LocatedRegistryItem[] {
    const byName = new Map(registry.items.map((item) => [item.name, item]));
    const resolved: LocatedRegistryItem[] = [];
    const done = new Set<string>();
    const visiting = new Set<string>();

    const visit = (name: string): void => {
        if (done.has(name)) return;
        if (visiting.has(name)) throw usageError(`registry dependency cycle at '${name}'`);
        const item = byName.get(name);
        if (!item) {
            throw usageError(`unknown registry item '${name}' (available: ${[...byName.keys()].sort().join(', ')})`);
        }
        visiting.add(name);
        for (const dependency of item.registryDependencies ?? []) {
            visit(normalizeDependencyName(dependency));
        }
        visiting.delete(name);
        done.add(name);
        resolved.push(item);
    };

    for (const name of names) visit(name);
    return resolved;
}

async function loadChunk(
    source: string,
    rootSource: string,
    seen: Set<string>,
    items: LocatedRegistryItem[]
): Promise<void> {
    if (seen.has(source)) return;
    seen.add(source);
    const chunk = isRemoteSource(source) ? await fetchChunk(source) : readChunk(source);
    const base = isRemoteSource(source) ? new URL('.', source).href : dirname(source);
    for (const item of chunk.items ?? []) {
        items.push({ ...item, base, source: rootSource });
    }
    for (const include of chunk.include ?? []) {
        const next = ensureRegistryPathInsideRoot(rootSource, source, include, 'include');
        // oxlint-disable-next-line no-await-in-loop -- includes must load in order so the shared cycle set sees each chunk
        await loadChunk(next, rootSource, seen, items);
    }
}

function readChunk(source: string): RegistryChunk {
    if (!existsSync(source)) throw usageError(`registry not found: ${source}`);
    try {
        return JSON.parse(readFileSync(source, 'utf8')) as RegistryChunk;
    } catch {
        throw usageError(`registry is not valid JSON: ${source}`);
    }
}

async function fetchChunk(source: string): Promise<RegistryChunk> {
    const response = await fetch(source, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw usageError(`registry fetch failed (${response.status}): ${source}`);
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_REGISTRY_BYTES) {
        throw usageError(`registry chunk is larger than the ${MAX_REGISTRY_BYTES} byte cap: ${source}`);
    }

    try {
        const content = await response.text();
        if (Buffer.byteLength(content, 'utf8') > MAX_REGISTRY_BYTES) {
            throw usageError(`registry chunk is larger than the ${MAX_REGISTRY_BYTES} byte cap: ${source}`);
        }
        return JSON.parse(content) as RegistryChunk;
    } catch {
        throw usageError(`registry is not valid JSON: ${source}`);
    }
}

function validateFile(item: LocatedRegistryItem, file: RegistryFile): string[] {
    const errors: string[] = [];
    const label = `${item.name} → ${file.path}`;
    if (file.path.length === 0) errors.push(`item '${item.name}' has a file with no path`);
    if (file.type.length === 0) errors.push(`item '${item.name}' file '${file.path}' has no type`);
    if ((file.type === 'registry:file' || file.type === 'registry:page') && file.target === undefined) {
        errors.push(`item '${item.name}' file '${file.path}' requires a target`);
    }
    if (file.content === undefined && !isRemoteSource(item.base)) {
        try {
            const location = ensureRegistryPathInsideRoot(item.source, item.base, file.path, 'item');
            if (!existsSync(location)) errors.push(`${label} does not exist`);
        } catch (error) {
            errors.push(`${label} ${getErrorMessage(error)}`);
        }
    }
    return errors;
}

function normalizeDependencyName(dependency: string): string {
    if (isRemoteSource(dependency)) {
        throw usageError(`external registry dependencies are not supported yet: ${dependency}`);
    }
    return dependency.startsWith('@ndigo/') ? dependency.slice('@ndigo/'.length) : dependency;
}
