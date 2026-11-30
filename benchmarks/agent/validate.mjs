/**
 * Shape validation for the agent eval (`benchmarks/agent`): every task must
 * carry a prompt, a fixture, a manifest builder, and a deterministic grader.
 * Runs under `pnpm test:tooling` (`node --test`) — the model run itself stays
 * manual and is never a CI gate.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const TASKS = join(HERE, 'tasks');

/** The eval's task directories. */
function taskDirs() {
    return readdirSync(TASKS, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
}

void test('the agent eval ships at least one task', () => {
    assert.ok(taskDirs().length > 0, 'no tasks under benchmarks/agent/tasks');
});

for (const name of taskDirs()) {
    // node:test's `test()` returns a promise; the repo's tooling lane marks
    // the calls ignored (`void test`).
    void test(`task ${name} carries a prompt, fixture, manifest builder, and grader`, () => {
        const dir = join(TASKS, name);
        const prompt = readFileSync(join(dir, 'task.md'), 'utf8');
        assert.ok(prompt.trim().length > 40, 'task.md is too short to be a prompt');
        assert.ok(!/@ndigo\//u.test(prompt), 'task.md must not leak framework internals to the agent');
        assert.ok(
            !/\bndigo\s+(add|verify|inspect|routes)\b/u.test(prompt),
            'task.md must not name CLI verbs — the context variants carry them'
        );

        const stat = statSync(join(dir, 'fixture'));
        assert.ok(stat.isDirectory(), 'fixture/ is missing');
        assert.ok(readdirSync(join(dir, 'fixture'), { recursive: true }).length > 1, 'the fixture is empty');

        const manifest = join(dir, 'fixture-manifest.mjs');
        assert.ok(
            readFileSync(manifest, 'utf8').includes('export default'),
            'fixture-manifest.mjs must default-export the manifest builder'
        );

        const grader = readFileSync(join(dir, 'grade.mjs'), 'utf8');
        assert.ok(grader.includes('--dir'), 'grade.mjs must accept --dir');
        assert.ok(/process\.exit\(/u.test(grader), 'grade.mjs must exit 0/1');
    });
}
