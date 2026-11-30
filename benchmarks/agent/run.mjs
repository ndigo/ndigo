#!/usr/bin/env node
/**
 * The agent eval runner: prepare a fixture copy, write the context variant,
 * run the agent over the task prompt, grade the result, and write one
 * fingerprinted artifact.
 *
 * The harness, fixtures, and graders are deterministic and validated by
 * `pnpm test:tooling`; the model run is manual (`pnpm bench:agent`) — never a
 * CI gate. A run succeeds only when the task's grader passes, never on the
 * agent's claim.
 *
 * Usage:
 *   pnpm bench:agent -- --task add-endpoint --context agents+skills --runs 3 [--model <id>] [--agent <name>] [--agent-command "<cmd>"] [--keep]
 *   pnpm bench:agent -- --self-check          # grade every untouched fixture; the grader must reject it
 */
import { spawnSync, execSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareFixture } from './lib/prepare.mjs';
import { prepareContext, CONTEXT_VARIANTS } from './lib/context.mjs';
import { runAgent } from './lib/agent.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = dirname(fileURLToPath(import.meta.url));
const TASKS_DIR = join(HERE, 'tasks');
const RESULTS_DIR = join(HERE, 'results');
const CLI_BIN = join(ROOT, 'packages', 'ndigo-cli', 'bin', 'run.js');

// --- args -------------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
};
const has = (name) => args.includes(name);
const selfCheck = has('--self-check');
const taskName = flag('--task');
const context = flag('--context') ?? 'none';
const runs = Number(flag('--runs') ?? 1);
const model = flag('--model');
const agentName = flag('--agent');
const agentCommand = flag('--agent-command');
const keep = has('--keep');
const timeoutMs = Number(flag('--timeout') ?? 1800000);

function fail(message) {
    process.stderr.write(`bench:agent: ${message}\n`);
    process.exit(1);
}

if (taskName === undefined && !selfCheck) fail('--task is required (or pass --self-check)');
if (!selfCheck && (runs < 1 || Number.isNaN(runs))) fail('--runs must be a positive integer');

