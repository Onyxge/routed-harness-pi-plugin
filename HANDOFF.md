# Handoff, 8 Dec 2026 (after commit 3d4eaaf)

TRP2 Week 1 reference build, "The Routed Harness". It is a Pi 1.8.0 plugin that routes each model call between A (`openrouter/openai/gpt-6.2-sol`) and B (`anthropic/claude-haiku-5-5`) under `POLICY.md`, and it is evaluated on SWE-rebench through Harbor 0.28.0. The rules for working here are in `AGENTS.md`.

**Deadlines:** the interim is due **Wed 9 Dec 20:00 UTC**; the final is due **Sat 12 Dec 20:00 UTC**.
**Documents:** copies made on 8 Dec are in `docs/`.
- `docs/brief.md`: the challenge brief.
- `docs/interim.md`: due Wednesday, 30% of the grade.
- `docs/final.md`: due Saturday, 70% of the grade, with the rubric.
- `docs/build-plan.md`: the owner's plan, items I0.1–I7.3.
- `docs/findings-log.md`: everything learned so far, with sources.

The live versions win if they differ; the owner edits them online. Write new findings as rows at the end of the table in `docs/findings-log.md`, in the same four columns, and tell the owner. The owner copies them to the live log.

## Latest checkpoint, 8 Dec 2026

- I0.3 and I5.1 are complete. `make run` invokes the guarded adapter for A, B and Best. Best joins the outcome into a separate trace under `traces/`.
- The rules and Jev engines share a policy. The installed plugin includes T1, effort and cache estimation, request observation, and `/route` controls. `make install` and both tutorials are documented in the README. `make results LABEL=heldout` reads the exact shared list and checks the evidence before producing the report.
- Pelita passed as A, B and the initial rules-router smoke. Reframe failed on A, B and the rules-router tuning runs. The latest rules trial switched once to B with low effort. The complete evidence is under `runs/` and `traces/`.
- Jev passed the pelita Harbor trial and the matched SQLGlot comparison. Both SQLGlot engines passed all 16 verifier tests. Jev cost $0.013172420 including probes, and Rules cost $0.064039490. Use Jev as Best with `ROUTED_ENGINE=jev`; the plugin's default remains Rules for development. The program team's shared list and a separate evaluation machine are required for held-out execution. Paid runs and commits need the owner's explicit approval.
- `make heldout DRY_RUN=1` previews A, B and Best from the exact list. On the separate machine, `make heldout` runs the three configurations and generates the report. The integration check in `eval/checks/subtask-smoke.mjs` ran real Pi parent and child processes at $0. The routine spec used B, the protected path used A under F1, and both children's usage was recorded in the parent session.
- The approved live sub-task smoke verified direct Haiku and Sol through OpenRouter in two child requests, with no paid parent requests. Both returned the requested markers and recorded their usage in the parent session. Total cost was $0.001046525. [Live evidence](runs/smoke/2026-12-08_subtask-pi-live)

The implementation notes below record the earlier plan and debugging context.

## What exists and works

| Piece | Where | State |
|---|---|---|
| Policy 0.3, 18 rules | `POLICY.md`, `policy/policy.yaml`, `policy/policy.schema.json` | approved 8 Dec |
| Price table | `prices/prices.yaml` | reproduces OpenRouter's bill exactly |
| Plugin core | `plugin/src/` | works in Pi; 38 unit tests |
| Guarded Harbor runner and key-safe agent | `eval/routed_eval/guard.py`, `eval/routed_eval/safe_pi.py` | used for every run so far |
| Billing lookups | `eval/routed_eval/openrouter.py` (`usage`, `generations RUN_DIR`) | per-call cost, exact |
| Tuning list (10 tasks, all pass the oracle) | `eval/tuning_tasks.txt` | fixed; never tune on held-out tasks |
| Evidence and notes for each run | `runs/smoke/`, `runs/smoke/README.md` | |

**Plugin map** (`plugin/src`):
- `index.ts` registers the virtual model `routed/auto`. Its `route()` runs before every request, and it writes the decision records, the receipt, `route-explain.txt`, `/route` and `/route off`.
- `policy.ts` holds `decide()`: the order of the rules, with floors last.
- `estimator.ts` prices staying against switching, with a cache state per model.
- `signals.ts` reads the U1/D1 signals from tool results.
- `floors.ts` holds F1–F5.
- `engines/rules.ts` is engine 1.
- `trace.ts` writes the trace files.
- `config.ts` loads the policy and prices, with schema validation.

Environment variables:
- `ROUTED_TRACE_DIR` sets the folder for `decisions.jsonl`.
- `ROUTED_HOME` sets the repo root, which holds `policy/` and `prices/`.
- `ROUTED_ENGINE` chooses the engine (default `rules`).

