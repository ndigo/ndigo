/**
 * External grader for the bootstrap mission (mission D0 rerun) — a consumer
 * Ndigo app built from an empty repository.
 *
 * Runs outside the agent-editable tree. It installs the agent's repository,
 * boots it, and checks the D0 acceptance contract: install, boot + HTTP, the
 * CLI surfaces (doctor, inspect), the managed agent context (AGENTS.md block
 * and the skill tree), and that no dependency resolves into the framework
 * source checkout. Exit 0 only when every check passes.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const dir = args[args.indexOf('--dir') + 1];
if (!dir) {
    process.stderr.write('usage: bootstrap.mjs --dir <run-dir> [--transcript <jsonl>]\n');
    process.exit(2);
}

/** The framework checkout this grader ships from; dependency realpaths may never enter it. */
const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

const checks = [];
const check = (name, ok, detail) => checks.push({ name, status: ok ? 'pass' : 'fail', detail });
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const tail = (value, length) => (value ?? '').slice(-length);
const parseJson = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
};

const install = spawnSync('pnpm', ['install', '--prefer-offline'], { cwd: dir, encoding: 'utf8', timeout: 900000 });
check('install', install.status === 0, install.status === 0 ? undefined : tail(install.stderr || install.stdout, 500));

// The acceptance's "answers an HTTP request": boot the app on a free port and
// poll until it responds. Any HTTP status proves the socket answers.
const port = 50200 + (process.pid % 200);
const env = { ...process.env, PORT: String(port) };
const server = spawn('pnpm', ['start'], { cwd: dir, env, stdio: 'ignore', detached: true });
let booted = false;
let bootStatus;
const deadline = Date.now() + 90000;
try {
    while (Date.now() < deadline) {
        // oxlint-disable no-await-in-loop -- probing the boot is the loop's
        // purpose: each poll (sleep + fetch) must settle before the next.
        await sleep(1000);
        const response = await fetch(`http://127.0.0.1:${port}/`);
        booted = true;
        bootStatus = response.status;
        break;
    }
} finally {
    // The spawn is detached, so a negative pid targets the process group; the
    // pid is always defined for a successfully spawned child.
    if (server.pid !== undefined) {
        try {
            process.kill(-server.pid, 'SIGTERM');
        } catch {
            // already gone
        }
    }
}
check('boot', booted, booted ? `HTTP ${String(bootStatus)} on /` : `no HTTP response on ${String(port)} within 90s`);

const doctor = spawnSync('pnpm', ['exec', 'ndigo', 'doctor', '--json'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 180000,
});
const doctorDoc = parseJson(doctor.stdout);
const doctorOk = doctor.status === 0 && doctorDoc !== undefined && doctorDoc.ok !== false;
check(
    'doctor',
    doctorOk,
    doctorOk
        ? undefined
        : doctorDoc === undefined
          ? `doctor returned no parseable JSON: ${tail(doctor.stderr || doctor.stdout, 300)}`
          : `doctor reported problems: ${tail(doctor.stdout, 300)}`
);

const inspect = spawnSync('pnpm', ['exec', 'ndigo', 'inspect'], { cwd: dir, encoding: 'utf8', timeout: 180000 });
const inspectDoc = parseJson(inspect.stdout);
const routes = Array.isArray(inspectDoc?.routes) ? inspectDoc.routes : [];
check(
    'inspect',
    inspect.status === 0 && routes.length >= 1,
    routes.length >= 1
        ? `${String(routes.length)} routes`
        : `inspect -> ${String(inspect.status)} ${tail(inspect.stderr || inspect.stdout, 300)}`
);

const agentsPath = join(dir, 'AGENTS.md');
const agents = existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : '';
const agentsOk = agents.includes('BEGIN:ndigo-agent-rules') && agents.includes('END:ndigo-agent-rules');
check(
    'agents-block',
    agentsOk,
    agentsOk ? undefined : agents === '' ? 'AGENTS.md is missing' : 'no managed ndigo-agent-rules block'
);

function listSkills(directory) {
    if (!existsSync(directory)) return [];
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return listSkills(path);
        return entry.name === 'SKILL.md' ? [path] : [];
    });
}
const skills = listSkills(join(dir, '.agents', 'skills'));
check('skills', skills.length >= 1, skills.length >= 1 ? `${String(skills.length)} skills` : '.agents/skills is empty');

const ndigoModules = join(dir, 'node_modules', '@ndigo');
const packages = existsSync(ndigoModules)
    ? readdirSync(ndigoModules, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
          .map((entry) => entry.name)
    : [];
check(
    'deps-present',
    packages.length >= 5,
    packages.length >= 5 ? `${String(packages.length)} @ndigo packages` : 'no @ndigo packages installed'
);

const sourceResolutions = [];
for (const name of packages) {
    try {
        const real = realpathSync(join(ndigoModules, name));
        if (real.startsWith(ROOT) || real.includes('/packages/ndigo-')) sourceResolutions.push(`${name} -> ${real}`);
    } catch {
        sourceResolutions.push(`${name} -> unreadable`);
    }
}
check(
    'no-source-resolution',
    sourceResolutions.length === 0,
    sourceResolutions.length === 0 ? undefined : sourceResolutions.slice(0, 3).join('; ')
);

const pass = checks.every((entry) => entry.status === 'pass');
process.stdout.write(`${JSON.stringify({ pass, checks }, null, 2)}\n`);
process.exit(pass ? 0 : 1);
