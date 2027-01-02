/**
 * `ndigo verify` check runner: the declared catalog checks plus `doctor`,
 * with `--full` adding the app's typecheck, test, and lint lanes — each
 * executed against one application.
 */
import { performance } from 'node:perf_hooks';
import { readAppManifest, captureAppOnce } from '../helpers/app-scripts.js';
import type { CapturedRun } from '../helpers/app-scripts.js';
import { collectDiagnostics } from '../commands/_diagnostics.js';
import { probeMcpHttpEndpoint, type MCPHTTPLoginOptions, type MCPHTTPProbeResult } from './_mcp-http-probe.js';
import { probeMcpTools, type MCPProbeResult } from './_mcp-probe.js';
import { mcpUiProblems } from './_mcp-ui-parity.js';
import { openApiProblems } from './_openapi-parity.js';
import type { CapabilityEntry } from './catalog.js';
import type { VerifyCheckResult, VerifyOptions, VerifyReport, VerifyStatus } from './report.js';

/** The execution order of known checks. */
const CHECK_ORDER = [
    'doctor',
    'app-boot',
    'mcp-stdio',
    'mcp-http',
    'route-parity',
    'script',
    'typecheck',
    'test',
    'lint',
] as const;

/** The app lanes `--full` adds, on top of the declared checks and `doctor`. */
const FULL_CHECKS = ['typecheck', 'test', 'lint'] as const;

/** Maximum characters quoted from the child's first error line. */
const MAX_ERROR_LINE_CHARS = 300;

/** A JS error header (`Error:`, `FrameworkError:`, `SyntaxError [ERR_X]:`, …). */
const errorHeaderPattern = /^(?:[A-Za-z_$][\w$.]*)?(?:Error|Exception)(?: \[[A-Z0-9_]+\])?:/u;

/** A TypeScript compiler diagnostic (`src/x.ts(1,2): error TS2304: …`). */
const compilerErrorPattern = /\berror TS\d+:/u;

