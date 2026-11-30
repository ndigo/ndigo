# Agent eval

A model-in-the-loop eval for Ndigo's authoring story: given the framework's
managed context (and nothing else), can an agent complete a realistic task
and prove it — and how much does the context change the result?

**The model run is manual (`pnpm bench:agent`), never a CI gate.** The
harness, fixtures, and graders are deterministic and validated by
`pnpm test:tooling`; a run succeeds only when the task's grader passes, never
on the agent's claim.

## Layout

```text
benchmarks/agent/
  README.md                this file — methodology + boundary
  run.mjs                  the runner (prepare → context → agent → grade → artifact)
  validate.mjs             shape validation, wired into `pnpm test:tooling`
  lib/
    prepare.mjs            copy the fixture, render its manifest, install
    context.mjs            the context variants
    agent.mjs              invoke the agent command, parse its JSONL stream
  tasks/<id>/
    task.md                the prompt (user voice, no framework hints)
    fixture/               a small, installable Ndigo app
    fixture-manifest.mjs   the app manifest; the runner rewrites workspace specs
    grade.mjs              deterministic assertions (exit 0 pass / 1 fail)
  results/                 per-run artifacts (gitignored)
```

## Commands

```bash
pnpm bench:agent -- --self-check                 # the grader must reject every untouched fixture
pnpm bench:agent -- --task add-endpoint --context agents+skills --runs 3
pnpm bench:agent -- --task add-endpoint --context none --model lmstudio/ornith-1.5-35b-a3b
```

Flags: `--model <id>`, `--agent <name>` (harness-level), `--agent-command
"<cmd>"` (any CLI agent; default `opencode run --auto --format json`),
`--timeout <ms>`, `--keep` (keep the work copy for debugging). `pnpm build`
must have run first — the fixtures run against the checkout's built packages.

## Methodology

- **Context variants** — `none` (untouched fixture), `agents` (the managed
  `AGENTS.md` block only), `agents+skills` (block + shipped skills). The
  difference between variants is the measured effect of the context.
- **Grading** — each task's `grade.mjs` runs deterministic checks: the app's
  own test suite, the route registry, and a wire-level probe where the task
  serves traffic. A failing agent produces a failed grade, not a partial pass.
- **Metrics** — pass@1 over `--runs N`, wall time, tool-call count and token
  counts parsed from the harness's JSONL stream (when it reports them), plus
  the full transcript path for inspection.
- **Artifact** — one JSON document per invocation under `results/`, recording
  the task, context, model, agent command, Ndigo commit, harness versions,
  per-run results, and a pass@1 summary with a Markdown table on stdout.
  Publish through `BENCHMARKS.md`, which states the boundary.

## Boundary

A number from this eval includes the model, the harness (`opencode`), the
task fixture, and the Ndigo version under test. It is evidence at a point in
time, not a framework constant: report it with the model, harness version,
and commit named, and never compare across surfaces (CLI vs MCP) or across
models without re-running both sides. UI-specific benchmarks
(#555) and the UI SDK testing kit (#553) stay out of scope.
