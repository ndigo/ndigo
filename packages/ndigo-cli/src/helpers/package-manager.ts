/**
 * Package-manager detection and dependency installation for app-local
 * writes (`ndigo ui add`, `ndigo add`). Kept out of either installer so both
 * drive the application's own manager the same way.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
 * Returns the package name of a specifier (`@scope/name@1.2.3` becomes `@scope/name`).
 *
 * @param specifier - A package name with or without a version.
 * @returns The bare package name.
 */
function packageName(specifier: string): string {
    const at = specifier.lastIndexOf('@');
    return at > 0 ? specifier.slice(0, at) : specifier;
}

/** Manifest fields that declare a dependency. */
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/**
 * Collects the packages an app manifest already declares.
 *
 * @param dir - Application directory.
 * @returns Every declared package name (empty when there is no readable manifest).
 */
function declaredPackages(dir: string): Set<string> {
    const declared = new Set<string>();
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
        if (section === null || typeof section !== 'object') continue;
        for (const name of Object.keys(section)) declared.add(name);
    }
    return declared;
}

/**
 * Adds packages with the application's package manager.
 *
 * Packages the app already declares are skipped: in a consumer app that
 * installs `@ndigo/*` from a mirror, `pnpm add <name>` resolves the name
 * against the public registry and 404s even though the declaration (plus the
 * mirror override) is already enough. A package that is not declared yet is
 * still added normally.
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
 * @returns When the manager exits zero, or when every package is already declared.
 */
export async function addPackages(
    dir: string,
    packages: readonly string[],
    stdio: 'inherit' | 'stderr' = 'inherit',
    options: { timeoutMs?: number } = {}
): Promise<void> {
    const declared = declaredPackages(dir);
    const missing = packages.filter((specifier) => !declared.has(packageName(specifier)));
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
