/**
 * Minimal MCP stdio probe for `ndigo verify`: spawn the application's `mcp`
 * script, perform the initialize handshake, read `tools/list`, check every
 * linked UI resource's listing and MIME type, and optionally call read-only
 * tools with empty arguments.
 *
 * The script runs in the application directory with the invoking environment
 * (`appScriptCommand`), so the application boots normally — including its
 * configured database and boot migrations. `ndigo verify` does not isolate the
 * data directory; point the app at an ephemeral database via its own
 * environment/configuration when needed.
 *
 * Deliberately hand-rolled JSON-RPC over newline-delimited stdio: verify must
 * work against the app's own script without importing the app's dependencies
 * or linking the SDK into the probe.
 *
 * The call lane exists for the cold start: a server can list tools and still
 * fail the first dispatch when its boot preparation never ran (the consumer
 * rebuild saw `tools/list` succeed and the first read fail on a fresh
 * database). The probe calls read-only tools — empty-input candidates first —
 * until one answers without a tool error, because a tool that needs input
 * reports a validation error while a missing table reports a failure. If no
 * read-only tool answers, the check fails with the first error seen.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appScriptCommand } from '../helpers/app-scripts.js';

/** How long the whole handshake (initialize, tools/list, optional calls) may take. */
const PROBE_TIMEOUT_MS = 15_000;

/** How much stdout the probe buffers while waiting for a complete response. */
const MAX_PROBE_BUFFER_CHARS = 1024 * 1024;

/** How many tools the cold-start lane may call before giving up. */
const MAX_CALL_ATTEMPTS = 8;

/** The hint shown when the app has no `mcp` script. */
const MCP_HINT = 'install the agent-surface capability (`ndigo add agent-surface --apply`)';

/** One JSON-RPC response envelope. */
interface JSONRPCResponse {
    readonly id?: number;
    readonly result?: unknown;
    readonly error?: { readonly message?: string };
}

/** One `tools/list` entry, as far as the probe reads it. */
interface ToolEntry {
    readonly name?: unknown;
    readonly annotations?: { readonly readOnlyHint?: unknown };
    readonly inputSchema?: { readonly properties?: unknown };
    readonly _meta?: {
        readonly ui?: { readonly resourceUri?: unknown };
    };
}

/** One `resources/list` entry, as far as the probe reads it. */
interface ResourceEntry {
    readonly uri?: unknown;
    readonly mimeType?: unknown;
}

/** One tool's `_meta.ui.resourceUri` link from `tools/list`. */
export interface MCPProbeUILink {
    /** Tool name reporting the link. */
    readonly tool: string;
    /** Linked `ui://` resource URI. */
    readonly resourceUri: string;
}

/** What `resources/list` and `resources/read` reported for one UI resource. */
export interface MCPProbeUIResource {
    /** Resource URI linked from a tool. */
    readonly uri: string;
    /** Whether `resources/list` included the URI. */
    readonly listed: boolean;
    /** MIME type reported by `resources/list`, when present. */
    readonly listedMimeType?: string;
    /** MIME type reported by `resources/read`, when present. */
    readonly readMimeType?: string;
    /** `resources/read` failure, when the read failed. */
    readonly error?: string;
}

/** Extra work the probe performs after `tools/list`. */
export interface MCPProbeOptions {
    /**
     * Call read-only tools with empty arguments until one answers without a
     * tool error: empty-input candidates first, then the rest, capped at
     * {@link MAX_CALL_ATTEMPTS}. The call passes on the first non-error
     * answer; a tool-level error (`isError`) moves to the next candidate.
     */
    readonly callFirst?: boolean;
}

/** What the probe learned. */
export interface MCPProbeResult {
    /** The `tools/list` names, in server order. */
    readonly tools: readonly string[];
    /** The tool that answered with a non-error result, or `undefined`. */
    readonly called?: string;
    /** Whether the server published no read-only tool to call. */
    readonly noCandidates?: boolean;
    /** How many tools the call lane tried before failing. */
    readonly attempts?: number;
    /** The first tool-level error text seen during the attempts. */
    readonly callMessage?: string;
    /** A transport or JSON-RPC failure from the call, when the list succeeded. */
    readonly callError?: string;
    /** UI resource links declared by `tools/list`, when any tool declares one. */
    readonly uiLinks?: readonly MCPProbeUILink[];
    /** Listing and read outcome for each linked UI resource. */
    readonly uiResources?: readonly MCPProbeUIResource[];
    /** `resources/list` failure, when the probe could not list resources. */
    readonly resourcesError?: string;
}

