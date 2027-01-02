// @vitest-environment node
/**
 * `ndigo verify`: check selection, the JSON report, exit codes, and the
 * actionable failures for a broken MCP or OpenAPI surface.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { kill } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/** The compiled bin — the nx lane runs build:lib before test. */
const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'run.js');

const dirs: string[] = [];

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface FixtureOptions {
    readonly tool?: string;
    readonly openapi?: boolean;
    readonly mcp?: boolean;
    readonly test?: boolean;
    readonly exitsAfterInitialize?: boolean;
    readonly floodsStdout?: boolean;
    readonly callIsError?: boolean;
    readonly callError?: boolean;
    /** Publish the tool without the read-only annotation. */
    readonly noReadOnlyTool?: boolean;
    /** Publish a read-only no-input tool after one that takes input. */
    readonly readOnlySecond?: boolean;
    /** Add a mutating (not read-only) tool to the manifest, hidden from tools/list. */
    readonly mutatingTool?: boolean;
    /** Make the openapi script throw a schema-projection stack. */
    readonly openapiError?: boolean;
    /** Link lookup_order to an MCP Apps UI resource in the manifest and tools/list. */
    readonly ui?: boolean;
    /** Manifest toolUi override (`false` omits it). */
    readonly manifestUi?: string | false;
    /** tools/list `_meta.ui.resourceUri` override (`false` omits it). */
    readonly toolUi?: string | false;
    /** resources/list entries; defaults to the linked toolUi with the app MIME type. */
    readonly resources?: readonly { readonly uri: string; readonly mimeType?: string }[];
    /** resources/read mimeType override. */
    readonly readMimeType?: string;
    /** resources/read error message instead of a content block. */
    readonly readError?: string;
    /** Serve the Streamable HTTP MCP route in a start script. */
    readonly http?: boolean;
    /** Add the `/mcp` methodless mapping without a start script. */
    readonly httpStart?: boolean;
    /** Require `Cookie: session=ok` on the HTTP MCP route. */
    readonly httpAuth?: boolean;
    /** Serve `POST /auth/login` for observer/demo and set session cookies. */
    readonly httpLogin?: boolean;
    /** Whether the fixture login route sets cookies (default true). */
    readonly httpLoginCookie?: boolean;
    /** Answer HTTP JSON-RPC with application/json instead of SSE. */
    readonly httpJson?: boolean;
    /** HTTP MCP route path (default `/mcp`). */
    readonly httpPath?: string;
}

/** The manifest the fixture's inspect script prints. */
const FIXTURE_MANIFEST = {
    version: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: { name: 'verify-fixture', profiles: [] },
    routes: [{ name: 'lookup', path: '/orders/{id}' }],
    mappings: [
        {
            pattern: '/orders/:id',
            httpMethods: ['GET'],
            tool: 'lookup_order',
            toolReadOnly: true,
            handler: { class: 'OrdersController', method: 'lookup' },
        },
    ],
    config: [],
};