**Measured facts to rely on:**
- Each model keeps its own cache across switches.
- Haiku counts 2.23 times Sol's tokens.
- An effort change empties Sol's cache but not Haiku's.
- Sol calls stayed on the OpenAI host.
- Models ignore instructions found inside a tool result; that is why the floor-hold rule is stated in the system prompt.
- Small tuning tasks on A cost $0.05–0.11 and take 13–23 calls.

**Spend:** OpenRouter $0.371 of $5; Anthropic under $0.01.

## Next steps, in order

### 1. I0.3: run the plugin through Harbor (`RoutedPi`)
Write `eval/routed_eval/routed_pi.py` with `class RoutedPi(SafePi)`, plus unit tests. What Harbor 0.28.0's Pi adapter (`.venv/.../harbor/agents/installed/pi.py`) does:
- `run()` builds the command `pi ... --provider <p> --model <id> <build_cli_flags()> ...`. Its `--extension` arguments come only from MCP and `max_turns`.
  **Plan:** override `build_cli_flags()` to append `--extension <remote>/plugin/src/index.ts`.
- `install()` runs `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@<version>` under nvm. After `super().install()`, upload the plugin with `environment.upload_*`, or the helper SafePi uses (`_upload_config_text`):
  - what to upload: `plugin/src`, `plugin/package.json`, `plugin/package-lock.json`, `policy/` and `prices/`;
  - then run `npm ci --omit=dev --ignore-scripts` in the uploaded `plugin/`, which installs only `ajv` and `yaml`; do not upload the host's `node_modules`.
- Set the environment for the run:
  - `ROUTED_HOME`: the uploaded root.
  - `ROUTED_TRACE_DIR`: `self.environment_logs_dir / "routed"`, so traces come back with Harbor's logs.
- The model is `-m routed/auto`, so the provider is `routed`.
  - Harbor's `model_connection.env` will not contain the OpenRouter or Anthropic key. RoutedPi must add both from `os.environ` to the env it passes. SafePi's `exec_as_agent` then moves them into the owner-only keys file.
  - Harbor's credential check may reject the provider `routed`. If it does, override `check_model_credentials` in RoutedPi; do not pass keys another way.
- In `guard.py`, map `PROVIDER_KEYS` for `routed` to **both** keys. Today it holds one key per provider.
- **Free check first:** `guard --keycheck --agent routed_eval.routed_pi:RoutedPi --model routed/auto`. Extend keycheck so it also checks that the plugin files and `node_modules/yaml` exist in the container.
- **Then one paid run:** the smallest tuning task, `--task "*ASPP__pelita-875" --max-turns 100`, about $0.05. Its A-only baseline is in `runs/smoke/2026-12-07T20-48-44Z_A-ASPP__pelita-875` (pass, $0.0487, 13 calls). Check that:
  - the trial's logs contain `routed/decisions.jsonl` with one record per call and a receipt;
  - `openrouter_generations.json` matches the plugin's Sol costs.
- Ask the owner before any paid run, and record the result in `runs/smoke/README.md` and the Findings Log.

### 2. Interim deliverables (due tomorrow, 20:00 UTC)
Read `docs/interim.md` in full; it is the requirement. In short:
- the Sim Hours world;
- at least 3 scenarios;
- `SOURCES.md`;
- `ADMISSION.md`;
- `PREDICTIONS.md`, with predictions that trace rules (rule ids from POLICY.md).

Candidate scenarios backed by measured evidence:
- step-down after clean calls (live check run3);
- a floor hold sending the edit back to A;
- the C1 projection trap: a first call's cache write projected over the whole task;
- per-model caches making a switch back to A cheap;
- an effort change on Sol costing a full cache rewrite.

### 3. Best on the tuning tasks, B on the tuning tasks
Then tune the values marked *guess* in POLICY.md (N2's 5, D1's 3, G1's 0.6). Only tuning tasks may be used.

### Later
- Engine 2 (Jev via `ctx.modelRegistry.classify`; the key works; about 0.2 s per call).
- Sub-task routing (T1).
- `eval/join_outcomes.py`: decision records joined with Harbor's test results.
- The results builder (I5.4). It must take compaction cost from billing, because Pi emits no response event for requests outside the task (X1).
- `DESIGN.md`. Related work: pi-jev-router and omp (both are in the Findings Log).
- CI for the plugin tests, at the end, per the owner.

## Gotchas
- `route()` receives `request.state` as undefined for `reason: "direct"`. Those requests never get a `message_end`.
- Pi's edit tool input is `{path, edits:[{oldText,newText}]}`.
- In Harbor, `rg` is often missing from task containers; that is excluded from U1.
- OpenRouter's usage counter lags by minutes, so use the per-generation records.
- BuildKit keeps base images in its build cache, reported as 0 B. The guard prunes the task's records, children first.