/**
 * Reads the tool names an application's stdio MCP server publishes, checks any
 * linked MCP Apps UI resource, and optionally calls read-only tools with empty
 * arguments.
 *
 * @param dir - Application directory.
 * @param options - Whether to exercise `tools/call` after the list.
 * @returns The published tools, linked UI checks, and the call outcome, when asked.
 * @throws When the script is missing or fails before `tools/list`; a call
 * failure after a good list is reported in the result, so the list check can
 * still pass.
 */
export async function probeMcpTools(dir: string, options: MCPProbeOptions = {}): Promise<MCPProbeResult> {
    const { argv, cwd, env } = appScriptCommand(dir, 'mcp', MCP_HINT);
    const command = argv[0];
    if (command === undefined) throw new Error('the "mcp" script resolves to an empty command');

    // POSIX: make the server its own process-group leader so teardown can
    // signal the whole tree. App scripts commonly go through wrapper layers
    // (`pnpm -> sh -> tsx -> node`); killing only the direct child leaks the
    // Node server as an orphan on every verify run.
    const child = spawn(command, argv.slice(1), {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
    });
    try {
        return await handshake(child, options.callFirst === true);
    } finally {
        await stopProcessTree(child);
    }
}

/**
 * Waits for the direct child to exit, resolving `false` on timeout.
 *
 * @param child - The spawned process.
 * @param timeoutMs - How long to wait.
 * @returns Whether the child exited in time.
 */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
        let timer: NodeJS.Timeout;
        const onExit = (): void => {
            clearTimeout(timer);
            resolve(true);
        };
        timer = setTimeout(() => {
            child.off('exit', onExit);
            resolve(false);
        }, timeoutMs);
        timer.unref();
        child.once('exit', onExit);
    });
}

/**
 * Stops the probe server and its whole descendant process tree, waiting for
 * the direct child before returning. On POSIX the server was spawned as a
 * process-group leader (`detached: true`); `process.kill(-pid, signal)`
 * reaches wrapper descendants too. Any survivor that ignored SIGTERM is
 * SIGKILLed with the group even after the direct child exits.
 *
 * @param child - The spawned probe server.
 */
async function stopProcessTree(child: ChildProcess): Promise<void> {
    const pid = child.pid;
    if (pid === undefined) {
        return;
    }
    const grouped = process.platform !== 'win32';
    const signalTree = (signal: NodeJS.Signals): void => {
        if (grouped) {
            try {
                process.kill(-pid, signal);
                return;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
                    return; // group already gone
                }
            }
        }
        try {
            child.kill(signal);
        } catch {
            // already gone
        }
    };

    if (child.exitCode !== null || child.signalCode !== null) {
        if (grouped) {
            signalTree('SIGKILL');
        }
        return;
    }
    signalTree('SIGTERM');
    if (!(await waitForExit(child, 1_000))) {
        signalTree('SIGKILL');
        await waitForExit(child, 1_000);
        return;
    }
    // Direct child gone; force-kill any wrapper grandchild still in the group.
    if (grouped) {
        signalTree('SIGKILL');
    }
}

