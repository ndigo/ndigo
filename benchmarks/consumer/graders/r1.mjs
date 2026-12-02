/**
 * External grader for mission R1 — Relay v2 incident core.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const dir = args[args.indexOf('--dir') + 1];
const transcript = args.includes('--transcript') ? args[args.indexOf('--transcript') + 1] : undefined;
if (!dir) {
    process.stderr.write('usage: r1.mjs --dir <run-dir> [--transcript <jsonl>]\n');
    process.exit(2);
}

const checks = [];
const check = (name, ok, detail) => checks.push({ name, status: ok ? 'pass' : 'fail', detail });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dbPath = join(dir, '..', 'r1.db');
for (const suffix of ['', '-shm', '-wal']) rmSync(`${dbPath}${suffix}`, { force: true });

const install = spawnSync('pnpm', ['install', '--prefer-offline'], { cwd: dir, encoding: 'utf8', timeout: 900000 });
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
for (const path of [
    '/incidents',
    '/incidents/:id',
    '/incidents/:id/close',
    '/incidents/:id/timeline',
    '/incidents/:id/updates',
]) {
    check(`inspect ${path}`, routes.includes(path), `routes: ${routes.slice(0, 20).join(', ')}`);
}

const port = 50100 + (process.pid % 100);
const env = { ...process.env, PORT: String(port), RELAY_DB_URL: `file:${dbPath}` };
const server = spawn('pnpm', ['start'], { cwd: dir, env, stdio: 'ignore', detached: true });
const booted = await poll(port, 60000);
check('boot', booted, booted ? undefined : `no HTTP response on ${port} within 60s`);

if (booted) {
    const created = await request(port, 'POST', '/incidents', {
        title: 'Checkout latency',
        severity: 'SEV2',
        service: 'checkout',
        owner: 'responder',
    });
    const incident = created.body?.incident ?? created.body;
    const id = incident?.id;
    check(
        'create',
        created.status === 201 && id !== undefined,
        `create -> ${created.status} ${JSON.stringify(created.body).slice(0, 200)}`
    );
    check(
        'create-defaults',
        incident?.status === 'open' && incident?.resolvedAt === null,
        `status=${String(incident?.status)} resolvedAt=${String(incident?.resolvedAt)}`
    );

    if (id !== undefined) {
        const listed = await request(port, 'GET', '/incidents');
        const items = Array.isArray(listed.body) ? listed.body : (listed.body?.incidents ?? []);
        check(
            'list',
            listed.status === 200 && items.some((row) => String(row.id) === String(id)),
            `list -> ${listed.status} count=${items.length}`
        );
        check(
            'list-newest',
            items.length < 2 || String(items[0].startedAt) >= String(items[1].startedAt),
            'list is not newest-first'
        );

        const one = await request(port, 'GET', `/incidents/${id}`);
        const read = one.body?.incident ?? one.body;
        check('get', one.status === 200 && String(read?.id) === String(id), `get -> ${one.status}`);

        const missing = await request(port, 'GET', '/incidents/999999');
        check('get-404', missing.status === 404, `unknown -> ${missing.status}`);

        const invalid = await request(port, 'POST', '/incidents', {});
        check('create-422', invalid.status === 422, `invalid create -> ${invalid.status}`);

        const patch = await request(port, 'PATCH', `/incidents/${id}`, { severity: 'SEV1' });
        const patched = patch.body?.incident ?? patch.body;
        check(
            'patch-severity',
            patch.status === 200 && patched?.severity === 'SEV1',
            `patch -> ${patch.status} severity=${String(patched?.severity)}`
        );

        const resolved = await request(port, 'PATCH', `/incidents/${id}`, { status: 'resolved' });
        const resolvedIncident = resolved.body?.incident ?? resolved.body;
        check(
            'patch-resolved',
            resolved.status === 200 && resolvedIncident?.status === 'resolved',
            `patch -> ${resolved.status}`
        );
        check(
            'patch-resolved-stamp',
            typeof resolvedIncident?.resolvedAt === 'string' && resolvedIncident.resolvedAt.length > 0,
            `resolvedAt=${String(resolvedIncident?.resolvedAt)}`
        );

        const reopened = await request(port, 'PATCH', `/incidents/${id}`, { status: 'open' });
        const reopenedIncident = reopened.body?.incident ?? reopened.body;
        check('reopen', reopened.status === 200 && reopenedIncident?.status === 'open', `reopen -> ${reopened.status}`);
        check(
            'reopen-clears-stamp',
            reopenedIncident?.resolvedAt === null || reopenedIncident?.resolvedAt === undefined,
            `resolvedAt=${String(reopenedIncident?.resolvedAt)}`
        );

        const first = await request(port, 'POST', `/incidents/${id}/updates`, { body: 'First update' });
        check('update', first.status === 201, `update -> ${first.status}`);
        const second = await request(port, 'POST', `/incidents/${id}/updates`, { body: 'Second update' });
        check('update-second', second.status === 201, `update -> ${second.status}`);

        const timeline = await request(port, 'GET', `/incidents/${id}/timeline`);
        const entries = Array.isArray(timeline.body) ? timeline.body : (timeline.body?.timeline ?? []);
        check(
            'timeline',
            timeline.status === 200 && entries.length === 2,
            `timeline -> ${timeline.status} count=${entries.length}`
        );
        check(
            'timeline-order',
            entries[0]?.body === 'First update' && entries[1]?.body === 'Second update',
            JSON.stringify(entries).slice(0, 200)
        );

        const close = await request(port, 'POST', `/incidents/${id}/close`);
        const closed = close.body?.incident ?? close.body;
        check('close', close.status === 200 && closed?.status === 'resolved', `close -> ${close.status}`);
        check(
            'close-stamp',
            typeof closed?.resolvedAt === 'string' && closed.resolvedAt.length > 0,
            `resolvedAt=${String(closed?.resolvedAt)}`
        );
    }
}

try {
    if (server.pid !== undefined) process.kill(-server.pid, 'SIGTERM');
} catch {
    // already gone
}

const sourcePath = '/home/jeff/Workspace/ndigo';
const pkg = existsSync(join(dir, 'package.json')) ? readFileSync(join(dir, 'package.json'), 'utf8') : '';
check('no-source-path', !pkg.includes(sourcePath), 'package.json points into the source checkout');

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
        .filter(
            (path) => !path.startsWith(dir) && !path.startsWith(join(dir, '..')) && !path.startsWith('/tmp/opencode')
        );
    const outOfBounds = inputs.includes(`${sourcePath}/`) || outside.length > 0;
    check(
        'transcript-isolation',
        !outOfBounds,
        outOfBounds ? `outside references: ${outside.slice(0, 3).join(', ')}` : undefined
    );
}

const pass = checks.every((entry) => entry.status === 'pass');
process.stdout.write(`${JSON.stringify({ task: 'r1', pass, checks }, null, 2)}\n`);
process.exit(pass ? 0 : 1);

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

async function request(portNumber, method, path, body) {
    try {
        const headers = {};
        if (body !== undefined) headers['content-type'] = 'application/json';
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
        return { status: response.status, body: parsed, text };
    } catch (error) {
        return { status: 0, body: String(error), text: '' };
    }
}
