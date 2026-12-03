# Consumer mission harness

Runs one agent mission against an **external repository** that installs the
packed `@ndigo/*` mirror. The monorepo is not in scope at run time: the agent
sees the repository, `node_modules`, `MISSION.md`, and the context variant.

This is the harness behind the consumer evidence in
[`ndigo-demo/REPORT.md`](https://github.com/ndigo/ndigo-demo/blob/main/REPORT.md).
A run succeeds only when an external grader passes; the agent's claim is not
the result.

## Prerequisites

```bash
pnpm mirror:pack --out /tmp/ndigo-mirror
```

`opencode` and `gh` must be authenticated. The harness gives the agent a fresh
`HOME` and an isolated working copy.

## Run

```bash
pnpm consumer:mission \
  --repo ~/Workspace/ndigo-demo \
  --issue 31 --issue-repo ndigo/ndigo-demo \
  --ref 46a9b7c \
  --mirror /tmp/ndigo-mirror \
  --grader benchmarks/consumer/graders/d4b.mjs \
  --context agents+skills \
  --workdir ~/Workspace/ndigo-runs/d4b-agents-skills
```

The mission body is read from the GitHub issue, written to `MISSION.md`, and
committed with the mirror overrides and the shared `allowBuilds` decisions
(`@scarf/scarf: false`, `esbuild: true`, `tsx: true`) before the agent starts.
The prepared commit, hidden context files, and agent changes are separate, so
the artifact can distinguish them.

## Repeated runs

`--runs N` repeats the same mission N times in one invocation. Each run gets
its own `run-<i>/` directory under `--workdir` (artifact, transcript, diff),
and the base directory gains `matrix.json` plus a printed summary line:

```bash
pnpm consumer:mission ... --runs 3 --workdir ~/Workspace/ndigo-runs/variance
```

```text
[consumer] matrix: 2/3 passed — classes: app=1, pass=2
```

The process exits `0` only when **every** run passed, so a variance run is a
gate, not a report. `--runs` cannot be combined with `--check-only`.

## Matrix summary

`--summary <dir>` walks any directory tree for `artifact.json` files (however
they were produced) and prints one row per run:

```bash
pnpm consumer:mission --summary ~/Workspace/ndigo-runs            # table
pnpm consumer:mission --summary ~/Workspace/ndigo-runs --json     # machine-readable
```

It exits `0` when every found artifact passed. Use it to compare contexts
(the D4b A/B) or to review a repeated-run matrix after the fact.

## Context variants

- `none` — hide `AGENTS.md` and the skill tree.
- `agents` — keep `AGENTS.md`, hide the skill tree.
- `agents+skills` — both, as shipped.

Hiding is a commit in the prepared repository, recorded in `artifact.json`
under `contextFiles`. The application code is identical across variants.

## Artifact

One `artifact.json` per run under `--workdir`, plus `transcript.jsonl`,
`stderr.log`, and `diff.patch` (the diff excludes `node_modules/`; a
collection failure is recorded as `diff.error` and the run still grades):

```json
{
    "task": { "issue": 31, "issueRepo": "ndigo/ndigo-demo", "title": "…", "ref": "46a9b7c" },
    "run": { "context": "agents+skills", "model": "…", "startedAt": "…", "finishedAt": "…" },
    "git": { "base": "…", "prepared": "…" },
    "contextFiles": { "variant": "agents+skills", "hidden": [] },
    "install": { "ok": true },
    "selfCheck": { "ran": true, "pass": false },
    "agent": { "steps": 0, "inputTokens": 0, "outputTokens": 0, "docsReads": 0 },
    "isolation": { "ok": true, "violations": [] },
    "grader": { "pass": true, "checks": [] },
    "failureClass": "pass"
}
```

Failure classes: `install`, `grader-invalid`, `isolation`, `timeout`,
`context` (no code and heavy documentation reads), `model` (no code), `app`
(code but grader checks fail), `grader` (unparseable result), `harness`.

## Known-good check

`--self-check` proves the grader rejects the prepared repository. That alone
cannot distinguish a real rejection from a crashing grader. Pass a prepared
post-mission checkout to prove the other direction:

```bash
pnpm consumer:mission ... --known-good-dir ~/Workspace/ndigo-runs/r1/repo --check-only
```

`--check-only` runs both directions and writes an artifact without invoking the
agent: the known-good checkout must **pass**, and the prepared repository must
**fail**. Use it after editing a grader.

## Graders

A grader is a Node script outside the agent-editable tree:

```bash
node grade.mjs --dir <repo> --transcript <jsonl>
```

It prints `{ "pass": boolean, "checks": [...] }` and exits `0`/`1`. The harness
runs it **before** the agent when `--self-check` is on (the default) and
refuses to trust a grader that accepts the untouched repository.

Declare every class **before** the first top-level `await`, or wrap the grader
body in `main()`. A class declared after an `await` has no initialized binding
when the resumed code reaches it (temporal dead zone), so the grader crashes
with `ReferenceError` and the run is invalid (R6). `--known-good-dir` catches
that class of failure; the hoisting rule prevents it.

## Validation

`benchmarks/consumer/validate.mjs` is part of `pnpm test:tooling`; it checks the
harness/grader layout. The model run is manual and is never a CI gate.
