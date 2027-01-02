/**
 * HTTP MCP probe for `ndigo verify`: boot the application's `start` script on
 * an ephemeral port, validate the unauthenticated 401 challenge when present,
 * then connect a real MCP client to check read-only `tools/list`, one
 * read-only `tools/call`, and `resources/list`/`resources/read`.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer as createNetServer, connect } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getErrorMessage } from '@ndigo/util';
import { appScriptCommand } from '../helpers/app-scripts.js';
import {
    firstLine,
    selectCandidates,
    type MCPProbeResult,
    type MCPProbeUIResource,
    type ToolEntry,
} from './_mcp-probe.js';
import { stopProcessTree } from './_process-tree.js';

/** Hint shown when an HTTP MCP route exists but the app has no `start` script. */
const START_HINT = 'add a "start" script that serves the application on PORT';

/** How long the start script may take to bind its port. */
const READY_TIMEOUT_MS = 15_000;

/** Per-request timeout for the HTTP probe. */
const REQUEST_TIMEOUT_MS = 15_000;

/** The Streamable HTTP Accept header both required content types. */
const ACCEPT = 'application/json, text/event-stream';

/** Credentials request used to acquire a session cookie before probing an authenticated endpoint. */
export interface MCPHTTPLoginOptions {
    /** Login route path relative to the booted application (for example `/auth/login`). */
    readonly path: string;
    /** HTTP method (default `POST`). */
    readonly method?: string;
    /** JSON request body sent to the login route. */
    readonly body?: unknown;
    /** Additional headers sent with the login request. */
    readonly headers?: Readonly<Record<string, string>>;
}

/** Options for {@link probeMcpHttpEndpoint}. */
export interface MCPHTTPProbeOptions {
    /** Endpoint path (default `/mcp`). */
    readonly path?: string;
    /** Additional request headers (cookie, bearer token, …) for authenticated calls. */
    readonly headers?: Readonly<Record<string, string>>;
    /** Login request that obtains session cookies before the probe runs. */
    readonly login?: MCPHTTPLoginOptions;
}

/** What the HTTP probe learned, plus the auth-challenge result. */
export interface MCPHTTPProbeResult extends MCPProbeResult {
    /** Whether an unauthenticated initialize was answered with `401`. */
    readonly authChallenge: boolean;
    /** The `WWW-Authenticate` header from the challenge, when present. */
    readonly wwwAuthenticate?: string;
    /** Listed tools whose descriptor does not declare `readOnlyHint: true`. */
    readonly notReadOnly?: readonly string[];
}

/**
 * Boots the app's `start` script on a free local port and probes its HTTP MCP
 * endpoint.
 *
 * @param dir - Application directory.
 * @param options - Endpoint path and optional auth headers.
 * @returns The tool/resource/call outcome and auth-challenge details.
 * @throws When the start script fails, the 401 challenge is malformed, or the
 *   HTTP MCP endpoint cannot complete the MCP client flow.
 */
export async function probeMcpHttpEndpoint(
    dir: string,
    options: MCPHTTPProbeOptions = {}
): Promise<MCPHTTPProbeResult> {
    const { argv, cwd, env } = appScriptCommand(dir, 'start', START_HINT);
    const command = argv[0];
    if (command === undefined) throw new Error('the "start" script resolves to an empty command');
    const port = await findFreePort();
    const child = spawn(command, argv.slice(1), {
        cwd,
        env: { ...env, PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
    });
    let stderr = '';
    let spawnError: Error | undefined;
    child.stdout?.resume();
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-2_000);
    });
    child.once('error', (error: Error) => {
        spawnError = error;
    });
    try {
        await waitForPort(
            port,
            child,
            () => spawnError,
            () => stderr
        );
        const base = `http://127.0.0.1:${port}`;
        const path = normalizePath(options.path ?? '/mcp');
        const headers =
            options.login === undefined
                ? (options.headers ?? {})
                : await acquireLoginHeaders(base, options.login, options.headers ?? {});
        return await probeEndpoint(`${base}${path}`, headers);
    } catch (error) {
        throw new Error(`${getErrorMessage(error)}${tail(stderr)}`, { cause: error });
    } finally {
        await stopProcessTree(child);
    }
}

