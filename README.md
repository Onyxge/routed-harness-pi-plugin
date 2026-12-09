# Routed Harness

Reference build for TRP2 Week 1. The Pi plugin picks a model and reasoning effort for each call and delegates analysis sub-tasks under a readable routing policy. The evaluation compares it with pinned models on SWE-rebench. [Policy](POLICY.md) · [Design](DESIGN.md)

On 8 Dec 2026, the rules engine passed the `ASPP__pelita-875` tuning task through Harbor. The trace contains 10 decisions and a receipt. The router switched once, from Sol to Haiku, and all six Sol charges matched OpenRouter billing. See the [smoke run notes](runs/smoke/README.md#2026-12-08-routedpi-on-pelita-2026-12-08t09-43-25z_routed-pi-aspp__pelita-875).

The installed plugin includes the rules and Jev engines, plus fresh-context sub-tasks. Held-out evaluation is pending. [Smoke run notes](runs/smoke/README.md)

The Jev engine also passed the pelita tuning task through Harbor. Its advice was used on all five calls. Haiku stayed at low effort throughout, and the coding and classifier requests together cost $0.001597179 at the recorded rates. [Jev trial notes](runs/smoke/README.md#2026-12-08-jev-router-on-pelita-875)

Use `ROUTED_ENGINE=jev` for Best in the held-out evaluation. In the matched SQLGlot tuning pair, both engines passed all 16 verifier tests. Jev cost $0.013172420 including probes, and Rules cost $0.064039490. The choice is based on these tuning runs. [Matched comparison](runs/smoke/README.md#2026-12-08-matched-rules-and-jev-on-sqlglot-4569)

## Using the plugin

Build a container with the pinned Pi and the extension from the repository root.

```sh
make install
docker run --rm --network none routed-harness:pi-1.8.0 --version
```

`routed/auto` is a virtual model. Before each request, the plugin picks model A or B under `policy/policy.yaml` and prices staying and switching. Set `ROUTED_TRACE_DIR` to choose where `decisions.jsonl` and `route-explain.txt` go. The default is `~/.pi/agent/routed-traces/`. The trace includes an end-of-task receipt. In interactive Pi, `/route` explains the latest decisions and `/route off` pins model A.

`ROUTED_ENGINE` defaults to `rules`. Set it to `jev` to enable the paid TypeSafe classifier. The guarded runner supplies `TYPESAFE_API_KEY` only for those runs. Both engines use the same policy. The parent can ask `routed_subtask` to analyze a bounded question with a written spec in a fresh Pi process.

The extension implementation is this project's code. Its sub-task process pattern follows Pi 1.8.0's `examples/extensions/subagent`. The classifier integration uses Pi's public `classify()` API.

## Pinned versions

- Pi 1.8.0 (`@earendil-works/pi-coding-agent`), pinned in `plugin/package.json`. Harbor installs this version in each task container because the runner passes `--ak version=1.8.0`.
- Harbor 0.28.0, pinned in `eval/pyproject.toml` and `eval/uv.lock`.
- Dataset is `swe-rebench/swe-rebench-leaderboard`.

## Running one task on the staging server

The guard runs one task at a time, enforces resource and time limits, and cleans up by name. The `routed_eval.routed_pi:RoutedPi` adapter installs the extension into the task container and collects the trace with Harbor's agent logs. It inherits key delivery from `SafePi`, which uses a private file inside the container.

Harbor cleanup covers the task container and its attributable build cache. Images built separately with `make install` are outside that cleanup. For a disposable install check, use a unique `PI_IMAGE` tag and remove that image by tag after verification. Rebuilding under the same tag before removal can leave older images untagged.

```sh
cd eval
uv run --locked python -m routed_eval.guard \
  --label routed-pi-pelita --task '*ASPP__pelita-875' \
  --agent routed_eval.routed_pi:RoutedPi --model routed/auto --max-turns 100
```

This command makes paid model calls. Add `--keycheck` to verify key delivery and start the extension offline for $0. Keys come from the Git-ignored `.env` file. See [`.env.example`](.env.example) for the variable names. Each run gets a folder under `runs/smoke/`. Routed traces are under the trial's `agent/routed/` directory.

For a pinned baseline, select `routed_eval.safe_pi:SafePi` and pass `openrouter/openai/gpt-6.2-sol` for A or `anthropic/claude-haiku-5-5` for B. Keep the same turn cap for each configuration.

## Running a task list

From the repository root, preview the commands for the tuning list with no model calls.

```sh
make run CONFIG=Best TASKS=eval/tuning_tasks.txt LABEL=tuning-1 DRY_RUN=1
```

Set `CONFIG` to `A`, `B`, or `Best`. The two pinned models come from the policy. Best uses the rules engine by default. Give one SWE-rebench ID per line. Bare IDs, IDs prefixed with `swe-rebench/`, and Markdown list items are accepted.

Omit `DRY_RUN=1` for a paid run. The guard runs the list one task at a time and stops on a guard error or unverified trial. A verified test failure is recorded and the runner continues. The default cap is `MAX_TURNS=100`. Run the held-out batch on a separate machine from staging.

Harbor writes each trial under `runs/<label>/<config>/<task>/`. For Best, the runner adds the verified reward and pass/fail status to a copy of the decision trace under `traces/<label>/Best/`. The original Harbor logs stay with the trial. A label can group different configurations. Use `RESUME=1` to skip existing verified trials in an interrupted batch. An unverified trial needs inspection before a paid retry. Use a new label when intentionally repeating a configuration.

After all held-out trials have verified results under one label, generate the table offline.

```sh
make results LABEL=heldout
```

The builder checks that each configuration has exactly the IDs in `HELDOUT.md`. It reads Pi's saved token usage, Harbor's trial times and rewards, and Best's joined traces. Uncached input includes cache writes. Spend on failed trials counts toward cost per pass.

### Official held-out batch

On the separate Linux evaluation machine, install Docker with Compose and the locked Python environment with `uv sync --locked --project eval`. Put the program team's shared `HELDOUT.md` in the repository root unchanged. Set up the three provider keys from `.env.example` in a private `.env` file on that machine. The guard checks free disk, memory, host load, and container health for each task.

```sh
make heldout DRY_RUN=1
make heldout
```

The first command prints all three configurations with no model calls. The second runs pinned Sol, pinned Haiku, and Jev under the same label and produces `RESULTS.md` once the evidence checks pass. Use `make heldout RESUME=1` to reuse verified trials in an interrupted batch. Run the paid batch after approval.

To join the outcomes for a saved trial, pass the directory that holds its `result.json`.

```sh
uv run --locked --project eval python -m routed_eval.join_outcomes \
  path/to/trial --output path/to/joined.jsonl
```

## Tests

Run these from the repository root in separate shells. Both suites run without model calls.

```sh
cd eval && uv run --locked pytest -q
```

```sh
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --memory 1g \
  -v "$PWD:/repo:ro" -w /repo/plugin node:22-slim npm test
```

CI runs the Python tests, containerized plugin tests and a gitleaks secret scan on pushes and pull requests.

The sub-task integration check uses the installed Pi 1.8.0 in `plugin/node_modules`. It runs a parent and two child processes against a loopback fixture inside the container.

```sh
docker run --rm --network none --user "$(id -u):$(id -g)" --memory 1g \
  -e HOME=/tmp -e PATH=/repo/plugin/node_modules/.bin:/usr/local/bin:/usr/bin:/bin \
  -v "$PWD/plugin:/repo/plugin:ro" -v "$PWD/eval/checks:/repo/eval/checks:ro" \
  -v "$PWD/policy:/repo/policy:ro" -v "$PWD/prices:/repo/prices:ro" \
  node:22-slim node /repo/eval/checks/subtask-smoke.mjs
```

The check verifies that a routine spec goes to B, a protected path goes to A under F1, and Pi records both children's usage. A separate paid smoke test used a startup hook to dispatch those paths through live Haiku and Sol child processes. Each child answered and recorded usage in the parent session. [Loopback evidence](runs/smoke/2026-12-08_subtask-pi-loopback/summary.json) · [Live child evidence](runs/smoke/2026-12-08_subtask-pi-live/summary.json)

## Trainee walkthrough

Install the locked Python tooling once with `uv sync --locked --project eval`. The exercises below read recorded evidence and preview commands without making model calls.

### Prompt caching

Prefill reads the input before the model produces output. Provider prompt caching can reuse work on a matching prefix across calls. Read and write charges differ by model. In the brief's example, staying on a frontier model with 60,000 cached tokens costs `60,000 × 0.05 = 3,000` frontier-price token equivalents for the prefix. A cold write on a model one fifth as expensive costs `60,000 × 0.2 × 1.25 = 15,000`.

Replay the saved model and effort probe without model calls.

```sh
uv run --locked --offline --project eval python eval/checks/midrun_report.py \
  runs/smoke/2026-12-07T20-45-00Z_midrun-switch
```

1. In `alternate`, trace the first Sol and Haiku calls, then the return to each model. The same opening conversation produced 1,095 Sol cache-write tokens and 2,445 Haiku cache-write tokens. Both prefixes were reused on return.
2. In `effort`, follow Sol's cache rewrite after the medium-to-high change. In `effort-haiku`, compare Pi's effort selection and the provider's top-level field. Pi sends the effective Haiku effort in a message marker and keeps the prefix available.
3. Open pelita's decision log at call 7. The router estimated $0.00311790 to stay and $0.00306460 to switch. Haiku actually charged $0.00240420 on reported usage of 2 fresh input, 17,284 cache-write and 487 output tokens. Compare the estimated 24,028 Haiku prompt tokens with the reported 17,286. The gap shows the limits of using one tokenizer ratio for every prefix. [Saved decisions](runs/smoke/2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875/jobs/2026-12-08__09-43-30/ASPP__pelita-875__8Lidf6a/agent/routed/decisions.jsonl#L9)

Ask trainees to identify three moments that can make the cache cold. Then have them explain why a long warm prefix can make a cheap model expensive for one call.

### SWE-rebench through Harbor

1. Preview the exact task-list commands with `make run CONFIG=Best TASKS=eval/tuning_tasks.txt LABEL=walkthrough DRY_RUN=1`. Harbor runs the agent inside the task container and judges its patch with an independent verifier.
2. Read the oracle result to confirm that the known patch passes the verifier. Then open the no-model `plugin_start` trace to see where Harbor booted the extension. [Oracle trial](runs/smoke/2026-12-07T20-26-39Z_oracle-ipython__ipython-14982) · [Startup trial](runs/smoke/2026-12-08T09-38-50Z_routed-pi-keycheck)
3. Open the saved reframe B trial's `result.json` and `verifier/report.json`. Find reward 0, the failing target test and the passing regression checks. Look at `agent_execution` for elapsed agent time and `agent_result` for usage. The guard log records the resource checks. [Reframe B trial](runs/2026-12-08-tuning-reframe/B/reframe-hpc__reframe-3449/jobs/2026-12-08__13-33-08/reframe-hpc__reframe-3449__cr8NRHN)
4. Open the routed reframe trace. At call 11, G1 and D1 move A to B and E1 selects low effort. Find the projected stay and switch costs, the four foreign thinking blocks, the provider's effective effort and the verifier outcome attached to the decision. Reframe failed on all three single tuning trials. The three pelita configurations passed their tuning trials. The held-out comparison is needed to measure the tradeoff across tasks. [Joined reframe trace](traces/2026-12-08-tuning-reframe/Best/reframe-hpc__reframe-3449.jsonl) · [Routed pelita trial](runs/smoke/2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875)
