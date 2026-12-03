/**
 * Tool implementations behind `ndigo mcp`: the application manifest,
 * diagnostics, logs, script targets, best-practice docs, recorded rules, and
 * the capability authoring loop (plan, apply, verify).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectDiagnostics } from '../commands/_diagnostics.js';
import {
    appNameOf,
    applyCapability,
    CapabilityApplyError,
    planCapability as planCapabilityExecution,
    resolveCapability,
    resolveCapabilityVariables,
} from '../capabilities/apply.js';
import { applyDocument, planDocument } from '../capabilities/document.js';
import { getCatalogEntry, listCatalog } from '../capabilities/catalog.js';
import { loadValidatedCapabilities } from '../capabilities/validate.js';
import { runVerification } from '../capabilities/verify.js';
import { captureAppOnce, readAppManifest, resolveAppDir, usageError } from '../helpers/app-scripts.js';
import { readLogTail, resolveContainedLogFile } from '../helpers/log-tail.js';

/** The `scripts.inspect` hint, identical to `ndigo inspect`. */
const INSPECT_HINT =
    'add an "inspect" script that builds and prints the manifest, e.g. "inspect": "tsx src/inspect.ts"';

/** A manifest route, projected from `@ndigo/inspect` v1. */
export interface AppRoute {
    /** The route's stable key. */
    readonly name: string;
    /** The route pattern (e.g. `/users/{id}`). */
    readonly path: string;
}

/** A manifest configuration key, projected from `@ndigo/inspect` v1. */
export interface AppConfigEntry {
    /** The full environment keypath (e.g. `server.port`). */
    readonly key: string;
    /** The declared conversion target, when known. */
    readonly type?: string;
    /** The winning property source name, when known. */
    readonly origin?: string;
    /** Whether the environment currently supplies a value. */
    readonly hasValue: boolean;
}

/** The parts of the `@ndigo/inspect` v1 manifest the CLI consumes. */
export interface AppManifest {
    /** The manifest schema version. */
    readonly version: number;
    /** The application identity block. */
    readonly app?: { readonly name?: string; readonly profiles?: readonly string[] };
    /** Declarative routes, sorted by name then path. */
    readonly routes: readonly AppRoute[];
    /** Declared configuration keys; values are never part of the manifest. */
    readonly config: readonly AppConfigEntry[];
}

/** Per-server application context; the manifest is built once and cached. */
export interface AppToolContext {
    /** The application directory (absolute). */
    readonly dir: string;
    /** The application manifest, built by `scripts.inspect`. */
    manifest(): Promise<AppManifest>;
}

/**
 * Creates the tool context for one server. A failed manifest build is not
 * cached, so a later call can succeed after the application is fixed.
 *
 * @param dir - The application directory (absolute).
 * @returns The context shared by every manifest-derived tool.
 *
 * @example
 * ```ts
 * createAppToolContext();
 * ```
 */
export function createAppToolContext(dir: string): AppToolContext {
    let pending: Promise<AppManifest> | undefined;
    return {
        dir,
        manifest() {
            pending ??= loadManifest(dir).catch((error: unknown) => {
                pending = undefined;
                throw error;
            });
            return pending;
        },
    };
}