function createApp(options: FixtureOptions = {}): string {
    const dir = mkdtempSync(join(tmpdir(), 'ndigo-verify-'));
    dirs.push(dir);
    const tool = options.tool ?? 'lookup_order';
    const linkedToolUi =
        options.ui === true
            ? options.toolUi === undefined
                ? 'ui://orders'
                : options.toolUi
            : options.toolUi === false
              ? false
              : options.toolUi;
    const uiMeta =
        typeof linkedToolUi === 'string' ? `, _meta: { ui: { resourceUri: ${JSON.stringify(linkedToolUi)} } }` : '';
    const toolEntry = (name: string, rest: string, schema = "{ type: 'object' }"): string =>
        `{ name: ${JSON.stringify(name)}, inputSchema: ${schema}${rest}${name === tool ? uiMeta : ''} }`;
    const tools =
        options.readOnlySecond === true
            ? `[${toolEntry(tool, ', annotations: { readOnlyHint: true }', "{ type: 'object', properties: { id: { type: 'string' } } }")}, ${toolEntry('list_orders', ', annotations: { readOnlyHint: true }')}]`
            : options.noReadOnlyTool === true
              ? `[${toolEntry(tool, '')}]`
              : `[${toolEntry(tool, ', annotations: { readOnlyHint: true }')}]`;
    const resources =
        options.resources !== undefined
            ? options.resources.map((resource) => ({ name: 'Fixture resource', ...resource }))
            : typeof linkedToolUi === 'string'
              ? [{ uri: linkedToolUi, name: 'Orders', mimeType: 'text/html;profile=mcp-app' }]
              : [];
    const httpPath = options.httpPath ?? '/mcp';
    const scripts: Record<string, string> = {
        inspect: 'node inspect.mjs',
        typecheck: 'node ok.mjs',
    };
    if (options.mcp !== false) scripts['mcp'] = 'node mcp.mjs';
    if (options.openapi !== false) scripts['openapi'] = 'node openapi.mjs';
    if (options.test === true) scripts['test'] = 'node ok.mjs';
    if (options.http === true && options.httpStart !== false) scripts['start'] = 'node server.mjs';
    writeFileSync(
        join(dir, 'package.json'),
        `${JSON.stringify({ name: 'verify-fixture', private: true, type: 'module', scripts }, null, 2)}\n`
    );
    const manifestToolUi =
        options.manifestUi !== undefined ? options.manifestUi : options.ui === true ? 'ui://orders' : false;
    const baseMapping = {
        ...FIXTURE_MANIFEST.mappings[0],
        ...(manifestToolUi === false ? {} : { toolUi: manifestToolUi }),
    };
    const manifestMappings = [
        baseMapping,
        ...(options.readOnlySecond === true
            ? [
                  {
                      pattern: '/orders',
                      httpMethods: ['GET'],
                      tool: 'list_orders',
                      toolReadOnly: true,
                      handler: { class: 'OrdersController', method: 'list' },
                  },
              ]
            : []),
        ...(options.mutatingTool === true
            ? [
                  {
                      pattern: '/notes',
                      httpMethods: ['POST'],
                      tool: 'append_note',
                      handler: { class: 'NotesController', method: 'append' },
                  },
              ]
            : []),
        ...(options.http === true
            ? [{ pattern: httpPath, handler: { class: 'MCPHTTPController', method: 'mcp' } }]
            : []),
    ];
    const manifest = { ...FIXTURE_MANIFEST, mappings: manifestMappings };
    writeFileSync(join(dir, 'inspect.mjs'), `process.stdout.write(${JSON.stringify(JSON.stringify(manifest))});\n`);
    const openapi =
        options.readOnlySecond === true
            ? {
                  openapi: '3.1.0',
                  paths: {
                      '/orders/{id}': { get: { operationId: 'getOrder' } },
                      '/orders': { get: { operationId: 'listOrders' } },
                  },
              }
            : { openapi: '3.1.0', paths: { '/orders/{id}': { get: { operationId: 'getOrder' } } } };
    if (options.openapiError === true) {
        writeFileSync(
            join(dir, 'openapi.mjs'),
            "throw new Error('OpenAPI schema projection failed for POST /api/echo (APIController.echo), request body schema: Transforms cannot be represented in JSON Schema');\n"
        );
    } else {
        writeFileSync(join(dir, 'openapi.mjs'), `process.stdout.write(${JSON.stringify(JSON.stringify(openapi))});\n`);
    }
    writeFileSync(
        join(dir, 'mcp.mjs'),
        `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
rl.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
        send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } } });
    } else if (message.method === 'tools/list') {
        send({ jsonrpc: '2.0', id: message.id, result: { tools: ${tools} } });
    } else if (message.method === 'tools/call' && ${String(options.callError === true)}) {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'handler exploded' } });
    } else if (message.method === 'tools/call') {
        send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: '${options.callIsError === true ? 'handler exploded' : 'ok'}' }], isError: ${String(options.callIsError === true)} } });
    } else if (message.method === 'resources/list') {
        send({ jsonrpc: '2.0', id: message.id, result: { resources: ${JSON.stringify(resources)} } });
    } else if (message.method === 'resources/read') {
        ${
            options.readError === undefined
                ? `send({ jsonrpc: '2.0', id: message.id, result: { contents: [{ uri: message.params.uri, mimeType: ${JSON.stringify(options.readMimeType ?? 'text/html;profile=mcp-app')}, text: '<main></main>' }] } });`
                : `send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: ${JSON.stringify(options.readError)} } });`
        }
    }
});
`
    );

    if (options.http === true && options.httpStart !== false) {
        writeFileSync(
            join(dir, 'server.mjs'),
            `
import { createServer } from 'node:http';
const port = Number(process.env.PORT);
const authRequired = ${String(options.httpAuth === true)};
const loginEnabled = ${String(options.httpLogin === true)};
const loginSetsCookie = ${String(options.httpLoginCookie !== false)};
const jsonResponses = ${String(options.httpJson === true)};
const tools = ${tools};
const resources = ${JSON.stringify(resources)};
const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
        res.writeHead(405, { Allow: 'POST, DELETE' });
        res.end();
        return;
    }
    if (req.method === 'DELETE') {
        res.writeHead(200);
        res.end();
        return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (loginEnabled && req.method === 'POST' && req.url === '/auth/login') {
        let credentials = null;
        try {
            credentials = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {}
        if (!credentials || credentials.username !== 'observer' || credentials.password !== 'demo') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
        }
        res.writeHead(200, {
            'content-type': 'application/json',
            ...(loginSetsCookie ? { 'set-cookie': ['session=ok; Path=/; HttpOnly', 'theme=dark; Path=/'] } : {}),
        });
        res.end(JSON.stringify({ name: 'observer' }));
        return;
    }
    const cookies = String(req.headers.cookie ?? '')
        .split(';')
        .map((part) => part.trim());
    if (authRequired && !cookies.includes('session=ok')) {
        res.writeHead(401, { 'content-type': 'application/problem+json', 'www-authenticate': 'Cookie' });
        res.end(JSON.stringify({ type: 'urn:ndigo:unauthorized', title: 'Unauthorized', status: 401, error: 'Unauthorized' }));
        return;
    }
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (message.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
    }
    const sendResult = (result) => {
        if (jsonResponses) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
        } else {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end('event: message\\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n\\n');
        }
    };
    const sendError = (code, text) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code, message: text } }));
    };
    if (message.method === 'initialize') {
        sendResult({ protocolVersion: '2024-11-05', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'fixture', version: '1' } });
    } else if (message.method === 'tools/list') {
        sendResult({ tools });
    } else if (message.method === 'tools/call') {
        if (${String(options.callError === true)}) {
            sendError(-32000, 'handler exploded');
        } else {
            sendResult({ content: [{ type: 'text', text: ${JSON.stringify(options.callIsError === true ? 'handler exploded' : 'ok')} }], isError: ${String(options.callIsError === true)} });
        }
    } else if (message.method === 'resources/list') {
        sendResult({ resources });
    } else if (message.method === 'resources/read') {
        ${
            options.readError === undefined
                ? `sendResult({ contents: [{ uri: message.params.uri, mimeType: ${JSON.stringify(options.readMimeType ?? 'text/html;profile=mcp-app')}, text: '<main></main>' }] });`
                : `sendError(-32000, ${JSON.stringify(options.readError)});`
        }
    } else {
        sendError(-32601, 'Method not found');
    }
});
server.listen(port, '127.0.0.1');
`
        );
    }
    if (options.exitsAfterInitialize === true) {
        // Answers initialize, then dies immediately: the "server boots,
        // answers, crashes" input `ndigo verify` must survive (issue #730).
        writeFileSync(
            join(dir, 'mcp.mjs'),
            `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
rl.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
        send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } } });
        process.exit(0);
    }
});
`
        );
    }
    if (options.floodsStdout === true) {
        // Streams one unterminated line forever: the probe must cap its
        // buffer instead of growing it without bound until the timeout.
        writeFileSync(join(dir, 'mcp.mjs'), `setInterval(() => process.stdout.write('x'.repeat(8192)), 1);\n`);
    }
    writeFileSync(join(dir, 'ok.mjs'), 'process.exit(0);\n');
    mkdirSync(join(dir, 'logs'));
    return dir;
}

