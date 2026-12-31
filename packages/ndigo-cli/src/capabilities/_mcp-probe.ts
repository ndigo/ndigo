/**
 * Minimal MCP stdio probe for `ndigo verify`: spawn the application's `mcp`
 * script, perform the initialize handshake, read `tools/list`, and optionally
 * call read-only tools with empty arguments.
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
}

/**
 * Reads the tool names an application's stdio MCP server publishes, and
 * optionally calls read-only tools with empty arguments.
 *
 * @param dir - Application directory.
 * @param options - Whether to exercise `tools/call` after the list.
 * @returns The published tools and the call outcome, when asked.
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
        let buffer = '';
        let stderr = '';
        let settled = false;
        let initialized = false;
        let listed = false;
        let candidates: string[] = [];
        let nextCandidate = 0;
        let called: string | undefined;
        let noCandidates = false;
        let attempts = 0;
        let callMessage: string | undefined;

        const finish = (error: Error | null): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error === null) {
                resolvePromise({
                    tools,
                    ...(called === undefined ? {} : { called }),
                    ...(noCandidates ? { noCandidates } : {}),
                    ...(attempts === 0 ? {} : { attempts }),
                    ...(callMessage === undefined ? {} : { callMessage }),
                });
            } else if (listed) {
                // The list already succeeded; report the call failure without
                // discarding what the server published.
                resolvePromise({ tools, ...(called === undefined ? {} : { called }), callError: error.message });
            } else {
                rejectPromise(error);
            }
        };

        const timer = setTimeout(() => {
            const step = listed ? 'tools/call' : 'tools/list';
            finish(new Error(`no ${step} response within ${PROBE_TIMEOUT_MS} ms${tail(stderr)}`));
        }, PROBE_TIMEOUT_MS);

        const callNext = (): void => {
            const name = candidates[nextCandidate];
            nextCandidate += 1;
            if (name === undefined) {
                finish(null);
                return;
            }
            attempts = nextCandidate;
            child.stdin?.write(
                `${JSON.stringify({
                    jsonrpc: '2.0',
                    id: 3,
                    method: 'tools/call',
                    params: { name, arguments: {} },
                })}\n`
            );
        };

        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk: string) => {
            stderr = `${stderr}${chunk}`.slice(-2_000);
        });
        child.once('error', (error) => finish(new Error(`cannot start the "mcp" script: ${error.message}`)));
        child.once('exit', (code) => {
            const step = listed ? 'tools/call' : 'tools/list';
            finish(new Error(`the "mcp" script exited (${String(code)}) before ${step}${tail(stderr)}`));
        });
        // A dying server takes its stdin with it, and the handshake's
        // follow-up writes then surface as EPIPE on this stream. Route the
        // error into `finish` instead of letting the unhandled event crash
        // the whole CLI — verify exists to check broken apps.
        child.stdin?.on('error', (error: Error) => {
            finish(new Error(`cannot write to the "mcp" script: ${error.message}${tail(stderr)}`));
        });

        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
            // The server may have died while this chunk was in flight; once
            // the handshake is settled, neither parse further nor write into
            // its dead stdin.
            if (settled) return;
            buffer += chunk;
            if (buffer.length > MAX_PROBE_BUFFER_CHARS) {
                finish(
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
                if (message.id === 1) {
                    if (message.error?.message !== undefined) {
                        finish(new Error(`initialize failed: ${message.error.message}`));
                        return;
                    }
                    // The peer accepted initialize; declare the session ready
                    // before asking for the tool list.
                    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
                    child.stdin?.write(
                        `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`
                    );
                    initialized = true;
                } else if (message.id === 2) {
                    if (message.error?.message !== undefined) {
                        finish(new Error(`tools/list failed: ${message.error.message}`));
                        return;
                    }
                    const result = message.result as { tools?: readonly ToolEntry[] } | undefined;
                    for (const tool of result?.tools ?? []) {
                        if (typeof tool.name === 'string') tools.push(tool.name);
                    }
                    listed = true;
                    if (!callFirst) {
                        finish(null);
                        return;
                    }
                    candidates = selectCandidates(result?.tools ?? []);
                    if (candidates.length === 0) {
                        noCandidates = true;
                        finish(null);
                        return;
                    }
                    callNext();
                } else if (message.id === 3) {
                    if (message.error?.message !== undefined) {
                        finish(new Error(`tools/call failed: ${message.error.message}`));
                        return;
                    }
                    const result = message.result as
                        | { isError?: unknown; content?: readonly { type?: unknown; text?: unknown }[] }
                        | undefined;
                    if (result?.isError === true) {
                        const text = result.content?.find((entry) => entry.type === 'text')?.text;
                        callMessage ??= typeof text === 'string' ? firstLine(text) : 'tool error';
                        callNext();
                        return;
                    }
                    called = candidates[nextCandidate - 1];
                    finish(null);
                    return;
                } else if (initialized === false && message.id === undefined && message.error?.message !== undefined) {
                    finish(new Error(message.error.message));
                    return;
                }
            }
        });

        child.stdin?.write(
            `${JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                    protocolVersion: '2024-11-05',
                    capabilities: {},
                    clientInfo: { name: 'ndigo-verify', version: '0.0.1' },
                },
            })}\n`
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