async function acquireLoginHeaders(
    base: string,
    login: MCPHTTPLoginOptions,
    headers: Readonly<Record<string, string>>
): Promise<Record<string, string>> {
    const path = normalizePath(login.path);
    const response = await fetch(`${base}${path}`, {
        method: login.method ?? 'POST',
        headers: {
            accept: 'application/json',
            ...(login.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...login.headers,
        },
        ...(login.body === undefined ? {} : { body: JSON.stringify(login.body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const cookies = response.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0]?.trim() ?? '')
        .filter((pair) => /^[^=]+=/u.test(pair));
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP MCP login failed (${response.status}) at ${path}`);
    }
    await response.body?.cancel();
    if (cookies.length === 0) {
        throw new Error(`HTTP MCP login at ${path} succeeded without setting a session cookie`);
    }
    const merged: Record<string, string> = {};
    let existingCookie: string | undefined;
    for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() === 'cookie') existingCookie = value;
        else merged[name] = value;
    }
    const sessionCookie = cookies.join('; ');
    merged['Cookie'] = existingCookie === undefined ? sessionCookie : `${existingCookie}; ${sessionCookie}`;
    return merged;
}

async function findFreePort(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
        const server = createNetServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            if (address === null || typeof address === 'string') {
                server.close();
                reject(new Error('could not allocate a local TCP port'));
                return;
            }
            const { port } = address;
            server.close((error) => {
                if (error === null || error === undefined) resolve(port);
                else reject(error);
            });
        });
    });
}

async function waitForPort(
    port: number,
    child: ChildProcess,
    spawnError: () => Error | undefined,
    stderr: () => string
): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const failed = spawnError();
        if (failed !== undefined) throw new Error(`cannot start the "start" script: ${failed.message}`);
        if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(
                `the "start" script exited (${String(child.exitCode ?? child.signalCode)}) before listening on port ${port}${tail(stderr())}`
            );
        }
        // oxlint-disable-next-line no-await-in-loop -- poll the start script's port until it binds
        if (await canConnect(port)) return;
        // oxlint-disable-next-line no-await-in-loop -- poll the start script's port until it binds
        await delay(50);
    }
    throw new Error(`the "start" script did not listen on port ${port} within ${READY_TIMEOUT_MS} ms${tail(stderr())}`);
}

function canConnect(port: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        const socket = connect({ host: '127.0.0.1', port });
        let settled = false;
        const finish = (connected: boolean): void => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(connected);
        };
        socket.setTimeout(250, () => finish(false));
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

async function probeEndpoint(url: string, headers: Readonly<Record<string, string>>): Promise<MCPHTTPProbeResult> {
    const challenge = await checkChallenge(url);
    if (challenge.status === 401 && Object.keys(headers).length === 0) {
        const www = challenge.wwwAuthenticate === undefined ? 'omitted' : challenge.wwwAuthenticate;
        throw new Error(
            `HTTP MCP endpoint requires authentication (401 challenge; WWW-Authenticate: ${www}); ` +
                'pass a session header in NDIGO_MCP_HTTP_HEADERS as a JSON object, or set ' +
                'NDIGO_MCP_HTTP_LOGIN to a JSON login request (for example ' +
                '{"path":"/auth/login","body":{"username":"observer","password":"demo"}}) ' +
                'so verify logs in and sends the session cookie'
        );
    }
    const client = new Client({ name: 'ndigo-verify', version: '0.0.1' });
    const transport = new StreamableHTTPClientTransport(
        new URL(url),
        Object.keys(headers).length === 0 ? undefined : { requestInit: { headers } }
    );
    try {
        await client.connect(transport);
        return await collect(client, challenge);
    } finally {
        await Promise.allSettled([client.close(), transport.close()]);
    }
}

interface ChallengeResult {
    readonly status: number;
    readonly wwwAuthenticate?: string;
}

async function checkChallenge(url: string): Promise<ChallengeResult> {
    const response = await fetch(url, {
        method: 'POST',
        headers: { Accept: ACCEPT, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
                protocolVersion: '2024-11-05',
                capabilities: {},
                clientInfo: { name: 'ndigo-verify', version: '0.0.1' },
            },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401) {
        const contentType = response.headers.get('content-type') ?? '';
        const text = await response.text();
        let body: unknown;
        try {
            body = JSON.parse(text) as unknown;
        } catch {
            body = undefined;
        }
        if (
            !contentType.toLowerCase().includes('application/problem+json') ||
            !isRecord(body) ||
            body['type'] !== 'urn:ndigo:unauthorized' ||
            body['status'] !== 401
        ) {
            throw new Error(
                `HTTP MCP 401 challenge must be an application/problem+json urn:ndigo:unauthorized document (got ${contentType || 'no content type'})`
            );
        }
        const www = response.headers.get('www-authenticate');
        return { status: 401, ...(www === null ? {} : { wwwAuthenticate: www }) };
    }
    await response.body?.cancel();
    if (response.ok) return { status: response.status };
    throw new Error(`HTTP MCP unauthenticated initialize probe returned ${response.status}`);
}

async function collect(client: Client, challenge: ChallengeResult): Promise<MCPHTTPProbeResult> {
    const list = await client.listTools();
    const entries: ToolEntry[] = list.tools.map((tool) => {
        const resourceUri = uiResourceUriOf(tool._meta);
        return {
            name: tool.name,
            ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
            inputSchema: tool.inputSchema,
            ...(resourceUri === undefined ? {} : { _meta: { ui: { resourceUri } } }),
        };
    });
    const tools: string[] = [];
    const notReadOnly: string[] = [];
    const uiLinks: Array<{ tool: string; resourceUri: string }> = [];
    for (const entry of entries) {
        if (typeof entry.name !== 'string') continue;
        tools.push(entry.name);
        if (entry.annotations?.readOnlyHint !== true) notReadOnly.push(entry.name);
        const resourceUri = entry._meta?.ui?.resourceUri;
        if (typeof resourceUri === 'string') uiLinks.push({ tool: entry.name, resourceUri });
    }

    const resources = await probeResources(client, uiLinks);
    const call = await probeCall(client, entries);
    return {
        tools,
        ...(notReadOnly.length === 0 ? {} : { notReadOnly }),
        ...(uiLinks.length === 0 ? {} : { uiLinks }),
        ...(resources.uiResources.length === 0 ? {} : { uiResources: resources.uiResources }),
        ...(resources.resourcesError === undefined ? {} : { resourcesError: resources.resourcesError }),
        authChallenge: challenge.status === 401,
        ...(challenge.wwwAuthenticate === undefined ? {} : { wwwAuthenticate: challenge.wwwAuthenticate }),
        ...call,
    };
}

function uiResourceUriOf(meta: Record<string, unknown> | undefined): string | undefined {
    const ui = meta?.['ui'];
    if (typeof ui !== 'object' || ui === null || !('resourceUri' in ui)) return undefined;
    return typeof ui.resourceUri === 'string' ? ui.resourceUri : undefined;
}

async function probeResources(
    client: Client,
    uiLinks: readonly { tool: string; resourceUri: string }[]
): Promise<{ uiResources: MCPProbeUIResource[]; resourcesError?: string }> {
    const uniqueUris = [...new Set(uiLinks.map((link) => link.resourceUri))];
    try {
        const listed = await client.listResources();
        const listedByUri = new Map<string, string | undefined>();
        for (const resource of listed.resources) {
            listedByUri.set(resource.uri, resource.mimeType);
        }
        const results: MCPProbeUIResource[] = [];
        for (const uri of uniqueUris) {
            const result: {
                uri: string;
                listed: boolean;
                listedMimeType?: string;
                readMimeType?: string;
                error?: string;
            } = { uri, listed: listedByUri.has(uri) };
            if (listedByUri.has(uri)) {
                const listedMimeType = listedByUri.get(uri);
                if (listedMimeType !== undefined) result.listedMimeType = listedMimeType;
            }
            try {
                // oxlint-disable-next-line no-await-in-loop -- sequential resource read per linked UI resource
                const read = await client.readResource({ uri });
                const content = read.contents.find((entry) => entry.uri === uri) ?? read.contents[0];
                if (content === undefined) {
                    result.error = 'resources/read returned no content';
                } else if (content.mimeType === undefined) {
                    result.error = 'resources/read content had no mimeType';
                } else {
                    result.readMimeType = content.mimeType;
                }
            } catch (error) {
                result.error = `resources/read failed: ${getErrorMessage(error)}`;
            }
            results.push(result);
        }
        return { uiResources: results };
    } catch (error) {
        return { uiResources: [], resourcesError: `resources/list failed: ${getErrorMessage(error)}` };
    }
}

async function probeCall(client: Client, entries: readonly ToolEntry[]): Promise<Partial<MCPProbeResult>> {
    const candidates = selectCandidates(entries);
    if (candidates.length === 0) return { noCandidates: true };
    let attempts = 0;
    let callMessage: string | undefined;
    for (const name of candidates) {
        attempts += 1;
        try {
            // oxlint-disable-next-line no-await-in-loop -- sequential tool call per read-only candidate
            const result = await client.callTool({ name, arguments: {} });
            if (result.isError === true) {
                const text = firstErrorText(result);
                callMessage ??= text === undefined ? 'tool error' : firstLine(text);
                continue;
            }
            return { called: name, attempts };
        } catch (error) {
            return { attempts, callError: `tools/call failed: ${getErrorMessage(error)}` };
        }
    }
    return {
        attempts,
        ...(callMessage === undefined ? {} : { callMessage }),
    };
}

function firstErrorText(result: unknown): string | undefined {
    if (!isRecord(result) || !Array.isArray(result['content'])) return undefined;
    for (const entry of result['content']) {
        if (isRecord(entry) && entry['type'] === 'text' && typeof entry['text'] === 'string') {
            return entry['text'];
        }
    }
    return undefined;
}

function normalizePath(path: string): string {
    const trimmed = path.trim();
    if (trimmed === '') return '/mcp';
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return withSlash.length > 1 ? withSlash.replace(/\/+$/u, '') : withSlash;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tail(stderr: string): string {
    const trimmed = stderr.trim();
    if (trimmed === '') return '';
    const lines = trimmed.split('\n').slice(-5).join('\n');
    return ` — stderr:\n${lines}`;
}