interface Result {
    readonly code: number;
    readonly out: string;
    readonly err: string;
}

function runCli(args: string[], env?: NodeJS.ProcessEnv): Promise<Result> {
    const proc = spawn(process.execPath, [BIN, ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    });
    const out: string[] = [];
    const err: string[] = [];
    if (proc.stdout !== null) {
        void (async () => {
            for await (const chunk of proc.stdout) out.push(String(chunk));
        })().catch(() => undefined);
    }
    if (proc.stderr !== null) {
        void (async () => {
            for await (const chunk of proc.stderr) err.push(String(chunk));
        })().catch(() => undefined);
    }
    return new Promise<number>((resolveCode) => {
        proc.once('close', resolveCode);
    }).then((code) => ({ code, out: out.join(''), err: err.join('') }));
}

interface Document {
    readonly ok: boolean;
    readonly capability?: string;
    readonly checks: { id: string; status: string; message?: string }[];
    readonly summary: { pass: number; fail: number; skip: number };
}

describe('ndigo verify', () => {
    it('runs the catalog checks and reports green', async () => {
        const dir = createApp();
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.ok).toBe(true);
        expect(report.capability).toBe('agent-surface');
        expect(report.checks.map((check) => check.id)).toEqual([
            'doctor',
            'route-parity:*',
            'mcp-stdio:tools/list',
            'mcp-stdio:tools/call',
            'mcp-http:*',
        ]);
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/call')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('called lookup_order'),
        });
        expect(report.summary).toEqual({ pass: 4, fail: 0, skip: 1 });
    });

    it('picks the read-only no-input tool for the cold-start call', async () => {
        const dir = createApp({ readOnlySecond: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/call')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('called list_orders'),
        });
    });

    it('tries every read-only tool before failing the cold-start call', async () => {
        // Both tools answer with a tool error: the check reports how many it
        // tried and the first error text.
        const dir = createApp({ readOnlySecond: true, callIsError: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/call')).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('no read-only tool answered an empty call (tried 2): handler exploded'),
        });
    });

    it('fails the cold-start call when no read-only tool is published', async () => {
        const dir = createApp({ noReadOnlyTool: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/call')).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('publishes no read-only tool'),
        });
    });

    it('fails the call check when the handler returns a JSON-RPC error', async () => {
        const dir = createApp({ callError: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/call')).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('tools/call failed: handler exploded'),
        });
    });

    it('fails parity when tools/list and the manifest disagree', async () => {
        const dir = createApp({ tool: 'other_tool' });
        const result = await runCli(['verify', '--capability', 'agent-surface', dir]);
        expect(result.code).toBe(1);
        expect(result.out).toContain("tool 'lookup_order' is missing from tools/list");
        expect(result.out).toContain("tool 'other_tool' has no @toolMapping in the manifest");
    });

    it('verifies linked MCP Apps UI resources are listed and served with the app MIME type', async () => {
        const dir = createApp({ ui: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('1 UI resource(s) checked'),
        });
    });

    it('verifies a public HTTP MCP endpoint, tools/list, call, and UI resources', async () => {
        const dir = createApp({ http: true, ui: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-http:*')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('public route; 1 tools; called lookup_order; 1 UI resource(s) checked'),
        });
    });

    it('checks the HTTP 401 challenge and authenticated tools with NDIGO_MCP_HTTP_HEADERS', async () => {
        const dir = createApp({ http: true, httpAuth: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir], {
            NDIGO_MCP_HTTP_HEADERS: JSON.stringify({ Cookie: 'session=ok' }),
        });
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-http:*')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('401 challenge checked (Cookie); 1 tools; called lookup_order'),
        });
    });

    it('logs in with NDIGO_MCP_HTTP_LOGIN and sends the session cookie', async () => {
        const dir = createApp({ http: true, httpAuth: true, httpLogin: true });
        const result = await runCli(['verify', '--full', '--json', dir], {
            NDIGO_MCP_HTTP_LOGIN: JSON.stringify({
                path: '/auth/login',
                body: { username: 'observer', password: 'demo' },
            }),
        });
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-http:*')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('401 challenge checked (Cookie); 1 tools; called lookup_order'),
        });
    });

    it('fails the HTTP check without credentials and explains how to pass headers', async () => {
        const dir = createApp({ http: true, httpAuth: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        const check = report.checks.find((entry) => entry.id === 'mcp-http:*');
        expect(check).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('HTTP MCP endpoint requires authentication'),
        });
        expect(check?.message).toContain('NDIGO_MCP_HTTP_HEADERS');
        expect(check?.message).toContain('NDIGO_MCP_HTTP_LOGIN');
        expect(check?.message).toContain('WWW-Authenticate: Cookie');
    });

    it('reports login failures and invalid NDIGO_MCP_HTTP_LOGIN configuration', async () => {
        const dir = createApp({ http: true, httpAuth: true, httpLogin: true });
        const wrong = await runCli(['verify', '--capability', 'agent-surface', '--json', dir], {
            NDIGO_MCP_HTTP_LOGIN: JSON.stringify({
                path: '/auth/login',
                body: { username: 'observer', password: 'wrong' },
            }),
        });
        expect(wrong.code).toBe(1);
        const wrongCheck = (JSON.parse(wrong.out) as Document).checks.find((entry) => entry.id === 'mcp-http:*');
        expect(wrongCheck?.message).toContain('HTTP MCP login failed (401) at /auth/login');

        const noCookieDir = createApp({ http: true, httpAuth: true, httpLogin: true, httpLoginCookie: false });
        const noCookie = await runCli(['verify', '--capability', 'agent-surface', '--json', noCookieDir], {
            NDIGO_MCP_HTTP_LOGIN: JSON.stringify({
                path: '/auth/login',
                body: { username: 'observer', password: 'demo' },
            }),
        });
        expect(noCookie.code).toBe(1);
        const noCookieCheck = (JSON.parse(noCookie.out) as Document).checks.find((entry) => entry.id === 'mcp-http:*');
        expect(noCookieCheck?.message).toContain(
            'HTTP MCP login at /auth/login succeeded without setting a session cookie'
        );

        const invalid = await runCli(['verify', '--capability', 'agent-surface', '--json', dir], {
            NDIGO_MCP_HTTP_LOGIN: '{bad',
        });
        expect(invalid.code).toBe(1);
        const invalidCheck = (JSON.parse(invalid.out) as Document).checks.find((entry) => entry.id === 'mcp-http:*');
        expect(invalidCheck?.message).toBe('NDIGO_MCP_HTTP_LOGIN is not valid JSON');
    });

    it('supports JSON responses and a custom HTTP MCP path', async () => {
        const dir = createApp({ http: true, httpJson: true, httpPath: '/api/mcp' });
        const hidden = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        const hiddenReport = JSON.parse(hidden.out) as Document;
        expect(hiddenReport.checks.find((check) => check.id === 'mcp-http:*')).toMatchObject({
            status: 'skip',
            message: expect.stringContaining("no methodless '/mcp' mapping"),
        });

        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir], {
            NDIGO_MCP_HTTP_PATH: '/api/mcp',
        });
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-http:*')).toMatchObject({ status: 'pass' });
    });

    it('fails the HTTP check when a listed tool is not read-only or a UI resource is missing', async () => {
        const notReadOnly = createApp({ http: true, noReadOnlyTool: true });
        const readOnlyResult = await runCli(['verify', '--capability', 'agent-surface', '--json', notReadOnly]);
        expect(readOnlyResult.code).toBe(1);
        const readOnlyReport = JSON.parse(readOnlyResult.out) as Document;
        expect(readOnlyReport.checks.find((check) => check.id === 'mcp-http:*')?.message).toContain(
            "HTTP MCP tool 'lookup_order' is not annotated readOnlyHint"
        );

        const missingUi = createApp({ http: true, ui: true, resources: [] });
        const uiResult = await runCli(['verify', '--capability', 'agent-surface', '--json', missingUi]);
        expect(uiResult.code).toBe(1);
        const uiReport = JSON.parse(uiResult.out) as Document;
        expect(uiReport.checks.find((check) => check.id === 'mcp-http:*')?.message).toContain(
            "UI resource 'ui://orders' is missing from resources/list"
        );
    });

    it('fails the HTTP check when the read-only call errors or invalid headers are given', async () => {
        const callError = createApp({ http: true, callIsError: true });
        const callResult = await runCli(['verify', '--capability', 'agent-surface', '--json', callError]);
        expect(callResult.code).toBe(1);
        const callReport = JSON.parse(callResult.out) as Document;
        expect(callReport.checks.find((check) => check.id === 'mcp-http:*')?.message).toContain(
            'no read-only tool answered an empty call over HTTP (tried 1): handler exploded'
        );

        const badHeaders = createApp({ http: true });
        const headerResult = await runCli(['verify', '--capability', 'agent-surface', '--json', badHeaders], {
            NDIGO_MCP_HTTP_HEADERS: '{bad',
        });
        expect(headerResult.code).toBe(1);
        const headerReport = JSON.parse(headerResult.out) as Document;
        expect(headerReport.checks.find((check) => check.id === 'mcp-http:*')?.message).toContain(
            'NDIGO_MCP_HTTP_HEADERS is not valid JSON'
        );
    });

    it('fails the HTTP check when a route is present but the start script is missing', async () => {
        const dir = createApp({ http: true, httpStart: false });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-http:*')).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('no "start" script'),
        });
    });

    it('fails parity when a linked UI resource is missing from resources/list', async () => {
        const dir = createApp({ ui: true, resources: [] });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')?.message).toContain(
            "UI resource 'ui://orders' is missing from resources/list"
        );
    });

    it('fails parity when a linked UI resource is served with the wrong MIME type', async () => {
        const dir = createApp({ ui: true, readMimeType: 'text/plain' });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')?.message).toContain(
            "UI resource 'ui://orders' is served as 'text/plain' instead of 'text/html;profile=mcp-app'"
        );
    });

    it('fails parity when a linked UI resource errors on resources/read', async () => {
        const dir = createApp({ ui: true, readError: 'missing document' });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')?.message).toContain(
            "UI resource 'ui://orders' is not served: resources/read failed: missing document"
        );
    });

    it('fails parity when manifest toolUi and tools/list links disagree', async () => {
        const dir = createApp({ ui: true, manifestUi: 'ui://manifest-orders', toolUi: 'ui://catalogue' });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')?.message).toContain(
            "tool 'lookup_order' links UI resource 'ui://catalogue' in tools/list but the manifest declares 'ui://manifest-orders'"
        );
    });

    it('fails parity when a tool UI link is missing from the manifest or tools/list', async () => {
        const omittedManifest = createApp({ ui: true, manifestUi: false });
        const manifestResult = await runCli(['verify', '--capability', 'agent-surface', '--json', omittedManifest]);
        expect(manifestResult.code).toBe(1);
        expect(
            JSON.parse(manifestResult.out).checks.find((check: { id: string }) => check.id === 'route-parity:*').message
        ).toContain("tool 'lookup_order' links UI resource 'ui://orders' in tools/list but the manifest has no toolUi");

        const omittedTool = createApp({ ui: true, toolUi: false });
        const toolResult = await runCli(['verify', '--capability', 'agent-surface', '--json', omittedTool]);
        expect(toolResult.code).toBe(1);
        expect(
            JSON.parse(toolResult.out).checks.find((check: { id: string }) => check.id === 'route-parity:*').message
        ).toContain("tool 'lookup_order' is missing its UI resource 'ui://orders' in tools/list");
    });

    it('tolerates a mutating tool hidden by the read-only default', async () => {
        const dir = createApp({ mutatingTool: true, openapi: false });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')).toMatchObject({
            status: 'pass',
            message: expect.stringContaining('1 mutating tool(s) hidden by the read-only default'),
        });
    });

    it('fails the MCP check when a named capability declares it but the script is absent', async () => {
        const dir = createApp({ mcp: false });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/list')).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('no "mcp" script'),
        });
    });

    it('runs every lane with --full even when the capability declares none', async () => {
        const dir = createApp({ test: false });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--full', '--json', dir]);
        expect(result.code).toBe(0);
        const report = JSON.parse(result.out) as Document;
        // `--full` means every lane: typecheck runs alongside test and lint,
        // even though agent-surface itself declares no typecheck.
        expect(report.checks.find((check) => check.id === 'typecheck')?.status).toBe('pass');
        // The fixture declares neither test nor lint, so both stay skips.
        expect(report.checks.find((check) => check.id === 'test')?.status).toBe('skip');
        const lint = report.checks.find((check) => check.id === 'lint');
        expect(lint?.status).toBe('skip');
        expect(report.summary.skip).toBeGreaterThanOrEqual(1);
    });

    it('prints the human report with pass and skip marks', async () => {
        const dir = createApp({ test: false });
        const result = await runCli(['verify', '--full', dir]);
        expect(result.code).toBe(0);
        expect(result.out).toContain('verify all capabilities');
        expect(result.out).toContain('✓ doctor');
        expect(result.out).toContain('- lint');
        expect(result.out).toContain('passed');
    });

    it('keeps the app manifest untouched', async () => {
        const dir = createApp();
        const before = readFileSync(join(dir, 'package.json'), 'utf8');
        await runCli(['verify', dir]);
        expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
    });

    it('fails cleanly when the mcp script exits right after initialize', async () => {
        const dir = createApp({ exitsAfterInitialize: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        // A crashed server is a failed check, never a crashed CLI: the report
        // still parses and the remaining checks still ran (issue #730).
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/list')?.status).toBe('fail');
        expect(result.err).not.toContain('Unhandled');
    });

    it('keeps the report complete when a declared script is malformed', async () => {
        const dir = createApp();
        const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
            scripts: Record<string, string>;
        };
        manifest.scripts.inspect = 'node inspect.mjs\nnode other.mjs';
        writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')).toMatchObject({
            status: 'fail',
            message: expect.stringContaining('spans multiple lines'),
        });
        // One malformed script must not discard the checks around it.
        expect(report.checks.find((check) => check.id === 'doctor')?.status).toBe('pass');
        expect(report.checks.find((check) => check.id === 'mcp-stdio:tools/list')?.status).toBe('pass');
    });

    it('shows the child script first error line rather than its stack tail in --full', async () => {
        const dir = createApp({ openapiError: true });
        const human = await runCli(['verify', '--full', dir]);
        expect(human.code).toBe(1);
        expect(human.out).toContain(
            '"openapi" exited 1: Error: OpenAPI schema projection failed for POST /api/echo (APIController.echo)'
        );
        expect(human.out).not.toContain('    at ');
        const json = await runCli(['verify', '--full', '--json', dir]);
        expect(json.code).toBe(1);
        const report = JSON.parse(json.out) as Document;
        const parity = report.checks.find((check) => check.id === 'route-parity:*');
        expect(parity).toMatchObject({
            status: 'fail',
            message: expect.stringContaining(
                '"openapi" exited 1: Error: OpenAPI schema projection failed for POST /api/echo'
            ),
        });
        expect(parity?.message).not.toContain('    at ');
    });

    it('caps the probe buffer when the mcp script floods stdout', async () => {
        const dir = createApp({ floodsStdout: true });
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(1);
        const report = JSON.parse(result.out) as Document;
        expect(report.checks.find((check) => check.id === 'route-parity:*')?.message).toContain('more than');
    });

    it('runs the "mcp" script in the app directory with the invoking environment', async () => {
        // The probe inherits cwd and env: an app's configured database is whatever
        // its own env/config selects (ndigo verify does not isolate it).
        const dir = createApp();
        writeFileSync(
            join(dir, 'mcp.mjs'),
            `
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
writeFileSync('probe-cwd.txt', process.cwd());
writeFileSync('probe-env.txt', process.env.NDIGO_VERIFY_FIXTURE ?? '');
const rl = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
rl.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
        send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } } });
    } else if (message.method === 'tools/list') {
        send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'lookup_order', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] } });
    } else if (message.method === 'tools/call') {
        send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    }
});
`
        );

        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir], {
            NDIGO_VERIFY_FIXTURE: 'from-the-invoking-env',
        });

        expect(result.code).toBe(0);
        expect(readFileSync(join(dir, 'probe-cwd.txt'), 'utf8')).toBe(dir);
        expect(readFileSync(join(dir, 'probe-env.txt'), 'utf8')).toBe('from-the-invoking-env');
    });

    it('boots each app script once per run', async () => {
        const dir = createApp();
        // Counting variants: every boot appends one mark, so duplicate
        // spawns cannot hide behind a green report (issue #730).
        writeFileSync(
            join(dir, 'inspect.mjs'),
            `import { appendFileSync } from 'node:fs';\nappendFileSync('inspect.count', 'x');\nprocess.stdout.write(${JSON.stringify(JSON.stringify(FIXTURE_MANIFEST))});\n`
        );
        writeFileSync(
            join(dir, 'mcp.mjs'),
            `import { appendFileSync } from 'node:fs';\nimport { createInterface } from 'node:readline';\nconst rl = createInterface({ input: process.stdin });\nconst send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');\nlet counted = false;\nrl.on('line', (line) => {\n    if (!counted) {\n        counted = true;\n        appendFileSync('mcp.count', 'x');\n    }\n    const message = JSON.parse(line);\n    if (message.method === 'initialize') {\n        send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } } });\n    } else if (message.method === 'tools/list') {\n        send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'lookup_order', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] } });\n    } else if (message.method === 'tools/call') {\n        send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'ok' }] } });\n    }\n});\n`
        );
        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        expect(readFileSync(join(dir, 'inspect.count'), 'utf8')).toBe('x');
        expect(readFileSync(join(dir, 'mcp.count'), 'utf8')).toBe('x');
    });

    it('reaps the whole MCP probe process tree, including a SIGTERM-ignoring grandchild', async () => {
        const dir = createApp();
        writeFileSync(join(dir, 'grandchild.mjs'), "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\n");
        writeFileSync(
            join(dir, 'mcp.mjs'),
            `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
const grandchild = spawn(process.execPath, [join(import.meta.dirname, 'grandchild.mjs')], { stdio: 'ignore' });
writeFileSync(join(import.meta.dirname, 'grandchild.pid'), String(grandchild.pid));
const rl = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
rl.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'initialize') {
        send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } } });
    } else if (message.method === 'tools/list') {
        send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'lookup_order', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] } });
    } else if (message.method === 'tools/call') {
        send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    }
});
setInterval(() => {}, 1000);
`
        );

        const result = await runCli(['verify', '--capability', 'agent-surface', '--json', dir]);
        expect(result.code).toBe(0);
        const grandchildPid = Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'));
        expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
        // The probe must not resolve until its teardown signalled the whole
        // group; the SIGTERM-ignoring grandchild is killed (ESRCH).
        for (let attempt = 0; attempt < 200; attempt += 1) {
            // oxlint-disable-next-line no-await-in-loop -- polling until the OS reaps the killed grandchild
            await delay(10);
            try {
                kill(grandchildPid, 0);
            } catch {
                return;
            }
        }
        throw new Error(`grandchild pid ${grandchildPid} survived the MCP probe`);
    }, 20_000);
});
