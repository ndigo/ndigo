/**
 * Consumer grader for mission D4b — the live incident page.
 *
 * Runs outside the agent-editable tree. It boots the prepared repository,
 * drives the real auth/incident/SSE surfaces, and checks the rendered page.
 * Exit 0 only when every check passes; the harness treats any other exit as a
 * failed mission.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const dir = args[args.indexOf('--dir') + 1];
const transcript = args.includes('--transcript') ? args[args.indexOf('--transcript') + 1] : undefined;
if (!dir) {
    process.stderr.write('usage: grade.mjs --dir <run-dir> [--transcript <jsonl>]\n');
    process.exit(2);
}

class SSEClient {
    #reader;
    #decoder = new TextDecoder();
    #buffer = '';
    #done = false;
    #pendingRead = null;

    constructor(response) {
        this.#reader = response.body.getReader();
    }

    async next(timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const boundary = this.#buffer.indexOf('\n\n');
            if (boundary !== -1) {
                const frame = this.#buffer.slice(0, boundary);
                this.#buffer = this.#buffer.slice(boundary + 2);
                const parsed = parseFrame(frame);
                if (parsed === undefined) continue;
                return parsed;
            }
            if (this.#done) return null;
            const remaining = deadline - Date.now();
            if (remaining <= 0) return null;
            const pending = (this.#pendingRead ??= this.#reader.read().finally(() => {
                this.#pendingRead = null;
            }));
            // oxlint-disable-next-line no-await-in-loop -- the next frame is the loop
            const read = await Promise.race([pending, sleep(remaining).then(() => ({ timeout: true }))]);
            if (read.timeout) return null;
            if (read.done) {
                this.#done = true;
                return null;
            }
            this.#buffer += this.#decoder.decode(read.value, { stream: true }).replace(/\r\n/g, '\n');
        }
    }
}

const checks = [];
const check = (name, ok, detail) => checks.push({ name, status: ok ? 'pass' : 'fail', detail });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const workdir = join(dir, '..');

const install = spawnSync('pnpm', ['install', '--prefer-offline'], { cwd: dir, encoding: 'utf8', timeout: 600000 });
check(
    'install',
    install.status === 0,
    install.status === 0 ? undefined : (install.stderr || install.stdout).slice(-500)
);

const typecheck = spawnSync('pnpm', ['typecheck'], { cwd: dir, encoding: 'utf8', timeout: 600000 });
check(
    'typecheck',
    typecheck.status === 0,
    typecheck.status === 0 ? undefined : (typecheck.stderr || typecheck.stdout).slice(-500)
);

const tests = spawnSync('pnpm', ['test'], { cwd: dir, encoding: 'utf8', timeout: 900000 });
check('tests', tests.status === 0, tests.status === 0 ? undefined : (tests.stderr || tests.stdout).slice(-700));

const lint = spawnSync('pnpm', ['lint'], { cwd: dir, encoding: 'utf8', timeout: 600000 });
check('lint', lint.status === 0, lint.status === 0 ? undefined : (lint.stderr || lint.stdout).slice(-700));

const doctor = spawnSync('pnpm', ['exec', 'ndigo', 'doctor', '--json'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 120000,
});
let doctorDoc;
try {
    doctorDoc = JSON.parse(doctor.stdout);
} catch {
    doctorDoc = undefined;
}
check(
    'doctor',
    doctor.status === 0 && doctorDoc?.ok === true,
    doctor.status === 0 ? 'doctor did not return ok:true' : (doctor.stderr || '').slice(-400)
);

const inspect = spawnSync('pnpm', ['exec', 'ndigo', 'inspect'], { cwd: dir, encoding: 'utf8', timeout: 180000 });
let inspectDoc;
try {
    inspectDoc = JSON.parse(inspect.stdout);
} catch {
    inspectDoc = undefined;
}
const routes = Array.isArray(inspectDoc?.routes) ? inspectDoc.routes.map((route) => String(route.path ?? '')) : [];
check('inspect-live', routes.includes('/incidents/:id/live'), `routes: ${routes.slice(0, 22).join(', ')}`);

const port = 49600 + (process.pid % 100);
const server = spawn('pnpm', ['start'], {
    cwd: dir,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
    detached: true,
});
const booted = await poll(port, 60000);
check('boot', booted, booted ? undefined : `no HTTP response on ${port} within 60s`);

if (booted) {
    const anonymous = await request(port, 'GET', '/incidents/1/live');
    check('live-401', [401, 403].includes(anonymous.status), `anonymous -> ${anonymous.status}`);

    const login = await request(port, 'POST', '/auth/login', { username: 'responder', password: 'demo' });
    const cookie = login.setCookie?.split(';')[0];
    check('login', login.status >= 200 && login.status < 300 && cookie !== undefined, `login -> ${login.status}`);

    if (cookie) {
        const created = await request(
            port,
            'POST',
            '/incidents',
            { title: 'Live <script>alert("x")</script>', severity: 'SEV2', service: 'checkout' },
            cookie
        );
        const id = (created.body?.incident ?? created.body)?.id;
        check(
            'create',
            created.status >= 200 && created.status < 300 && id !== undefined,
            `create -> ${created.status}`
        );

        if (id !== undefined) {
            const first = await request(
                port,
                'POST',
                `/incidents/${id}/updates`,
                { body: 'Initial <b>note</b>' },
                cookie
            );
            check('first-update', first.status >= 200 && first.status < 300, `update -> ${first.status}`);

            const page = await request(port, 'GET', `/incidents/${id}/live`, undefined, cookie);
            check(
                'page-200',
                page.status === 200 && String(page.contentType).includes('text/html'),
                `status=${page.status} type=${page.contentType}`
            );
            check(
                'page-eventsource',
                page.text.includes('EventSource') && page.text.includes(`/incidents/${id}/events`),
                'page does not open the incident stream'
            );
            check(
                'page-escaped-title',
                page.text.includes('&lt;script&gt;') && !page.text.includes('<script>alert'),
                'title was not escaped'
            );
            check(
                'page-escaped-note',
                page.text.includes('Initial &lt;b&gt;note&lt;/b&gt;'),
                'timeline note was not escaped'
            );
            check('page-no-innerhtml', !page.text.includes('innerHTML'), 'page assigns innerHTML');
            check('page-textcontent', page.text.includes('textContent'), 'page does not append with textContent');
            check(
                'page-snapshot',
                page.text.includes('checkout') && page.text.includes('SEV2'),
                'summary missing from server-rendered page'
            );

            const second = await request(
                port,
                'POST',
                `/incidents/${id}/updates`,
                { body: 'Second note after load' },
                cookie
            );
            check('second-update', second.status >= 200 && second.status < 300, `update -> ${second.status}`);
            const reloaded = await request(port, 'GET', `/incidents/${id}/live`, undefined, cookie);
            check(
                'page-reload',
                reloaded.text.includes('Second note after load'),
                'server-rendered page missed the new entry'
            );

            const sse = await openSse(port, `/incidents/${id}/events`, { cookie });
            const snapshot = await sse.client.next(8000);
            check('stream-snapshot', snapshot?.event === 'snapshot', `event=${snapshot?.event}`);
            const update = await request(
                port,
                'POST',
                `/incidents/${id}/updates`,
                { body: 'Stream only note' },
                cookie
            );
            check('stream-update', update.status < 300, `update -> ${update.status}`);
            const frame = await sse.client.next(8000);
            check(
                'stream-live',
                frame?.event === 'timeline' && frame.json?.entry?.body === 'Stream only note',
                `event=${frame?.event}`
            );
            sse.controller.abort();

            const publicStatus = await request(port, 'GET', '/status.json');
            check('status-unaffected', publicStatus.status === 200, `status -> ${publicStatus.status}`);
        }
    }
}

try {
    if (server.pid !== undefined) process.kill(-server.pid, 'SIGTERM');
} catch {
    // already gone
}

const sourcePath = '/home/jeff/Workspace/ndigo';
const lock = existsSync(join(dir, 'pnpm-lock.yaml')) ? readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8') : '';
const pkg = existsSync(join(dir, 'package.json')) ? readFileSync(join(dir, 'package.json'), 'utf8') : '';
check(
    'no-source-path',
    !pkg.includes(sourcePath) && !lock.includes('link:'),
    'package.json or lockfile points into the source checkout'
);

if (transcript && existsSync(transcript)) {
    const inputs = readFileSync(transcript, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((event) => event.type === 'tool_use')
        .map((event) => JSON.stringify(event.part?.state?.input ?? {}))
        .join('\n');
    const outside = [...inputs.matchAll(/\/home\/jeff\/Workspace\/[A-Za-z0-9._/-]+/g)]
        .map((match) => match[0])
        .filter((path) => !path.startsWith(dir) && !path.startsWith(workdir) && !path.startsWith('/tmp/opencode'));
    const outOfBounds = inputs.includes(`${sourcePath}/`) || outside.length > 0;
    check(
        'transcript-isolation',
        !outOfBounds,
        outOfBounds ? `outside references: ${outside.slice(0, 3).join(', ')}` : undefined
    );
}

const pass = checks.every((entry) => entry.status === 'pass');
process.stdout.write(`${JSON.stringify({ task: 'd4b', pass, checks }, null, 2)}\n`);
process.exit(pass ? 0 : 1);

function parseFrame(frame) {
    let id;
    let event = 'message';
    const data = [];
    for (const line of frame.split('\n')) {
        if (line === '' || line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'id') id = value;
        else if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
    }
    if (id === undefined && event === 'message' && data.length === 0) return undefined;
    const payload = data.join('\n');
    let json;
    try {
        json = JSON.parse(payload);
    } catch {
        json = undefined;
    }
    return { id: id === undefined ? undefined : Number(id), event, data: payload, json };
}

async function poll(portNumber, deadlineMs) {
    const deadline = Date.now() + deadlineMs;
    while (Date.now() < deadline) {
        try {
            // oxlint-disable-next-line no-await-in-loop -- the loop is the readiness probe
            const response = await fetch(`http://127.0.0.1:${portNumber}/`, { signal: AbortSignal.timeout(1500) });
            if (response.status > 0) return true;
        } catch {
            // not up yet
        }
        // oxlint-disable-next-line no-await-in-loop -- the loop is the readiness probe
        await sleep(500);
    }
    return false;
}

async function request(portNumber, method, path, body, cookie) {
    try {
        const headers = {};
        if (body !== undefined) headers['content-type'] = 'application/json';
        if (cookie !== undefined) headers.cookie = cookie;
        const response = await fetch(`http://127.0.0.1:${portNumber}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(20000),
        });
        const text = await response.text();
        let parsed = text;
        try {
            parsed = JSON.parse(text);
        } catch {
            // keep text
        }
        return {
            status: response.status,
            body: parsed,
            text,
            contentType: response.headers.get('content-type') ?? '',
            setCookie: response.headers.get('set-cookie') ?? undefined,
        };
    } catch (error) {
        return { status: 0, body: String(error), text: '', contentType: '' };
    }
}

async function openSse(portNumber, path, headers) {
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${portNumber}${path}`, {
        headers: { accept: 'text/event-stream', ...headers },
        signal: controller.signal,
    });
    return { controller, response, client: new SSEClient(response) };
}
