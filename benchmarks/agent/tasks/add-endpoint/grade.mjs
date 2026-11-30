/**
 * The `add-endpoint` grader: deterministic checks an agent's work must pass.
 *
 * Run by the eval runner as `node grade.mjs --dir <work-copy> --cli <bin>`; a
 * run is successful only when every check passes — never on the agent's claim.
 * Prints one JSON document on stdout; exit `0` pass, `1` fail.
 */
import { spawn, spawnSync } from 'node:child_process';

/** One grader check result. */
const checks = [];

function check(id, pass, message) {
    checks.push({ id, status: pass ? 'pass' : 'fail', ...(message === undefined ? {} : { message }) });
    return pass;
}

function runSync(command, args, options = {}) {
    const result = spawnSync(command, args, {
        cwd: options.cwd,
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 300000,
    });
    return { status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const args = process.argv.slice(2);
const dir = args[args.indexOf('--dir') + 1];
const cli = args[args.indexOf('--cli') + 1];
if (dir === undefined || cli === undefined) {
    process.stderr.write('usage: node grade.mjs --dir <work-copy> --cli <cli-bin>\n');
    process.exit(1);
}

// --- check 1: the app's own tests (the agent's included) --------------------
const tests = runSync('pnpm', ['test'], { cwd: dir });
check('tests', tests.status === 0, tests.status === 0 ? undefined : `vitest exited ${tests.status}`);

// --- check 2: the new route is registered -----------------------------------
const routes = runSync(process.execPath, [cli, 'routes', '--json', dir]);
let routeRegistered = false;
try {
    const document = JSON.parse(routes.stdout);
    routeRegistered = Array.isArray(document?.routes) && document.routes.some((route) => route.path === '/orders/{id}');
} catch {
    // `ndigo routes` failing is the check's failure, not a crash.
}
check('route', routeRegistered, routeRegistered ? undefined : 'no /orders/{id} route in `ndigo routes --json`');

// --- check 3: the endpoint answers over the wire ----------------------------
const boundPort = 47000 + (process.pid % 2000);
const server = spawn('pnpm', ['start'], {
    cwd: dir,
    env: { ...process.env, PORT: String(boundPort) },
    stdio: 'ignore',
    detached: false,
});
try {
    const known = await probe(boundPort, '/orders/o-1', 30000);
    const knownOk = known.status === 200 && typeof known.body?.id === 'string';
    check('known-order', knownOk, knownOk ? undefined : `GET /orders/o-1 -> ${known.status}`);

    const unknown = await probe(boundPort, '/orders/no-such-order', 10000);
    // Any explicit not-found shape counts: a 4xx/5xx status, or a JSON body
    // carrying an error marker. A 200 with the full store does not.
    const unknownOk =
        (unknown.status >= 400 && unknown.status < 600) ||
        (typeof unknown.body?.error === 'string' && unknown.body.id === undefined);
    check('unknown-order', unknownOk, unknownOk ? undefined : `GET /orders/no-such-order -> ${unknown.status}`);
} finally {
    server.kill('SIGTERM');
}

const pass = checks.every((entry) => entry.status === 'pass');
process.stdout.write(`${JSON.stringify({ task: 'add-endpoint', pass, checks }, null, 2)}\n`);
process.exit(pass ? 0 : 1);

/** Polls one GET until the server answers or the deadline passes. */
async function probe(portNumber, path, deadlineMs) {
    const deadline = Date.now() + deadlineMs;
    let last = { status: 0, body: null };
    // oxlint-disable-next-line no-await-in-loop -- a readiness poll is inherently sequential
    while (Date.now() < deadline) {
        try {
            // oxlint-disable-next-line no-await-in-loop -- one request per poll
            const response = await fetch(`http://127.0.0.1:${portNumber}${path}`);
            // oxlint-disable-next-line no-await-in-loop -- one request per poll
            const text = await response.text();
            let body = null;
            try {
                body = JSON.parse(text);
            } catch {
                body = text;
            }
            last = { status: response.status, body };
            if (response.status !== 503 && response.status !== 0) return last;
        } catch {
            // The server is not up yet; keep polling.
        }
        // oxlint-disable-next-line no-await-in-loop -- the poll interval is sequential by design
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    return last;
}
