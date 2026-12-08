# Routed Harness

Reference build for TRP2 Week 1. It is a Pi plugin that routes each LLM call and sub-task to a model and reasoning effort, under a policy a non-engineer can read. It also measures what that saves and costs on SWE-rebench tasks the plugin was not tuned on.

Status on 8 Dec 2026: the plugin core works in Pi, and it has not yet run on a SWE-rebench task.
- `route()` decides under `POLICY.md`, prices staying against switching, and writes one decision record per call.
- Engine 1 (rules) is the only engine so far.
- Three short live checks are recorded in `runs/smoke/README.md`.

## Using the plugin

    pi --provider routed --model auto -e plugin/src/index.ts

`routed/auto` is a virtual model: before each request the plugin picks model A or B under `policy/policy.yaml`. Decision records go to `$ROUTED_TRACE_DIR/decisions.jsonl`, or `~/.pi/agent/routed-traces/` when that variable is not set. A receipt is written when a task ends, and `route-explain.txt` holds the same decisions in plain sentences. In Pi, `/route` explains the latest decisions and `/route off` pins model A. `ROUTED_ENGINE` chooses the engine; `rules` is the default and so far the only one.

## Pinned versions

- Pi 1.8.0 (`@earendil-works/pi-coding-agent`), pinned in `plugin/package.json`. Harbor installs this version in each task container because the runner passes `--ak version=1.8.0`.
- Harbor 0.28.0, pinned in `eval/pyproject.toml` and `eval/uv.lock`.
- Dataset: `swe-rebench/swe-rebench-leaderboard`.

## Running one task on the staging server

Every run goes through two pieces of our code:
- `routed_eval/guard.py` applies the server's safety rules: one task at a time, a memory cap, disk limits, a time limit, and cleanup by name.
- The `routed_eval.safe_pi:SafePi` agent passes API keys into the task container through a file, so they never appear on a host command line.

    cd eval
    uv run python -m routed_eval.guard --label <name> --task "*<task-id>" --model <provider/model>

Keys come from `.env`, which git ignores; `.env.example` lists their names. Each run writes its folder under `runs/smoke/`, and `runs/smoke/README.md` records what each run showed.

## Tests

    cd eval && uv run pytest -q tests
    cd plugin && npm test          # Node 22.19 or later; no model is called

CI runs the Python tests and a gitleaks secret scan on every push. The plugin tests are not in CI yet.
