/**
 * Package-manager detection and dependency installation for app-local
 * writes (`ndigo ui add`, `ndigo add`). Kept out of either installer so both
 * drive the application's own manager the same way.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';

/**
 * Package managers the CLI can drive.
 *
 * @example
 * ```ts
 * type _Alias = PackageManager;
 * ```
 */
export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

/**
 * Detects the package manager from the application lockfile.
 *
 * @example
 * ```ts
 * detectPackageManager('/app'); // 'pnpm' when pnpm-lock.yaml exists
 * ```
 *
 * @param dir - Application directory.
 * @returns The package manager (defaults to npm).
 */
export function detectPackageManager(dir: string): PackageManager {
    if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (existsSync(join(dir, 'yarn.lock'))) return 'yarn';
    if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return 'bun';
    if (existsSync(join(dir, 'package-lock.json'))) return 'npm';
    return 'npm';
}

/**
 * Splits a specifier into its package name and optional range
 * (`@scope/name@1.2.3` becomes `{ name: '@scope/name', range: '1.2.3' }`).
 *
 * @param specifier - A package name with or without a range.
 * @returns The bare package name and the requested range, when present.
 */
function parseSpecifier(specifier: string): { name: string; range: string | undefined } {
    // A scoped name starts with `@`; its range separator is the next `@` after the slash.
    const slash = specifier.startsWith('@') ? specifier.indexOf('/') : -1;
    const at = specifier.startsWith('@')
        ? slash === -1
            ? -1
            : specifier.indexOf('@', slash + 1)
        : specifier.indexOf('@');
    if (at <= 0) return { name: specifier, range: undefined };
    return { name: specifier.slice(0, at), range: specifier.slice(at + 1) };
}

/** Manifest fields that declare a dependency. */
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/**
 * Collects the ranges an app manifest declares per package.
 *
 * @param dir - Application directory.
 * @returns Declared ranges keyed by package name (empty when there is no readable manifest).
 */
function declaredPackages(dir: string): Map<string, string[]> {
    const declared = new Map<string, string[]>();
    const manifestPath = join(dir, 'package.json');
    if (!existsSync(manifestPath)) return declared;
    let manifest: Record<string, unknown>;
    try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
    } catch {
        return declared;
    }
    for (const field of DEPENDENCY_FIELDS) {
        const section = manifest[field];
        if (section === null || typeof section !== 'object' || Array.isArray(section)) continue;
        for (const [name, value] of Object.entries(section)) {
            if (typeof value !== 'string') continue;
            const ranges = declared.get(name);
            if (ranges === undefined) declared.set(name, [value]);
            else ranges.push(value);
        }
    }
    return declared;
}

/**
 * Checks whether a declared manifest range satisfies a requested range.
 *
 * A bare requested name carries no version requirement, so any declaration
 * counts. Otherwise the declared range must be a semver subset of the
 * requested range — a differing declared range (e.g. `~0.15.0` vs `~0.17.0`)
 * is not satisfied and must be updated through the package manager.
 *
 * @param ranges - The declared ranges for the package.
 * @param required - The requested range, or undefined for a bare name.
 * @returns True when the declaration satisfies the request.
 */
function declarationSatisfies(ranges: readonly string[], required: string | undefined): boolean {
    if (required === undefined) return true;
    const requiredRange = semver.validRange(required);
    if (requiredRange === null) return false;
    return ranges.some((range) => {
        const declaredRange = semver.validRange(range);
        return declaredRange !== null && semver.subset(declaredRange, requiredRange);
    });
}

/**
 * Adds packages with the application's package manager.
 *
 * Packages the app already declares are skipped only when the declared range
 * satisfies the requested one: in a consumer app that installs `@ndigo/*`
 * from a mirror, `pnpm add <name>` resolves the name against the public
 * registry and 404s even though the declaration (plus the mirror override) is
 * already enough. A package that is undeclared or whose declared range does
 * not satisfy the request is passed to the manager so it is updated (or its
 * failure surfaces) rather than silently skipped.
 *
 * Rejects with the manager's failure; call sites decide the exit-code policy.
 * The install is deadline-bounded: a hung manager is SIGTERMed, then SIGKILLed
 * after a short grace, so a model-triggered `apply_capability` cannot wedge
 * the server on an install that never returns.
 *
 * @example
 * ```ts
 * await addPackages('/app', ['@ndigo/mcp']);
 * ```
 *
 * @param dir - Application directory.
 * @param packages - Package specifiers to add.
 * @param stdio - Where the manager's output goes. MCP servers must pass
 * `stderr` because stdout carries the protocol.
 * @param options - `timeoutMs` overrides the install deadline.
 * @returns When the manager exits zero, or when every package is already declared at a satisfying range.
 */
export async function addPackages(
    dir: string,
    packages: readonly string[],
    stdio: 'inherit' | 'stderr' = 'inherit',
    options: { timeoutMs?: number } = {}
): Promise<void> {
    const declared = declaredPackages(dir);
    const missing = packages.filter((specifier) => {
        const { name, range } = parseSpecifier(specifier);
        const ranges = declared.get(name);
        return ranges === undefined || !declarationSatisfies(ranges, range);
    });
    if (missing.length === 0) return;

    const manager = detectPackageManager(dir);
    const args = manager === 'npm' ? ['install', ...missing] : ['add', ...missing];
    // fd 2 is the parent's stderr: an MCP server's stdout is the protocol channel.
    const child =
        stdio === 'stderr'
            ? spawn(manager, args, { cwd: dir, stdio: ['ignore', 2, 2] })
            : spawn(manager, args, { cwd: dir, stdio: 'inherit' });
    const timeoutMs = options.timeoutMs ?? 10 * 60_000;
    let timedOut = false;
    const deadline = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
    }, timeoutMs);
    await new Promise<void>((resolvePromise, rejectPromise) => {
        child.once('error', (error) => {
            clearTimeout(deadline);
            rejectPromise(new Error(`cannot run ${manager}: ${error.message}`));
        });
        child.once('exit', (code, signal) => {
            clearTimeout(deadline);
            if (timedOut) {
                rejectPromise(new Error(`${manager} ${args[0]} timed out after ${timeoutMs} ms`));
                return;
            }
            if (signal !== null) {
                rejectPromise(new Error(`${manager} ${args[0]} was killed (${signal})`));
                return;
            }
            if (code === 0) resolvePromise();
            else rejectPromise(new Error(`${manager} ${args[0]} failed (exit ${String(code)})`));
        });
    });
}
