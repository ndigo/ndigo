/**
 * Shape validation for the consumer mission harness: the runner, its flags,
 * and at least one externally-owned grader must exist. The model run itself is
 * manual and never a CI gate.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const RUNNER = join(HERE, 'run.mjs');
const README = join(HERE, 'README.md');
const GRADERS = join(HERE, 'graders');

void test('the consumer harness has a runner and a README', () => {
    assert.ok(existsSync(RUNNER), 'missing run.mjs');
    assert.ok(existsSync(README), 'missing README.md');
});

void test('the runner documents the required flags', () => {
    const source = readFileSync(RUNNER, 'utf8');
    for (const flag of [
        '--repo',
        '--issue',
        '--issue-repo',
        '--mirror',
        '--grader',
        '--workdir',
        '--context',
        '--ref',
    ]) {
        assert.ok(source.includes(flag), `run.mjs does not mention ${flag}`);
    }
    assert.ok(source.includes('--self-check'), 'run.mjs does not mention --self-check');
    assert.ok(source.includes('--runs'), 'run.mjs does not mention --runs');
    assert.ok(source.includes('--summary'), 'run.mjs does not mention --summary');
});

void test('the harness ships at least one external grader', () => {
    const graders = readdirSync(GRADERS).filter((name) => name.endsWith('.mjs'));
    assert.ok(graders.length > 0, 'no graders under benchmarks/consumer/graders');
    for (const name of graders) {
        const source = readFileSync(join(GRADERS, name), 'utf8');
        assert.ok(source.includes('--dir'), `${name} does not accept --dir`);
        assert.ok(source.includes('process.exit(pass ? 0 : 1)'), `${name} does not exit on its verdict`);
    }
});

void test('the README points at the mirror command', () => {
    const source = readFileSync(README, 'utf8');
    assert.ok(source.includes('pnpm mirror:pack'), 'README does not build the mirror');
    assert.ok(source.includes('pnpm consumer:mission'), 'README does not show the run command');
    assert.ok(source.includes('--runs'), 'README does not document repeated runs');
    assert.ok(source.includes('--summary'), 'README does not document the matrix summary');
});
