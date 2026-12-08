# Smoke runs

Setup checks, not graded runs. Nothing here goes into RESULTS.md.

## 2026-12-07 oracle run

Checks that Docker, the dataset, the task image and the repository's tests work on this machine.
The oracle applies the reference patch, so a pass says nothing about routing.

- Command, run from `eval/`:
  `uv run harbor run -d swe-rebench/swe-rebench-leaderboard -a oracle -i "*valohai__valohai-cli-321" -n 1 -o ../runs/smoke --quiet`
- Harbor 0.28.0, pinned in `eval/pyproject.toml` and `eval/uv.lock`.
- Task: `swe-rebench/valohai__valohai-cli-321`, task digest `sha256:94f1ba6f53b2904041afd1eb25d5130b2226246438eee21bed05fa9b9e4a8c09`.
  The issue was created on 2025-01-30, in SWE-rebench's 2025_01 split, so it is far older than any window the held-out list can come from.
- Result: reward 1.0. Both fail-to-pass tests passed, and the pass-to-pass tests still passed (`2026-12-07__17-31-18/.../verifier/report.json`).
- Time: 1 min 25 s in total. Environment setup (image pull and build) took 70 s, the oracle took 0.5 s and the tests took 4 s.
- Disk: free space went from 31 GB to 28 GB. Harbor deleted the task environment afterwards (`--delete` is the default), so every run pulls its image again.
- The task requests 1 CPU, 8 GB of memory and 16 GB of storage (`task.toml`).

## 2026-12-07 key-delivery check (`2026-12-07T18-33-41Z_keycheck`)

Free check that `routed_eval.safe_pi:SafePi` passes the OpenRouter key into the task container through a file, never on a host command line. No model is called.
- Command, run from `eval/`: `uv run python -m routed_eval.guard --label keycheck --task "*valohai__valohai-cli-321" --model openrouter/openai/gpt-6.2-sol --keycheck`
- Result: `keycheck.txt` in the container reads `present: OPENROUTER_API_KEY` and `keys_file_deleted`. In all 5 watchdog samples, no host command line contained the key.

## 2026-12-07 run (b): plain Pi on A (`2026-12-07T18-53-50Z_sol-A-smoke`)

- Command, run from `eval/`: `uv run python -m routed_eval.guard --label sol-A-smoke --task "*valohai__valohai-cli-321" --agent routed_eval.safe_pi:SafePi --model openrouter/openai/gpt-6.2-sol`
- Pi 1.8.0 ran Sol at thinking level medium. Reward 1.0.
- Size: 19 calls; 4 min 20 s end to end, of which the agent took 2 min 17 s.
- Cost: $0.1121419. OpenRouter's key usage (0 before), Harbor's `cost_usd` and Pi's own computed cost agree.
- Per-call billing is in `openrouter_generations.json`; every call was served by OpenAI.

## 2026-12-07 run (c): one classify() call (`eval/checks/classify-check.ts`)

- Run in a throwaway `node:22-slim` container with Pi 1.8.0. Only the TypeSafe key was passed in, through an owner-only env file that was deleted afterwards. The image was removed afterwards too.
- Result: `typesafe/jev-latest` answered `standard` (probability 1.0, confidence 1.0) in 211 ms, using 353 input and 33 output tokens. Pi records the cost as $0 because it has no catalog price for this model.

## 2026-12-07 oracle checks of the tuning tasks (`*_oracle-*`)

All 10 tasks in `eval/tuning_tasks.txt` passed with Harbor's oracle agent, which calls no model. Each check took 88 to 123 s, and disk returned to 30.9 GB after each. Results are in `eval/data/oracle_check.json`.

## 2026-12-07 mid-run model-change test (`2026-12-07T20-45-00Z_midrun-switch`)

Four short Pi sessions ran in a throwaway container (`eval/checks/midrun-switch.ts`). Per-call results are in `report.txt`; together they cost $0.014.

## 2026-12-07 A (Sol) on the three smallest tuning tasks (`*_A-*`)

Plain Pi on `openrouter/openai/gpt-6.2-sol`, with a 100-turn cap, run through the guard and SafePi. Billed costs come from OpenRouter's per-call records (`openrouter_generations.json`):

| Task | Result | Calls | Cost | Cache hits | Longest prompt | Agent time |
|---|---|---|---|---|---|---|
| ASPP__pelita-875 | pass | 13 | $0.0487 | 87% | 11,779 tokens | 41 s |
| tobymao__sqlglot-4569 | pass | 23 | $0.0843 | 93% | 15,142 tokens | 4 min 20 s |
| reframe-hpc__reframe-3449 | fail | 18 | $0.0937 | 90% | 18,514 tokens | 3 min 3 s |

All 54 calls were served by OpenAI.

## 2026-12-08 plugin live checks (`2026-12-08T08-12Z_plugin-live`)

The plugin's first runs with a real model. Pi 1.8.0 ran with the virtual model `routed/auto` in a throwaway `node:22-slim` container. Only the OpenRouter and Anthropic keys were passed in, through an owner-only env file that was deleted afterwards. There was no SWE-rebench task. One scripted prompt makes an edit, then clean calls, then asks for a change to `pyproject.toml`, which floor F4 protects.

- Command, inside the container: `pi -p --provider routed --model auto -e /repo/plugin/src/index.ts "<prompt>"`, with `ROUTED_TRACE_DIR` set to the output folder. The prompt is in each session file.
- Each run folder holds the Pi session, the decision records (`trace/decisions.jsonl`), the plain-text explanation (`trace/route-explain.txt`) and OpenRouter's per-call billing (`openrouter_generations.json`).

| Run | Calls (Sol / Haiku) | Cost | Same tokens priced as Sol | What it showed |
|---|---|---|---|---|
| run1 | 4 / 3 | $0.0076 | $0.0147 | Routing worked, but A did not repeat the held edit. The engine also asked for A on one trouble signal, and only N2 stopped it. |
| run2 | 4 / 3 | $0.0062 | $0.0107 | The engine fix held B on one signal. A still did not repeat the held edit, even with a reworded hold message. |
| run3 | 5 / 3 | $0.0064 | $0.0123 | With the hold rule stated in the system prompt, A repeated the edit and the task finished. |

What all three runs show:
- **Routing.** The task started on A (S1). D1 refused a step-down after 2 clean calls and allowed it after 3, so call 4 went to Haiku. B's write to `pyproject.toml` was held, and floor F4 sent the next call to A.
- **Cost records.** For all 13 Sol calls, the cost the plugin computed matches OpenRouter's bill exactly. Every Sol call was served by OpenAI.
- **Separate caches.** After four Haiku calls, Sol read 1,280 tokens from its own cache on the switch back (run3, call 7).
- **Estimates.** Across 22 calls, the estimate was off by $0.00021 on average and $0.00085 at most, with a median error of 16% of the call's cost. Over- and under-estimates cancel out (the mean signed error is −$0.00002). The errors come mostly from how many output tokens a call produced.
- **Spend.** All three checks together cost about $0.020: $0.0188 on Sol (OpenRouter) and $0.0015 on Haiku (Anthropic).

Fixes made between runs, with the unit tests that cover them:
- Engine 1 now holds the current model on one trouble signal. Two signals send the task to A, as U1 does.
- A held change is now explained in one line added to the system prompt (POLICY.md, floors). Models treat instructions inside a tool result as untrusted, so the hold message alone did not work.