function availableTasks() {
    return readdirSync(TASKS_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
}

// --- environment sanity -----------------------------------------------------
if (!existsCli()) fail('the CLI bin is missing — run `pnpm build` first');
function existsCli() {
    try {
        readFileSync(CLI_BIN, 'utf8');
        return true;
    } catch {
        return false;
    }
}
if (agentCommand === undefined) {
    const version = spawnSync('opencode', ['--version'], { encoding: 'utf8', timeout: 30000 });
    if (version.status !== 0) fail('`opencode` is not available — install it or pass --agent-command "<cmd>"');
}
if (!CONTEXT_VARIANTS.includes(context))
    fail(`unknown --context '${context}' — use one of ${CONTEXT_VARIANTS.join(', ')}`);

// --- self-check: the grader must reject the untouched fixture ---------------
if (selfCheck) {
    const names = taskName === undefined ? availableTasks() : [taskName];
    let failures = 0;
    // oxlint-disable-next-line no-await-in-loop -- tasks grade serially so failures stay readable
    for (const name of names) {
        const taskDir = join(TASKS_DIR, name);
        // oxlint-disable-next-line no-await-in-loop -- fixtures prepare one at a time
        const dir = await prepareFixture(taskDir, ROOT);
        try {
            const grade = runGrader(name, dir);
            const rejected = grade.report?.pass === false && grade.exitCode === 1;
            process.stdout.write(
                `self-check ${name}: grader ${rejected ? 'rejects the untouched fixture' : 'DID NOT reject it'}\n`
            );
            if (!rejected) failures += 1;
        } finally {
            if (!keep) rmSync(dir, { recursive: true, force: true });
        }
    }
    process.exit(failures === 0 ? 0 : 1);
}

// --- the real run -----------------------------------------------------------
if (runs < 1 || Number.isNaN(runs)) fail('--runs must be a positive integer');
mkdirSync(RESULTS_DIR, { recursive: true });
const stamp = new Date().toISOString().replaceAll(':', '').replaceAll('.', '-');
const artifactPath = join(RESULTS_DIR, `${stamp}-${taskName}-${context.replaceAll('+', '-')}.json`);
const transcriptDir = join(RESULTS_DIR, `${stamp}-${taskName}-${context.replaceAll('+', '-')}`);
mkdirSync(transcriptDir, { recursive: true });

const taskDir = join(TASKS_DIR, taskName);
const prompt = readFileSync(join(taskDir, 'task.md'), 'utf8');
const ndigoCommit = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const opencodeVersion =
    agentCommand === undefined
        ? (spawnSync('opencode', ['--version'], { encoding: 'utf8' }).stdout ?? '').trim()
        : 'custom';

const runResults = [];
for (let index = 1; index <= runs; index += 1) {
    process.stdout.write(`[${taskName}/${context}] run ${index}/${runs} — preparing fixture…\n`);
    // oxlint-disable-next-line no-await-in-loop -- runs are serial by design: one fixture copy and one model call at a time
    const dir = await prepareFixture(taskDir, ROOT);
    try {
        prepareContext(context, dir, CLI_BIN);
        process.stdout.write(`[${taskName}/${context}] run ${index}/${runs} — agent working…\n`);
        // oxlint-disable-next-line no-await-in-loop -- runs are serial by design: one model call at a time
        const agent = await runAgent({ cwd: dir, prompt, model, agentName, agentCommand, timeoutMs });
        const transcriptPath = join(transcriptDir, `run-${index}.jsonl`);
        writeFileSync(transcriptPath, agent.lines.map((line) => JSON.stringify(line)).join('\n'));

        process.stdout.write(`[${taskName}/${context}] run ${index}/${runs} — grading…\n`);
        const grade = runGrader(taskName, dir);
        runResults.push({
            run: index,
            pass: grade.report?.pass === true,
            checks: grade.report?.checks ?? [],
            gradeExitCode: grade.exitCode,
            agentExitCode: agent.exitCode,
            wallMs: agent.wallMs,
            toolCalls: agent.toolCalls,
            tokens: agent.tokens,
            lastError: agent.lastError,
            finalText: agent.finalText.slice(0, 2000),
            transcript: transcriptPath,
            workDir: keep ? dir : undefined,
        });
        process.stdout.write(
            `[${taskName}/${context}] run ${index}/${runs} — ${runResults.at(-1).pass ? 'PASS' : 'FAIL'} (${Math.round(agent.wallMs / 1000)}s, ${agent.toolCalls} tool calls)\n`
        );
    } finally {
        if (!keep) rmSync(dir, { recursive: true, force: true });
    }
}

const passes = runResults.filter((result) => result.pass).length;
const artifact = {
    schemaVersion: 1,
    task: taskName,
    context,
    model: model ?? 'configured',
    agent: agentName ?? 'default',
    agentCommand: agentCommand ?? 'opencode run --auto --format json',
    ndigoCommit,
    harness: { opencode: opencodeVersion, node: process.version },
    date: new Date().toISOString(),
    runs: runResults,
    summary: {
        runs: runResults.length,
        passes,
        passRate: passes / runResults.length,
        medianWallMs: median(runResults.map((result) => result.wallMs)),
        medianToolCalls: median(runResults.map((result) => result.toolCalls)),
    },
};
writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`);
process.stdout.write(`artifact: ${artifactPath}\n`);
process.stdout.write(renderMarkdown(artifact));
process.exit(passes === runResults.length ? 0 : 1);

/** Runs one task grader; captures its JSON report. */
function runGrader(name, dir) {
    const result = spawnSync(process.execPath, [join(TASKS_DIR, name, 'grade.mjs'), '--dir', dir, '--cli', CLI_BIN], {
        encoding: 'utf8',
        timeout: 600000,
    });
    let report;
    try {
        report = JSON.parse(result.stdout ?? '{}');
    } catch {
        report = {
            pass: false,
            checks: [],
            error: `grader produced no document: ${(result.stderr ?? '').slice(0, 400)}`,
        };
    }
    return { exitCode: result.status ?? -1, report };
}

/** The median of a list of numbers. */
function median(values) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) / 2)];
}

/** Renders the artifact's summary as Markdown. */
function renderMarkdown(result) {
    const lines = [
        '',
        `## ${result.task} — ${result.context}`,
        '',
        `pass@1: **${result.summary.passes}/${result.summary.runs}** · model: ${result.model} · commit: ${result.ndigoCommit}`,
        '',
        '| run | pass | wall | tools | tokens in/out |',
        '| :-- | :--- | :--- | :---- | :------------ |',
    ];
    // oxlint-disable-next-line no-await-in-loop -- rendering a serial table
    for (const run of result.runs) {
        lines.push(
            `| ${run.run} | ${run.pass ? '✓' : '✗'} | ${Math.round(run.wallMs / 1000)}s | ${run.toolCalls} | ${run.tokens.input ?? '-'}/${run.tokens.output ?? '-'} |`
        );
    }
    lines.push('');
    return lines.join('\n');
}
