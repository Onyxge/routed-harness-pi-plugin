# Routed Harness

Reference build for TRP2 Week 1. It is a Pi plugin that routes each LLM call and sub-task to a model and reasoning effort, under a policy a non-engineer can read. It also measures what that saves and costs on SWE-rebench tasks the plugin was not tuned on.

Status on 7 Dec 2026: the platform is pinned and smoke-tested, and the plugin itself is not written yet.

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

CI runs these tests and a gitleaks secret scan on every push.