/** ANSI SGR color sequences some child tools emit even when piped. */
// oxlint-disable-next-line no-control-regex -- stripping ANSI escapes requires matching the ESC control character.
const ansiEscapePattern = /\u001b\[[0-9;]*m/gu;

/** The hint shown when the app has no `inspect` script. */
const INSPECT_HINT = 'add an "inspect" script that prints the manifest';

/** Per-run state: memoized app boots so no check spawns the same process twice. */
interface RunContext {
    /** The verify options the checks read (`dir`, `capability`, `full`). */
    readonly options: VerifyOptions;
    /** The app manifest, read once even though `hasScript` consults it per check. */
    manifestOnce: () => Record<string, unknown> | null;
    /** One `tools/list` probe per run, shared by the mcp-stdio and route-parity checks. */
    probeOnce: () => Promise<MCPProbeResult>;
    /** One `tools/list` + `tools/call` probe per run, for the cold-start check. */
    callOnce: () => Promise<MCPProbeResult>;
    /** One captured `inspect` boot, shared by the app-boot and route-parity checks. */
    inspectOnce: () => Promise<CapturedRun>;
}

/**
 * Creates the per-run context. A failed probe or inspect boot is memoized
 * too, so every check that needs it reports the same deterministic failure
 * instead of re-booting the app.
 */
function createRunContext(options: VerifyOptions, callFirst: boolean): RunContext {
    let manifest: Record<string, unknown> | null | undefined;
    let probe: Promise<MCPProbeResult> | undefined;
    let inspect: Promise<CapturedRun> | undefined;
    // One spawn serves both mcp-stdio checks: a run that asks for `tools/call`
    // gets a call-capable probe, and `tools/list` reads the same result.
    const probeOnce = (): Promise<MCPProbeResult> =>
        (probe ??= probeMcpTools(options.dir, callFirst ? { callFirst: true } : {}));
    return {
        options,
        manifestOnce: () => {
            if (manifest === undefined) manifest = readAppManifest(options.dir);
            return manifest;
        },
        probeOnce,
        callOnce: probeOnce,
        inspectOnce: () => (inspect ??= captureAppOnce(options.dir, 'inspect', INSPECT_HINT)),
    };
}

/**
 * Derives the check list: doctor first, then the named capability's declared
 * checks (or the catalog union), with `--full` adding typecheck, test, and
 * lint.
 *
 * @internal Package-internal: used by `ndigo verify` only.
 *
 * @param capability - The named capability, when one was given.
 * @param catalog - Every catalog capability.
 * @param full - Whether to add the full lanes.
 * @returns Check references in a stable order.
 */
export function selectChecks(
    capability: CapabilityEntry | undefined,
    catalog: readonly CapabilityEntry[],
    full: boolean
): string[] {
    const declared = capability === undefined ? catalog.flatMap((entry) => entry.checks) : [...capability.checks];
    const selected = new Set<string>(['doctor', ...declared]);
    if (full) for (const check of FULL_CHECKS) selected.add(check);
    const known = CHECK_ORDER.filter((id) => selected.has(id));
    const extra = [...selected].filter((id) => !CHECK_ORDER.includes(id as (typeof CHECK_ORDER)[number]));
    return [...known, ...extra];
}

/**
 * Runs every selected check sequentially.
 *
 * @internal Package-internal: used by `ndigo verify` only.
 *
 * @param options - Application, capability, catalog, and full-lane choice.
 * @returns The report; `ok` is false when any check failed.
 */
export async function runVerification(options: VerifyOptions): Promise<VerifyReport> {
    const checks: VerifyCheckResult[] = [];
    const selected = selectChecks(options.capability, options.catalog, options.full === true);
    const context = createRunContext(options, selected.includes('mcp-stdio:tools/call'));
    for (const check of selected) {
        // Sequential by design: each check may spawn an app process, and stable
        // ordering keeps the report diffable.
        // oxlint-disable-next-line no-await-in-loop -- bounded process spawning, stable order
        checks.push(await runCheck(check, context));
    }
    const summary = {
        pass: checks.filter((check) => check.status === 'pass').length,
        fail: checks.filter((check) => check.status === 'fail').length,
        skip: checks.filter((check) => check.status === 'skip').length,
    };
    return {
        ok: summary.fail === 0,
        app: options.dir,
        ...(options.capability === undefined ? {} : { capability: options.capability.id }),
        checks,
        summary,
    };
}

async function runCheck(reference: string, context: RunContext): Promise<VerifyCheckResult> {
    const separator = reference.indexOf(':');
    const id = separator === -1 ? reference : reference.slice(0, separator);
    const target = separator === -1 ? undefined : reference.slice(separator + 1);
    const started = performance.now();
    // Every selected check gets a row: a check that throws (a malformed
    // declared script, a failed spawn) fails its row instead of aborting the
    // report and discarding the checks around it.
    const result = await execute(id, target, context).catch((error: unknown): CheckOutcome => ({
        status: 'fail',
        message: error instanceof Error ? error.message : String(error),
    }));
    return { id: reference, ...result, durationMs: Math.round(performance.now() - started) };
}

interface CheckOutcome {
    readonly status: VerifyStatus;
    readonly message?: string;
}

async function execute(id: string, target: string | undefined, context: RunContext): Promise<CheckOutcome> {
    switch (id) {
        case 'doctor':
            return runDoctor(context.options.dir);
        case 'app-boot':
            return runAppBoot(context);
        case 'mcp-stdio':
            return runMcpCheck(target, context);
        case 'mcp-http':
            return runMcpHttpCheck(target, context);
        case 'route-parity':
            return runParityCheck(target, context);
        case 'script':
            if (target === undefined) {
                return { status: 'fail', message: 'script check needs a target (`script:<name>`)' };
            }
            return runScriptCheck(target, context, context.options.capability !== undefined);
        case 'typecheck':
        case 'test':
        case 'lint':
            return runScriptCheck(id, context);
        default:
            return {
                status: 'fail',
                message: `unknown check '${id}' — known checks: ${CHECK_ORDER.join(', ')}`,
            };
    }
}

async function runDoctor(dir: string): Promise<CheckOutcome> {
    const report = await collectDiagnostics(dir, { requireWorkspace: false });
    if (report.failures.length === 0) return { status: 'pass', message: 'environment ok' };
    return {
        status: 'fail',
        message: report.failures.slice(0, 3).join('; '),
    };
}

async function runAppBoot(context: RunContext): Promise<CheckOutcome> {
    const strict = context.options.capability !== undefined;
    if (!hasScript(context, 'inspect')) return missingScript('inspect', strict);
    const run = await context.inspectOnce();
    if (run.exitCode !== 0) {
        return { status: 'fail', message: `"inspect" exited ${run.exitCode}${outputErrorLine(run)}` };
    }
    try {
        const manifest = JSON.parse(run.stdout) as { version?: unknown; app?: unknown; routes?: unknown };
        // `typeof null === 'object'`, so a null manifest must be rejected
        // explicitly.
        if (
            manifest.version !== 1 ||
            typeof manifest.app !== 'object' ||
            manifest.app === null ||
            !Array.isArray(manifest.routes)
        ) {
            return { status: 'fail', message: 'the inspect script did not print a v1 application manifest' };
        }
        return { status: 'pass', message: `manifest v1, ${manifest.routes.length} routes` };
    } catch {
        return { status: 'fail', message: `the inspect script printed invalid JSON${outputErrorLine(run)}` };
    }
}

async function runMcpCheck(target: string | undefined, context: RunContext): Promise<CheckOutcome> {
    if (target !== undefined && target !== 'tools/list' && target !== 'tools/call') {
        return {
            status: 'fail',
            message: `unsupported mcp-stdio target '${target}' — known targets: tools/list, tools/call`,
        };
    }
    if (!hasScript(context, 'mcp')) return missingScript('mcp', context.options.capability !== undefined);
    try {
        if (target === 'tools/call') {
            const probe = await context.callOnce();
            if (probe.callError !== undefined) return { status: 'fail', message: probe.callError };
            if (probe.noCandidates === true) {
                return {
                    status: 'fail',
                    message:
                        'the "mcp" script publishes no read-only tool — mark a read tool with ' +
                        'readOnlyHint (`@toolMapping({ readOnly: true })`) so the cold-start call is checkable',
                };
            }
            if (probe.called === undefined) {
                const tries = probe.attempts === undefined ? '' : ` (tried ${probe.attempts})`;
                const detail = probe.callMessage === undefined ? '' : `: ${probe.callMessage}`;
                return {
                    status: 'fail',
                    message: `no read-only tool answered an empty call${tries}${detail}`,
                };
            }
            return { status: 'pass', message: `${probe.tools.length} tools; called ${probe.called}` };
        }
        const probe = await context.probeOnce();
        return { status: 'pass', message: `${probe.tools.length} tools` };
    } catch (error) {
        return { status: 'fail', message: error instanceof Error ? error.message : String(error) };
    }
}

async function runMcpHttpCheck(target: string | undefined, context: RunContext): Promise<CheckOutcome> {
    if (target !== undefined && target !== '*') {
        return { status: 'fail', message: `unsupported mcp-http target '${target}' — only * is defined` };
    }
    const strict = context.options.capability !== undefined;
    if (!hasScript(context, 'inspect')) return missingScript('inspect', strict);
    const manifest = await inspectManifest(context);
    if (manifest === null) return { status: 'fail', message: 'the inspect script did not print a JSON manifest' };
    const path = mcpHttpPath();
    const hasHttpMapping = manifest.mappings.some(
        (row) =>
            normalizeHttpPath(row.pattern) === path && (row.httpMethods === undefined || row.httpMethods.length === 0)
    );
    if (!hasHttpMapping) {
        return { status: 'skip', message: `no methodless '${path}' mapping — HTTP MCP surface not present` };
    }
    if (!hasScript(context, 'start')) {
        return { status: 'fail', message: 'no "start" script — cannot boot the app to verify the HTTP MCP route' };
    }
    const parsedHeaders = parseHttpHeaders();
    if (parsedHeaders.error !== undefined) return { status: 'fail', message: parsedHeaders.error };
    const parsedLogin = parseHttpLogin();
    if (parsedLogin.error !== undefined) return { status: 'fail', message: parsedLogin.error };

    let probe: MCPHTTPProbeResult;
    try {
        probe = await probeMcpHttpEndpoint(context.options.dir, {
            path,
            headers: parsedHeaders.headers,
            ...(parsedLogin.login === undefined ? {} : { login: parsedLogin.login }),
        });
    } catch (error) {
        return { status: 'fail', message: error instanceof Error ? error.message : String(error) };
    }
    const mapped = mappedTools(manifest);
    const parity = toolParityProblems(mapped, probe.tools);
    const problems = [...parity.problems];
    for (const tool of probe.notReadOnly ?? []) {
        problems.push(`HTTP MCP tool '${tool}' is not annotated readOnlyHint — expose a read-only registry`);
    }
    problems.push(...mcpUiProblems(mapped, probe));
    if (probe.resourcesError !== undefined && !problems.includes(probe.resourcesError)) {
        problems.push(probe.resourcesError);
    }
    if (probe.callError !== undefined) {
        problems.push(probe.callError);
    } else if (probe.noCandidates === true) {
        problems.push(
            'the HTTP MCP surface publishes no read-only tool — mark a read tool with ' +
                'readOnlyHint (`@toolMapping({ readOnly: true })`) so the cold-start call is checkable'
        );
    } else if (probe.called === undefined) {
        const tries = probe.attempts === undefined ? '' : ` (tried ${probe.attempts})`;
        const detail = probe.callMessage === undefined ? '' : `: ${probe.callMessage}`;
        problems.push(`no read-only tool answered an empty call over HTTP${tries}${detail}`);
    }
    if (problems.length > 0) return { status: 'fail', message: problems.join('; ') };
    const uiCount = new Set((probe.uiLinks ?? []).map((link) => link.resourceUri)).size;
    const authNote = probe.authChallenge
        ? `401 challenge checked${probe.wwwAuthenticate === undefined ? '' : ` (${probe.wwwAuthenticate})`}`
        : 'public route';
    const hiddenNote = parity.hidden.length > 0 ? `; ${parity.hidden.length} mutating tool(s) hidden` : '';
    return {
        status: 'pass',
        message: `${authNote}; ${probe.tools.length} tools; called ${probe.called}; ${uiCount} UI resource(s) checked${hiddenNote}`,
    };
}

async function runParityCheck(target: string | undefined, context: RunContext): Promise<CheckOutcome> {
    if (target !== undefined && target !== '*') {
        return { status: 'fail', message: `unsupported route-parity target '${target}' — only * is defined` };
    }
    const strict = context.options.capability !== undefined;
    if (!hasScript(context, 'inspect')) return missingScript('inspect', strict);
    if (!hasScript(context, 'mcp')) return missingScript('mcp', strict);

    const manifest = await inspectManifest(context);
    if (manifest === null) return { status: 'fail', message: 'the inspect script did not print a JSON manifest' };
    let probe: MCPProbeResult;
    try {
        probe = await context.probeOnce();
    } catch (error) {
        return { status: 'fail', message: error instanceof Error ? error.message : String(error) };
    }
    const tools = probe.tools;
    const mapped = mappedTools(manifest);
    const parity = toolParityProblems(mapped, tools);
    const problems = [...parity.problems];
    const hidden = parity.hidden;
    problems.push(...mcpUiProblems(mapped, probe));

    let note = '';
    if (hasScript(context, 'openapi')) {
        const run = await captureAppOnce(
            context.options.dir,
            'openapi',
            'add an "openapi" script that prints the spec'
        );
        if (run.exitCode !== 0) {
            problems.push(`"openapi" exited ${run.exitCode}${outputErrorLine(run)}`);
        } else {
            problems.push(...openApiProblems(run.stdout, mapped));
        }
    } else {
        note = ' — no "openapi" script; tool ↔ mapping parity only';
    }
    if (problems.length > 0) return { status: 'fail', message: problems.join('; ') };
    const uiCount = new Set([...mapped.values()].flatMap((row) => (row.ui === undefined ? [] : [row.ui]))).size;
    const uiNote = uiCount > 0 ? `; ${uiCount} UI resource(s) checked` : '';
    const hiddenNote = hidden.length > 0 ? `; ${hidden.length} mutating tool(s) hidden by the read-only default` : '';
    return {
        status: 'pass',
        message: `${mapped.size} tools match the manifest and OpenAPI${note}${uiNote}${hiddenNote}`,
    };
}

async function runScriptCheck(id: string, context: RunContext, strict = false): Promise<CheckOutcome> {
    if (!hasScript(context, id)) return missingScript(id, strict);
    const run = await captureAppOnce(context.options.dir, id, `add a "${id}" script`);
    if (run.exitCode !== 0) return { status: 'fail', message: `"${id}" exited ${run.exitCode}${outputErrorLine(run)}` };
    return { status: 'pass' };
}

type MappedTools = Map<string, { pattern: string; methods: readonly string[]; readOnly: boolean; ui?: string }>;

function mappedTools(manifest: InspectSubset): MappedTools {
    const mapped: MappedTools = new Map();
    for (const row of manifest.mappings) {
        if (typeof row.tool === 'string') {
            mapped.set(row.tool, {
                pattern: row.pattern,
                methods: (row.httpMethods ?? []).map((method) => method.toLowerCase()),
                readOnly: row.toolReadOnly === true,
                ...(typeof row.toolUi === 'string' ? { ui: row.toolUi } : {}),
            });
        }
    }
    return mapped;
}

function toolParityProblems(mapped: MappedTools, tools: readonly string[]): { problems: string[]; hidden: string[] } {
    const problems: string[] = [];
    const hidden: string[] = [];
    for (const [tool, info] of mapped) {
        if (tools.includes(tool)) continue;
        // The generated stdio server is read-only by default: only read-only
        // tools are required to be listed; a mutating tool is expected absent.
        if (info.readOnly) problems.push(`tool '${tool}' is missing from tools/list`);
        else hidden.push(tool);
    }
    for (const tool of tools) {
        if (!mapped.has(tool)) problems.push(`tool '${tool}' has no @toolMapping in the manifest`);
    }
    return { problems, hidden };
}

function mcpHttpPath(): string {
    const raw = process.env['NDIGO_MCP_HTTP_PATH'];
    return normalizeHttpPath(raw === undefined || raw.trim() === '' ? '/mcp' : raw);
}

function normalizeHttpPath(path: string): string {
    const trimmed = path.trim();
    if (trimmed === '') return '/mcp';
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return withSlash.length > 1 ? withSlash.replace(/\/+$/u, '') : withSlash;
}

function parseHttpHeaders(): { headers: Readonly<Record<string, string>>; error?: string } {
    const raw = process.env['NDIGO_MCP_HTTP_HEADERS'];
    if (raw === undefined || raw.trim() === '') return { headers: {} };
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return {
                headers: {},
                error: 'NDIGO_MCP_HTTP_HEADERS must be a JSON object mapping header names to strings',
            };
        }
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(parsed)) {
            if (typeof value !== 'string') {
                return {
                    headers: {},
                    error: `NDIGO_MCP_HTTP_HEADERS value for '${name}' must be a string`,
                };
            }
            headers[name] = value;
        }
        return { headers };
    } catch {
        return { headers: {}, error: 'NDIGO_MCP_HTTP_HEADERS is not valid JSON' };
    }
}