async function loadManifest(dir: string): Promise<AppManifest> {
    const result = await captureAppOnce(dir, 'inspect', INSPECT_HINT);
    if (result.exitCode !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim();
        throw usageError(`"inspect" exited with code ${result.exitCode}${detail === '' ? '' : `: ${detail}`}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(result.stdout);
    } catch {
        const detail = result.stderr.trim();
        throw usageError(`"inspect" did not print a JSON manifest on stdout${detail === '' ? '' : `: ${detail}`}`);
    }
    if (!likeManifest(parsed)) {
        throw usageError('"inspect" printed JSON that is not an inspect manifest (version, routes, config)');
    }
    return parsed;
}

function likeManifest(value: unknown): value is AppManifest {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Record<string, unknown>;
    return (
        typeof candidate['version'] === 'number' &&
        Array.isArray(candidate['routes']) &&
        Array.isArray(candidate['config'])
    );
}

/**
 * Returns the application manifest exactly as `scripts.inspect` printed it.
 *
 * @param context - The application context.
 * @returns The manifest.
 *
 * @example
 * ```ts
 * getManifest();
 * ```
 */
export async function getManifest(context: AppToolContext): Promise<AppManifest> {
    return context.manifest();
}

/**
 * Returns the declarative routes from the manifest.
 *
 * @param context - The application context.
 * @returns The route list.
 *
 * @example
 * ```ts
 * getRoutes();
 * ```
 */
export async function getRoutes(context: AppToolContext): Promise<{ routes: readonly AppRoute[] }> {
    return { routes: (await context.manifest()).routes };
}

/**
 * Returns the declared configuration keys. Values are never part of the
 * manifest, so they cannot leak through this tool.
 *
 * @param context - The application context.
 * @returns The value-free configuration entries.
 *
 * @example
 * ```ts
 * getConfigKeys();
 * ```
 */
export async function getConfigKeys(context: AppToolContext): Promise<{ keys: readonly AppConfigEntry[] }> {
    return { keys: (await context.manifest()).config };
}

/** One section of a best-practice document. */
export interface PracticeSection {
    /** The `##` heading text. */
    readonly title: string;
    /** The section body; empty when the result is an index. */
    readonly content: string;
}

/** Request for {@link getBestPractices}. */
export interface PracticeRequest {
    /** Case-insensitive heading filter. Omit for the section index. */
    readonly topic?: string;
}

/**
 * Renders `STYLE_GUIDE.md` and `ARCHITECTURE.md` sections. Without a topic
 * this is an index (titles only); with one, the matching bodies are returned.
 *
 * @param context - The application context (document discovery starts here).
 * @param request - The optional topic filter.
 * @returns The source paths and selected sections.
 *
 * @example
 * ```ts
 * getBestPractices();
 * ```
 */
export async function getBestPractices(
    context: AppToolContext,
    request: PracticeRequest = {}
): Promise<{ sources: readonly string[]; sections: readonly PracticeSection[] }> {
    const docs = findDocs(context.dir);
    if (docs === undefined) {
        throw usageError(
            'Ndigo best-practice docs not found — run inside the Ndigo workspace, or set NDIGO_DOCS_DIR ' +
                'to the directory containing STYLE_GUIDE.md and ARCHITECTURE.md'
        );
    }
    const topic = request.topic?.toLowerCase();
    const sections = docs
        .flatMap((doc) => sectionsOf(doc.text))
        .filter((section) => topic === undefined || section.title.toLowerCase().includes(topic))
        .map((section) => ({ title: section.title, content: topic === undefined ? '' : section.content }));
    return { sources: docs.map((doc) => doc.path), sections };
}

interface DocSource {
    readonly path: string;
    readonly text: string;
}

function findDocs(start: string): DocSource[] | undefined {
    const candidates = [process.env['NDIGO_DOCS_DIR'], start, dirname(fileURLToPath(import.meta.url))];
    for (const candidate of candidates) {
        if (candidate === undefined) continue;
        let current = candidate;
        for (;;) {
            const style = join(current, 'STYLE_GUIDE.md');
            const architecture = join(current, 'ARCHITECTURE.md');
            if (existsSync(style) && existsSync(architecture)) {
                return [
                    { path: style, text: readFileSync(style, 'utf8') },
                    { path: architecture, text: readFileSync(architecture, 'utf8') },
                ];
            }
            const parent = dirname(current);
            if (parent === current) break;
            current = parent;
        }
    }
    return undefined;
}

function sectionsOf(text: string): PracticeSection[] {
    const sections: PracticeSection[] = [];
    let title = '';
    let body: string[] = [];
    const flush = (): void => {
        if (title !== '') sections.push({ title, content: body.join('\n').trim() });
    };
    for (const line of text.split('\n')) {
        if (line.startsWith('## ')) {
            flush();
            title = line.slice(3).trim();
            body = [];
        } else if (title !== '') {
            body.push(line);
        }
    }
    flush();
    return sections;
}

/**
 * Collects the environment and workspace diagnostics for the application.
 *
 * @param context - The application context.
 * @returns The printable rows, failures, and exit code.
 *
 * @example
 * ```ts
 * getDiagnostics();
 * ```
 */
export async function getDiagnostics(context: AppToolContext) {
    const report = await collectDiagnostics(context.dir);
    return {
        ok: report.failures.length === 0,
        exitCode: report.failures.length === 0 ? 0 : 1,
        rows: report.rows,
        failures: report.failures,
    };
}

/** Request for {@link getLogs}. */
export interface LogRequest {
    /** Log path override (defaults to `<dir>/logs/app.log`). */
    readonly file?: string;
    /** Number of tail lines (default 50). */
    readonly lines?: number;
}

/**
 * Returns the tail of the application log file.
 *
 * @param context - The application context.
 * @param request - The path override and line count.
 * @returns The resolved path and retained text.
 *
 * @example
 * ```ts
 * getLogs();
 * ```
 */
export async function getLogs(context: AppToolContext, request: LogRequest = {}) {
    // The path override is model-supplied: contain it inside the application
    // directory (realpath on both sides), unlike the operator-facing
    // `ndigo logs --file`.
    const file = resolveContainedLogFile(context.dir, request.file);
    if (!existsSync(file)) {
        throw usageError(`log file not found: ${file}`);
    }
    const lines = request.lines ?? 50;
    return { file, lines, content: readLogTail(file, lines) };
}

/** The app scripts `run_target` can front. */
export type AppTarget = 'build' | 'test' | 'lint';

const TARGET_HINTS: Record<AppTarget, string> = {
    build: 'add a "build" script to package.json',
    test: 'add a "test" script to package.json',
    lint: 'add a "lint" script to package.json',
};

/**
 * Runs one of the application's build, test, or lint scripts and captures
 * its output.
 *
 * @param context - The application context.
 * @param request - The target script to run.
 * @returns The target, its exit code, and captured output.
 *
 * @example
 * ```ts
 * runTarget();
 * ```
 */
export async function runTarget(context: AppToolContext, request: { readonly target: AppTarget }) {
    const result = await captureAppOnce(context.dir, request.target, TARGET_HINTS[request.target]);
    return { target: request.target, ...result };
}

/** Request for {@link recordRule}. */
export interface RuleRequest {
    /** Human-readable rule name; also the source of the file slug. */
    readonly name: string;
    /** The rule text. */
    readonly rule: string;
    /** Replace an existing rule file (default false). */
    readonly replace?: boolean;
}

/**
 * Writes one rule to `.ndigo/rules/<slug>.md` and regenerates the index.
 *
 * @param context - The application context.
 * @param request - The rule name, text, and overwrite choice.
 * @returns The written paths relative to the application directory.
 *
 * @example
 * ```ts
 * recordRule();
 * ```
 */
export async function recordRule(context: AppToolContext, request: RuleRequest) {
    const name = request.name.trim();
    const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '');
    if (slug === '') {
        throw usageError('rule name must contain at least one letter or digit');
    }
    const rulesDir = join(context.dir, '.ndigo', 'rules');
    const file = join(rulesDir, `${slug}.md`);
    if (existsSync(file) && request.replace !== true) {
        throw usageError(`refusing to overwrite ${relative(context.dir, file)} (pass replace:true)`);
    }
    mkdirSync(rulesDir, { recursive: true });
    writeFileSync(file, `# ${name}\n\n${request.rule.trim()}\n`);
    writeRuleIndex(rulesDir);
    return {
        path: relative(context.dir, file),
        index: relative(context.dir, join(rulesDir, 'INDEX.md')),
    };
}

function writeRuleIndex(rulesDir: string): void {
    const entries = readdirSync(rulesDir)
        .filter((entry) => entry.endsWith('.md') && entry !== 'INDEX.md')
        .sort()
        .map((entry) => `- [${ruleTitle(join(rulesDir, entry), entry)}](${entry})`);
    const body = entries.length === 0 ? '' : `${entries.join('\n')}\n`;
    writeFileSync(join(rulesDir, 'INDEX.md'), `# Application rules\n\n${body}`);
}

function ruleTitle(file: string, fallback: string): string {
    const firstLine = readFileSync(file, 'utf8').split('\n', 1)[0] ?? '';
    return firstLine.startsWith('# ') ? firstLine.slice(2).trim() : fallback.replace(/\.md$/u, '');
}

/**
 * Lists every installable capability and UI registry item.
 *
 * @returns The compact discovery index.
 *
 * @example
 * ```ts
 * listCapabilities();
 * ```
 */
export function listCapabilities() {
    const entries = listCatalog();
    return { version: 1, count: entries.length, entries };
}

/**
 * Returns one capability or UI item by id.
 *
 * @param id - The capability or item id.
 * @returns The full authored record plus its install command, when one exists.
 *
 * @example
 * ```ts
 * getCapability();
 * ```
 */
export function getCapability(id: string) {
    const entry = getCatalogEntry(id);
    if (entry === undefined) throw new Error(`unknown capability or item '${id}'`);
    return { ...entry.record, ...(entry.install === undefined ? {} : { install: entry.install }) };
}

/** Request shared by the capability plan and apply tools. */
export interface CapabilityRequest {
    /** The capability id, e.g. `agent-surface`. */
    readonly capability: string;
    /** Template variable as `name=value` (repeatable). */
    readonly variable?: readonly string[];
    /** Treat differing files and JSON values as pending updates. */
    readonly force?: boolean;
}

/**
 * Plans a capability install: the steps, conflicts, writes, and dependencies.
 * Nothing is written — the apply is a separate, mutating tool.
 *
 * @param context - The server's application context (the target directory).
 * @param request - The capability id, variables, and force flag.
 * @returns The plan document, identical to `ndigo add <id> --json`.
 * @throws With a message naming the unknown capability or variable.
 *
 * @example
 * ```ts
 * const plan = await capabilityPlan(context, { capability: 'agent-surface' });
 * console.log(plan.conflicts); // []
 * ```
 */
export async function capabilityPlan(context: AppToolContext, request: CapabilityRequest) {
    return planDocument(capabilityExecution(context, request, 'plan'));
}

/**
 * Applies a capability install. The apply is transactional: a failure rolls
 * every written file and the package manifest back, and the error message
 * says so. Conflicts abort before anything is written.
 *
 * @param context - The server's application context (the target directory).
 * @param request - The capability id, variables, and force flag.
 * @returns The plan plus the apply document, identical to
 * `ndigo add <id> --apply --json`.
 * @throws With the conflict, install, or write failure message; a rollback
 * appends `(rolled back — the application is unchanged)`.
 *
 * @example
 * ```ts
 * const result = await capabilityApply(context, { capability: 'agent-surface' });
 * console.log(result.applied); // true
 * ```
 */
export async function capabilityApply(context: AppToolContext, request: CapabilityRequest) {
    const execution = capabilityExecution(context, request, 'apply');
    if (execution.plan.conflicts.length > 0) {
        throw usageError(execution.plan.conflicts.join('\n'));
    }
    try {
        const result = await applyCapability(execution, { dir: resolveAppDir(context.dir) });
        return { ...planDocument(execution), ...applyDocument(result) };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const rolledBack = error instanceof CapabilityApplyError;
        throw new Error(rolledBack ? `${message} (rolled back — the application is unchanged)` : message, {
            cause: error,
        });
    }
}

/**
 * Runs the capability checks against the live application: the declared
 * checks plus `doctor`, with `full` adding the typecheck, test, and lint
 * lanes.
 *
 * @param context - The server's application context (the target directory).
 * @param request - The named capability (default: the catalog union) and the
 * full-lane flag.
 * @returns The verification report, identical to `ndigo verify --json`.
 * @throws When the capability id is unknown.
 *
 * @example
 * ```ts
 * const report = await capabilityVerify(context, { capability: 'agent-surface' });
 * console.log(report.ok); // true
 * ```
 */
export async function capabilityVerify(
    context: AppToolContext,
    request: { readonly capability?: string; readonly full?: boolean }
) {
    const capabilities = loadValidatedCapabilities();
    const resolved = request.capability === undefined ? undefined : resolveCapability(request.capability, capabilities);
    return runVerification({
        dir: resolveAppDir(context.dir),
        catalog: capabilities,
        ...(resolved === undefined ? {} : { capability: resolved }),
        full: request.full === true,
    });
}

/**
 * Resolves and plans a capability against the server's directory — the shared
 * front of the plan and apply tools.
 */
function capabilityExecution(context: AppToolContext, request: CapabilityRequest, mode: 'plan' | 'apply') {
    const resolved = resolveAppDir(context.dir);
    const capabilities = loadValidatedCapabilities();
    const capability = resolveCapability(request.capability, capabilities);
    const variables = resolveCapabilityVariables(capability, request.variable, appNameOf(readAppManifest(resolved)));
    return planCapabilityExecution(capability, {
        dir: resolved,
        mode,
        variables,
        force: request.force === true,
    });
}