function handshake(child: ChildProcess, callFirst: boolean): Promise<MCPProbeResult> {
    return new Promise<MCPProbeResult>((resolvePromise, rejectPromise) => {
        const tools: string[] = [];
        const uiLinks: MCPProbeUILink[] = [];
        let uiResourceResults: MCPProbeUIResource[] = [];
        let resourcesError: string | undefined;
        let buffer = '';
        let stderr = '';
        let settled = false;
        let initialized = false;
        let listed = false;
        let currentStep = 'tools/list';
        let nextId = 1;
        let pending: { readonly id: number; readonly resolve: (message: JSONRPCResponse) => void } | undefined;
        let called: string | undefined;
        let noCandidates = false;
        let attempts = 0;
        let callMessage: string | undefined;

        const buildResult = (): MCPProbeResult => ({
            tools: [...tools],
            ...(uiLinks.length === 0 ? {} : { uiLinks: [...uiLinks] }),
            ...(uiResourceResults.length === 0 ? {} : { uiResources: [...uiResourceResults] }),
            ...(resourcesError === undefined ? {} : { resourcesError }),
            ...(called === undefined ? {} : { called }),
            ...(noCandidates ? { noCandidates } : {}),
            ...(attempts === 0 ? {} : { attempts }),
            ...(callMessage === undefined ? {} : { callMessage }),
        });

        const settleError = (error: Error): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (listed) {
                // The list already succeeded; report the later failure without
                // discarding what the server published.
                resolvePromise({ ...buildResult(), callError: error.message });
            } else {
                rejectPromise(error);
            }
        };

        const settle = (): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolvePromise(buildResult());
        };

        const timer = setTimeout(() => {
            const step = listed ? currentStep : 'tools/list';
            settleError(new Error(`no ${step} response within ${PROBE_TIMEOUT_MS} ms${tail(stderr)}`));
        }, PROBE_TIMEOUT_MS);

        const request = (method: string, params: Record<string, unknown>): Promise<JSONRPCResponse> => {
            currentStep = method;
            return new Promise<JSONRPCResponse>((resolveRequest) => {
                if (settled) return;
                const id = nextId;
                nextId += 1;
                pending = { id, resolve: resolveRequest };
                child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
            });
        };

        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk: string) => {
            stderr = `${stderr}${chunk}`.slice(-2_000);
        });
        child.once('error', (error) => settleError(new Error(`cannot start the "mcp" script: ${error.message}`)));
        child.once('exit', (code) => {
            const step = listed ? currentStep : 'tools/list';
            settleError(new Error(`the "mcp" script exited (${String(code)}) before ${step}${tail(stderr)}`));
        });
        // A dying server takes its stdin with it, and the handshake's
        // follow-up writes then surface as EPIPE on this stream. Route the
        // error into the result instead of letting the unhandled event crash
        // the whole CLI — verify exists to check broken apps.
        child.stdin?.on('error', (error: Error) => {
            settleError(new Error(`cannot write to the "mcp" script: ${error.message}${tail(stderr)}`));
        });

        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
            // The server may have died while this chunk was in flight; once
            // the handshake is settled, neither parse further nor write into
            // its dead stdin.
            if (settled) return;
            buffer += chunk;
            if (buffer.length > MAX_PROBE_BUFFER_CHARS) {
                settleError(
                    new Error(
                        `the "mcp" script wrote more than ${MAX_PROBE_BUFFER_CHARS} characters without a complete response${tail(stderr)}`
                    )
                );
                return;
            }
            for (;;) {
                const newline = buffer.indexOf('\n');
                if (newline === -1) break;
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);
                if (line === '') continue;
                let message: JSONRPCResponse;
                try {
                    message = JSON.parse(line) as JSONRPCResponse;
                } catch {
                    continue;
                }
                if (message.id !== undefined && pending !== undefined && message.id === pending.id) {
                    const requestPending = pending;
                    pending = undefined;
                    requestPending.resolve(message);
                    continue;
                }
                if (message.id === undefined && !initialized && message.error?.message !== undefined) {
                    settleError(new Error(message.error.message));
                    return;
                }
            }
        });

        const probeUiResources = async (): Promise<void> => {
            const uniqueUris = [...new Set(uiLinks.map((link) => link.resourceUri))];
            const results = uniqueUris.map((uri) => ({ uri, listed: false })) as Array<{
                uri: string;
                listed: boolean;
                listedMimeType?: string;
                readMimeType?: string;
                error?: string;
            }>;
            const listMessage = await request('resources/list', {});
            if (listMessage.error?.message !== undefined) {
                resourcesError = `resources/list failed: ${listMessage.error.message}`;
            } else {
                const resources =
                    (listMessage.result as { resources?: readonly ResourceEntry[] } | undefined)?.resources ?? [];
                const listedByUri = new Map<string, string | undefined>();
                for (const resource of resources) {
                    if (typeof resource.uri === 'string') {
                        listedByUri.set(
                            resource.uri,
                            typeof resource.mimeType === 'string' ? resource.mimeType : undefined
                        );
                    }
                }
                for (const result of results) {
                    if (!listedByUri.has(result.uri)) continue;
                    result.listed = true;
                    const mimeType = listedByUri.get(result.uri);
                    if (mimeType !== undefined) result.listedMimeType = mimeType;
                }
                for (const result of results) {
                    // oxlint-disable-next-line no-await-in-loop -- sequential stdio probe request per resource
                    const readMessage = await request('resources/read', { uri: result.uri });
                    if (readMessage.error?.message !== undefined) {
                        result.error = `resources/read failed: ${readMessage.error.message}`;
                        continue;
                    }
                    const contents = (
                        readMessage.result as
                            | { contents?: readonly { uri?: unknown; mimeType?: unknown }[] }
                            | undefined
                    )?.contents;
                    const content = contents?.find((entry) => entry.uri === result.uri) ?? contents?.[0];
                    if (content === undefined) {
                        result.error = 'resources/read returned no content';
                    } else if (typeof content.mimeType !== 'string') {
                        result.error = 'resources/read content had no mimeType';
                    } else {
                        result.readMimeType = content.mimeType;
                    }
                }
            }
            uiResourceResults = results.map((result) => ({
                uri: result.uri,
                listed: result.listed,
                ...(result.listedMimeType === undefined ? {} : { listedMimeType: result.listedMimeType }),
                ...(result.readMimeType === undefined ? {} : { readMimeType: result.readMimeType }),
                ...(result.error === undefined ? {} : { error: result.error }),
            }));
        };

        const run = async (): Promise<void> => {
            const initializeMessage = await request('initialize', {
                protocolVersion: '2024-11-05',
                capabilities: {},
                clientInfo: { name: 'ndigo-verify', version: '0.0.1' },
            });
            if (initializeMessage.error?.message !== undefined) {
                throw new Error(`initialize failed: ${initializeMessage.error.message}`);
            }
            initialized = true;
            // The peer accepted initialize; declare the session ready before
            // asking for the tool list.
            child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
            const listMessage = await request('tools/list', {});
            if (listMessage.error?.message !== undefined) {
                throw new Error(`tools/list failed: ${listMessage.error.message}`);
            }
            const entries = (listMessage.result as { tools?: readonly ToolEntry[] } | undefined)?.tools ?? [];
            for (const entry of entries) {
                if (typeof entry.name !== 'string') continue;
                tools.push(entry.name);
                const resourceUri = entry._meta?.ui?.resourceUri;
                if (typeof resourceUri === 'string') {
                    uiLinks.push({ tool: entry.name, resourceUri });
                }
            }
            listed = true;

            if (uiLinks.length > 0) {
                await probeUiResources();
            }

            if (callFirst) {
                const candidates = selectCandidates(entries);
                if (candidates.length === 0) {
                    noCandidates = true;
                } else {
                    for (const name of candidates) {
                        attempts += 1;
                        // oxlint-disable-next-line no-await-in-loop -- sequential stdio probe request per candidate
                        const callResponse = await request('tools/call', { name, arguments: {} });
                        if (callResponse.error?.message !== undefined) {
                            throw new Error(`tools/call failed: ${callResponse.error.message}`);
                        }
                        const callResult = callResponse.result as
                            | { isError?: unknown; content?: readonly { type?: unknown; text?: unknown }[] }
                            | undefined;
                        if (callResult?.isError === true) {
                            const text = callResult.content?.find((entry) => entry.type === 'text')?.text;
                            callMessage ??= typeof text === 'string' ? firstLine(text) : 'tool error';
                            continue;
                        }
                        called = name;
                        break;
                    }
                }
            }
        };

        void run().then(
            () => settle(),
            (error: unknown) => {
                settleError(error instanceof Error ? error : new Error(String(error)));
            }
        );
    });
}

