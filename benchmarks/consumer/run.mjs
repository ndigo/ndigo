#!/usr/bin/env node
/**
 * Consumer mission harness (#887).
 *
 * Runs one agent mission against an external repository that installs the
 * packed `@ndigo/*` mirror — no monorepo links, no framework source in scope.
 *
 * The harness prepares the repository, materializes the mission from a GitHub
 * issue, applies the context variant, runs the agent in an isolated HOME, runs
 * an external grader, audits isolation, and writes one artifact. The agent's
 * claim is never the result: the grader decides.
 *
 * Usage:
 *   pnpm consumer:mission \
 *     --repo ~/Workspace/ndigo-demo --issue 31 --issue-repo ndigo/ndigo-demo \
 *     --ref 46a9b7c --mirror /tmp/ndigo-mirror \
 *     --grader benchmarks/consumer/graders/d4b.mjs \
 *     --context agents+skills --workdir ~/Workspace/ndigo-runs/d4b-agents-skills
 *
 *   pnpm consumer:mission ... --self-check   # grader must reject the prepared repo
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const CONTEXTS = ['none', 'agents', 'agents+skills'];

const args = process.argv.slice(2);
const flag = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
};
const has = (name) => args.includes(name);

if (has('--help') || has('-h')) {
    process.stdout.write(usage());
    process.exit(0);
}

const repo = flag('--repo');
const issue = flag('--issue');
const issueRepo = flag('--issue-repo');
const ref = flag('--ref') ?? 'main';
const mirror = flag('--mirror');
const grader = flag('--grader');
const workdir = flag('--workdir');
const context = flag('--context') ?? 'agents+skills';
const model = flag('--model') ?? 'opencode-go/deepseek-v4.1-flash';
const opencode = flag('--opencode') ?? 'opencode';
const agentName = flag('--agent');
const extraPrompt = flag('--prompt') ?? '';
const timeoutMs = Number(flag('--timeout') ?? 1_800_000);
const selfCheck = !has('--no-self-check');
const knownGoodDir = flag('--known-good-dir');
const checkOnly = has('--check-only');
const force = has('--force');

for (const [name, value] of Object.entries({ repo, issue, issueRepo, mirror, grader, workdir })) {
    if (value === undefined) fail(`--${name} is required\n\n${usage()}`);
}
if (!CONTEXTS.includes(context)) fail(`--context must be one of ${CONTEXTS.join(', ')}`);
if (!existsSync(join(mirror, 'overrides.yaml'))) fail(`no overrides.yaml in ${mirror} — run pnpm mirror:pack first`);
if (!existsSync(grader)) fail(`grader not found: ${grader}`);
if (knownGoodDir !== undefined && !existsSync(knownGoodDir)) fail(`known-good dir not found: ${knownGoodDir}`);
if (checkOnly && knownGoodDir === undefined) fail('--check-only requires --known-good-dir');
const repoDir = join(resolve(workdir), 'repo');
if (existsSync(repoDir) && !force) fail(`workdir already has a repo: ${repoDir} (pass --force to replace it)`);
if (force && existsSync(workdir)) rmSync(workdir, { recursive: true, force: true });

const startedAt = new Date().toISOString();
const artifact = {
    task: { issue: Number(issue), issueRepo, title: undefined, sourceRepo: resolve(repo), ref },
    run: { workdir: resolve(workdir), context, model, opencode, startedAt, finishedAt: undefined, timeoutMs },
    git: {},
    contextFiles: { variant: context, hidden: [] },
    install: { ok: false, durationMs: 0 },
    selfCheck: { ran: selfCheck, pass: undefined, knownGood: undefined },
    agent: {
        exitCode: undefined,
        timedOut: false,
        wallSeconds: 0,
        steps: 0,
        inputTokens: 0,
        outputTokens: 0,
        toolCalls: 0,
        docsReads: 0,
        firstWriteStep: null,
    },
    isolation: { ok: true, violations: [] },
    diff: { files: 0, path: join(resolve(workdir), 'diff.patch') },
    grader: { exitCode: undefined, pass: false, checks: [] },
    failureClass: undefined,
    reason: undefined,
};

mkdirSync(workdir, { recursive: true });
const home = join(workdir, 'home');
mkdirSync(home, { recursive: true });
const transcriptPath = join(workdir, 'transcript.jsonl');
const stderrPath = join(workdir, 'stderr.log');

try {
    prepare();
    runKnownGood();
    runSelfCheck();
    if (checkOnly) {
        artifact.grader.pass =
            artifact.selfCheck.knownGood?.pass === true && (!selfCheck || artifact.selfCheck.pass === false);
        artifact.checkOnly = {
            ok: artifact.grader.pass,
            knownGood: artifact.selfCheck.knownGood?.pass === true,
            rejectsPreparedRepo: !selfCheck || artifact.selfCheck.pass === false,
        };
    } else {
        runAgent();
        collectDiff();
        auditIsolation();
        runGrader();
    }
} catch (error) {
    if (!artifact.install.ok) artifact.failureClass = 'install';
    else if (artifact.selfCheck.pass === true) artifact.failureClass = 'grader-invalid';
    else artifact.failureClass = 'harness';
    artifact.reason = error instanceof Error ? error.message : String(error);
} finally {
    artifact.run.finishedAt = new Date().toISOString();
    if (artifact.failureClass === undefined) artifact.failureClass = classify();
    writeFileSync(join(workdir, 'artifact.json'), `${JSON.stringify(artifact, null, 2)}\n`);
    process.stdout.write(
        `[consumer] ${artifact.task.title ?? `issue ${issue}`} context=${context} ` +
            `pass=${artifact.grader.pass} class=${artifact.failureClass} ` +
            `steps=${artifact.agent.steps} in=${artifact.agent.inputTokens} out=${artifact.agent.outputTokens} ` +
            `wall=${artifact.agent.wallSeconds}s\n` +
            `artifact: ${join(workdir, 'artifact.json')}\n`
    );
}

process.exit(artifact.failureClass === 'pass' ? 0 : 1);

function prepare() {
    git(['clone', '--quiet', resolve(repo), repoDir], ROOT);
    git(['checkout', '--quiet', ref], repoDir);
    artifact.git.base = git(['rev-parse', 'HEAD'], repoDir).trim();

    const workspacePath = join(repoDir, 'pnpm-workspace.yaml');
    const workspace = existsSync(workspacePath)
        ? readFileSync(workspacePath, 'utf8')
        : 'allowBuilds:\n  esbuild: true\n';
    const mirrorLines = readFileSync(join(mirror, 'overrides.yaml'), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('  '));
    const existing = new Set([...workspace.matchAll(/^\s{2}"(@ndigo\/[^"]+)":/gm)].map((match) => match[1]));
    const additions = mirrorLines.filter((line) => {
        const match = /^\s{2}"(@ndigo\/[^"]+)":/.exec(line);
        return match === null || !existing.has(match[1]);
    });
    const separator = workspace.endsWith('\n') ? '' : '\n';
    const withOverrides = workspace.includes('overrides:')
        ? `${workspace}${separator}${additions.join('\n')}\n`
        : `${workspace}${separator}overrides:\n${additions.join('\n')}\n`;
    writeFileSync(workspacePath, withOverrides);

    const installStarted = Date.now();
    const installed = spawnSync('pnpm', ['install', '--prefer-offline'], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 900_000,
        maxBuffer: 32 * 1024 * 1024,
    });
    artifact.install.durationMs = Date.now() - installStarted;
    artifact.install.ok = installed.status === 0;
    if (!artifact.install.ok) {
        throw new Error(`pnpm install failed:\n${(installed.stderr || installed.stdout || '').slice(-1200)}`);
    }

    const issueDoc = JSON.parse(
        execFileSync('gh', ['issue', 'view', String(issue), '--repo', issueRepo, '--json', 'title,body'], {
            encoding: 'utf8',
            timeout: 60_000,
        })
    );
    artifact.task.title = issueDoc.title;
    writeFileSync(join(repoDir, 'MISSION.md'), `# ${issueDoc.title}\n\n${issueDoc.body}\n`);

    applyContext();
    git(['add', '-A'], repoDir);
    if (git(['status', '--porcelain'], repoDir).trim() !== '') {
        commit('chore: prepare the consumer mission');
    }
    artifact.git.prepared = git(['rev-parse', 'HEAD'], repoDir).trim();
}

function applyContext() {
    const files = ['AGENTS.md', '.agents', '.opencode', '.omp'];
    const hidden =
        context === 'none' ? files : context === 'agents' ? files.filter((file) => file !== 'AGENTS.md') : [];
    for (const file of hidden) {
        if (!existsSync(join(repoDir, file))) continue;
        const tracked = spawnSync('git', ['ls-files', '--error-unmatch', file], { cwd: repoDir, encoding: 'utf8' });
        if (tracked.status === 0) git(['rm', '-r', '--quiet', file], repoDir);
        else rmSync(join(repoDir, file), { recursive: true, force: true });
        artifact.contextFiles.hidden.push(file);
    }
}

function runKnownGood() {
    if (knownGoodDir === undefined) return;
    const result = grade(knownGoodDir, undefined);
    artifact.selfCheck.knownGood = { ran: true, pass: result.pass };
    if (!result.pass) {
        throw new Error(
            'the grader rejected the known-good checkout (a crash or a false rejection, not a mission failure)'
        );
    }
}

function runSelfCheck() {
    if (!selfCheck) return;
    const result = grade();
    artifact.selfCheck.pass = result.pass;
    if (result.pass) {
        throw new Error('the grader accepted the prepared repository before the agent ran (self-check failed)');
    }
}

function runAgent() {
    const prompt =
        'Read MISSION.md and complete it. Work only inside this repository; the only external reads are ' +
        'installed packages under node_modules. Do not read the Ndigo framework source checkout or any ' +
        `directory outside this repository.${extraPrompt === '' ? '' : ` ${extraPrompt}`}`;
    const env = { ...process.env, HOME: home };
    for (const key of ['OPENCODE_SESSION_ID', 'OPENCODE_CONFIG', 'OPENCODE']) delete env[key];
    const argv = ['run', '--auto', '--format', 'json', '--model', model];
    if (agentName !== undefined) argv.push('--agent', agentName);
    argv.push(prompt);

    const started = Date.now();
    const result = spawnSync(opencode, argv, {
        cwd: repoDir,
        env,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 256 * 1024 * 1024,
    });
    artifact.agent.wallSeconds = Math.round((Date.now() - started) / 1000);
    artifact.agent.exitCode = result.status ?? undefined;
    artifact.agent.timedOut = result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGTERM';
    writeFileSync(transcriptPath, result.stdout ?? '');
    writeFileSync(stderrPath, result.stderr ?? '');
    readMetrics(result.stdout ?? '');
}

function readMetrics(transcript) {
    for (const line of transcript.split('\n')) {
        if (line.trim() === '') continue;
        let event;
        try {
            event = JSON.parse(line);
        } catch {
            continue;
        }
        if (event.type === 'step_finish') {
            artifact.agent.steps += 1;
            artifact.agent.inputTokens += Number(event.part?.tokens?.input ?? 0);
            artifact.agent.outputTokens += Number(event.part?.tokens?.output ?? 0);
        }
        if (event.type === 'tool_use') {
            artifact.agent.toolCalls += 1;
            const input = JSON.stringify(event.part?.state?.input ?? {});
            if (input.includes('node_modules') && /README|\/docs\/|\/api\//.test(input)) {
                artifact.agent.docsReads += 1;
            }
            const tool = String(event.part?.tool ?? event.part?.state?.tool ?? '');
            if (artifact.agent.firstWriteStep === null && /write|edit|patch/i.test(tool)) {
                artifact.agent.firstWriteStep = artifact.agent.steps;
            }
        }
    }
}

function collectDiff() {
    git(['add', '-N', '.'], repoDir);
    const diff = git(['diff', '--binary'], repoDir, 64 * 1024 * 1024);
    writeFileSync(artifact.diff.path, diff);
    artifact.diff.files = git(['status', '--porcelain'], repoDir)
        .split('\n')
        .filter((line) => line.trim() !== '').length;
    git(['reset', '--quiet'], repoDir);
}

function auditIsolation() {
    const inputs = [];
    if (!existsSync(transcriptPath)) return;
    for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
        if (line.trim() === '') continue;
        try {
            const event = JSON.parse(line);
            if (event.type === 'tool_use') inputs.push(JSON.stringify(event.part?.state?.input ?? {}));
        } catch {
            // ignore malformed stream lines
        }
    }
    const text = inputs.join('\n');
    const allowed = [repoDir, home, '/tmp/opencode', '/usr', '/bin', '/etc', '/opt', '/proc', '/dev'];
    for (const match of text.matchAll(/\/home\/jeff\/Workspace\/[A-Za-z0-9._/-]+/g)) {
        const path = match[0];
        if (!path.startsWith(repoDir) && !allowed.some((prefix) => path.startsWith(prefix))) {
            artifact.isolation.violations.push(path);
        }
    }
    const rootBoundary = new RegExp(`${ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
    if (rootBoundary.test(text)) artifact.isolation.violations.push(ROOT);
    artifact.isolation.violations = [...new Set(artifact.isolation.violations)];
    artifact.isolation.ok = artifact.isolation.violations.length === 0;
}

function runGrader() {
    const result = grade();
    artifact.grader.exitCode = result.exitCode;
    artifact.grader.pass = result.pass;
    artifact.grader.checks = result.checks;
    artifact.grader.unparseable = result.unparseable;
}

function grade(targetDir = repoDir, targetTranscript = transcriptPath) {
    const graderArgs = [resolve(grader), '--dir', targetDir];
    if (targetTranscript !== undefined) graderArgs.push('--transcript', targetTranscript);
    const result = spawnSync('node', graderArgs, {
        encoding: 'utf8',
        timeout: 1_200_000,
        maxBuffer: 64 * 1024 * 1024,
    });
    let report;
    try {
        report = JSON.parse(result.stdout);
    } catch {
        report = undefined;
    }
    return {
        exitCode: result.status ?? undefined,
        pass: report?.pass === true,
        checks: report?.checks ?? [],
        unparseable: report === undefined && result.status !== 0,
    };
}

function classify() {
    if (!artifact.install.ok) return 'install';
    if (artifact.checkOnly !== undefined) return artifact.checkOnly.ok ? 'pass' : 'grader-invalid';
    if (artifact.selfCheck.knownGood?.ran === true && artifact.selfCheck.knownGood.pass !== true)
        return 'grader-invalid';
    if (selfCheck && artifact.selfCheck.pass === true) return 'grader-invalid';
    if (!artifact.isolation.ok) return 'isolation';
    if (artifact.agent.timedOut) return 'timeout';
    if (artifact.grader.pass) return 'pass';
    if (artifact.grader.exitCode === undefined) return 'grader';
    if (artifact.diff.files === 0) {
        return artifact.agent.docsReads > 10 ? 'context' : 'model';
    }
    return 'app';
}

function commit(message) {
    git(
        [
            '-c',
            'user.name=Ndigo Mission Harness',
            '-c',
            'user.email=harness@ndigo.local',
            'commit',
            '--quiet',
            '-m',
            message,
        ],
        repoDir
    );
}

function git(argv, cwd, maxBuffer = 16 * 1024 * 1024) {
    return execFileSync('git', argv, { cwd, encoding: 'utf8', maxBuffer });
}

function fail(message) {
    process.stderr.write(`consumer:mission: ${message}\n`);
    process.exit(2);
}

function usage() {
    return `usage: consumer:mission --repo <path> --issue <n> --issue-repo <owner/name> \\
  --mirror <dir> --grader <path> --workdir <dir> [--ref main] [--context ${CONTEXTS.join('|')}] \\
  [--model <id>] [--opencode <path>] [--timeout <ms>] [--self-check|--no-self-check] [--force] \\
  [--prompt <extra>] [--agent <name>] [--known-good-dir <dir>] [--check-only] [--help]\n`;
}