function parseHttpLogin(): { login?: MCPHTTPLoginOptions; error?: string } {
    const raw = process.env['NDIGO_MCP_HTTP_LOGIN'];
    if (raw === undefined || raw.trim() === '') return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw) as unknown;
    } catch {
        return { error: 'NDIGO_MCP_HTTP_LOGIN is not valid JSON' };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { error: 'NDIGO_MCP_HTTP_LOGIN must be a JSON object' };
    }
    const record = parsed as Record<string, unknown>;
    const path = record['path'];
    if (typeof path !== 'string' || path.trim() === '') {
        return { error: 'NDIGO_MCP_HTTP_LOGIN.path must be a non-empty string' };
    }
    const method = record['method'];
    if (method !== undefined && (typeof method !== 'string' || method.trim() === '')) {
        return { error: 'NDIGO_MCP_HTTP_LOGIN.method must be a non-empty string' };
    }
    const rawHeaders = record['headers'];
    let headers: Record<string, string> | undefined;
    if (rawHeaders !== undefined) {
        if (typeof rawHeaders !== 'object' || rawHeaders === null || Array.isArray(rawHeaders)) {
            return { error: 'NDIGO_MCP_HTTP_LOGIN.headers must be a JSON object mapping header names to strings' };
        }
        headers = {};
        for (const [name, value] of Object.entries(rawHeaders)) {
            if (typeof value !== 'string') {
                return { error: `NDIGO_MCP_HTTP_LOGIN.headers value for '${name}' must be a string` };
            }
            headers[name] = value;
        }
    }
    const body = record['body'];
    return {
        login: {
            path,
            ...(method === undefined ? {} : { method }),
            ...(headers === undefined ? {} : { headers }),
            ...(body === undefined ? {} : { body }),
        },
    };
}