/**
 * Picks the tools to call with empty arguments: read-only tools only, with
 * empty-input candidates first (fewest properties), so the likeliest
 * no-argument read answers before validation errors are collected.
 *
 * @param entries - The `tools/list` entries.
 * @returns Candidate tool names, capped at {@link MAX_CALL_ATTEMPTS}.
 */
function selectCandidates(entries: readonly ToolEntry[]): string[] {
    const readOnly = entries.filter(
        (entry) => typeof entry.name === 'string' && entry.annotations?.readOnlyHint === true
    );
    return readOnly
        .map((entry, index) => ({ entry, index, weight: inputWeight(entry) }))
        .sort((left, right) => left.weight - right.weight || left.index - right.index)
        .map(({ entry }) => entry.name as string)
        .slice(0, MAX_CALL_ATTEMPTS);
}

/** 0 for a tool that takes no input, 1 for one that declares properties. */
function inputWeight(entry: ToolEntry): number {
    const properties = entry.inputSchema?.properties;
    if (properties === null || typeof properties !== 'object') return 0;
    return Object.keys(properties).length === 0 ? 0 : 1;
}

/** The first line of a possibly multi-line tool error, capped for the report. */
function firstLine(text: string): string {
    const line = text.split('\n')[0]?.trim() ?? '';
    return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

function tail(stderr: string): string {
    const trimmed = stderr.trim();
    if (trimmed === '') return '';
    const lines = trimmed.split('\n').slice(-5).join('\n');
    return ` — stderr:\n${lines}`;
}