interface InspectSubset {
    readonly mappings: readonly {
        readonly pattern: string;
        readonly httpMethods?: readonly string[];
        readonly tool?: string;
        readonly toolReadOnly?: boolean;
        readonly toolUi?: string;
    }[];
}

async function inspectManifest(context: RunContext): Promise<InspectSubset | null> {
    const run = await context.inspectOnce();
    if (run.exitCode !== 0) return null;
    try {
        const parsed = JSON.parse(run.stdout) as { mappings?: unknown };
        return Array.isArray(parsed.mappings) ? { mappings: parsed.mappings as InspectSubset['mappings'] } : null;
    } catch {
        return null;
    }
}

function hasScript(context: RunContext, key: string): boolean {
    const scripts = context.manifestOnce()?.['scripts'];
    if (typeof scripts !== 'object' || scripts === null) return false;
    return typeof (scripts as Record<string, unknown>)[key] === 'string';
}

function missingScript(key: string, strict: boolean): CheckOutcome {
    return strict
        ? { status: 'fail', message: `no "${key}" script — the named capability declares this check` }
        : { status: 'skip', message: `no "${key}" script` };
}

function outputErrorLine(run: { readonly stdout: string; readonly stderr: string }): string {
    const text = `${run.stderr}\n${run.stdout}`.replace(ansiEscapePattern, '').trim();
    if (text === '') return '';
    const lines = text.split(/\r?\n/u);
    const errorLine =
        lines.find((line) => {
            const trimmed = line.trim();
            return errorHeaderPattern.test(trimmed) || compilerErrorPattern.test(trimmed);
        }) ?? lines.find((line) => line.trim().length > 0);
    if (errorLine === undefined) return '';
    const trimmed = errorLine.trim();
    const line = trimmed.length > MAX_ERROR_LINE_CHARS ? `${trimmed.slice(0, MAX_ERROR_LINE_CHARS - 3)}...` : trimmed;
    return `: ${line}`;
}
