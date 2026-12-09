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

## 2026-12-08 RoutedPi startup check (`2026-12-08T09-38-50Z_routed-pi-keycheck`)

- Command from `eval/`: `uv run --locked python -m routed_eval.guard --label routed-pi-keycheck --task '*ASPP__pelita-875' --agent routed_eval.routed_pi:RoutedPi --model routed/auto --keycheck`
- Harbor 0.28.0 installed Pi 1.8.0 and the extension in the task container. Both provider keys reached the container, the private key file was deleted, and the watchdog found no key on a host command line in 10 samples.
- Pi started with empty input in offline RPC mode. Harbor collected the [plugin start record](2026-12-08T09-38-50Z_routed-pi-keycheck/jobs/2026-12-08__09-38-54/ASPP__pelita-875__PvAJTtm/agent/routed/decisions.jsonl), which records policy 0.3 and the rules engine. The run cost $0. The verifier returned 0 because the startup check leaves the task untouched.

## 2026-12-08 RoutedPi on pelita (`2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875`)

- Command from `eval/`: `uv run --locked python -m routed_eval.guard --label routed-pi-ASPP__pelita-875 --task '*ASPP__pelita-875' --agent routed_eval.routed_pi:RoutedPi --model routed/auto --max-turns 100`
- [Harbor's verifier report](2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875/jobs/2026-12-08__09-43-30/ASPP__pelita-875__8Lidf6a/verifier/report.json) records one fail-to-pass test and nine pass-to-pass tests, all passing. The agent took 39.6 s. The guarded run took 193 s end to end.
- The [trace](2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875/jobs/2026-12-08__09-43-30/ASPP__pelita-875__8Lidf6a/agent/routed/decisions.jsonl) contains one startup record, one decision per response ID (10), and the receipt. Calls 1–6 went to Sol. G1 and D1 moved call 7 to Haiku, where the task finished on call 10. The switch estimate was $0.00306 against $0.00312 to stay. The Haiku call used $0.00240 at listed rates. The receipt reports a 71.3% cache hit rate.
- The six Sol response IDs match [OpenRouter's billing records](2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875/openrouter_generations.json) and each amount agrees with the trace to within $0.000000001. All six went to OpenAI and cost $0.0345601. The four Haiku calls add $0.003398065 from Anthropic-reported usage at listed rates. The $0.037958165 total matches Harbor's cost. The previous pinned Sol smoke run passed for $0.0487452, so the routed run cost 22% less on this task. This is one run per configuration.
- The watchdog recorded 10 samples with no key on a host command line. Neither key appeared in the run artifacts.

## 2026-12-08 pinned Haiku on pelita

The first live run through the task-list runner used `make run CONFIG=B TASKS=<pelita-only-list> LABEL=2026-12-08-tuning-pelita MAX_TURNS=100`. The list contained only `ASPP__pelita-875`. SafePi ran Pi 1.8.0 with Haiku 5.5 at medium effort.

| Configuration | Harbor result | Calls | Agent time | Model cost (USD) |
|---|---|---:|---:|---:|
| [A · Pinned Sol](2026-12-07T20-48-44Z_A-ASPP__pelita-875/openrouter_generations.json) | Pass | 13 | 40.5 s | $0.048745200 |
| [B · Pinned Haiku](../2026-12-08-tuning-pelita/B/ASPP__pelita-875/jobs/2026-12-08__10-47-08/ASPP__pelita-875__vec8GyJ/result.json) | Pass | 8 | 30.9 s | $0.002354265 |
| [Rules router](2026-12-08T09-43-25Z_routed-pi-ASPP__pelita-875/jobs/2026-12-08__09-43-30/ASPP__pelita-875__8Lidf6a/agent/routed/decisions.jsonl#L13) | Pass | 10 | 39.6 s | $0.037958165 |

- B passed the fail-to-pass test and all nine pass-to-pass tests. Anthropic reported 18 uncached input tokens, 40,909 cache-read tokens, 7,811 cache-write tokens, and 1,934 output tokens. The cache hit rate was 83.9%. Pricing those tokens with `prices/prices.yaml` reproduces Harbor's cost exactly. Anthropic costs here use reported tokens at the recorded rates. Sol charges were checked against OpenRouter billing.
- The guard recorded 263 s end to end, including environment setup, verification, and cleanup. The agent times in the table are from Harbor's trial results. The table covers one task and one run per configuration.

## 2026-12-08 free OpenRouter model checks

The [API check](2026-12-08T12-11-00Z_free-models/api-tool-check.json) sent the same synthetic invoice task to named `:free` endpoints. Each successful first request had to call `lookup_invoice` with the correct ID. The second request returned the tool result and expected `1275` cents.

| Model | What happened |
|---|---|
| Nemotron 3 Ultra | Correct tool call and answer. Both requests returned usage and $0 cost. |
| Nemotron 3.5 Lightning | Correct tool call. Returned `10200` cents. |
| Nemotron 3.5 Super VL | Correct tool call. Returned `2040` cents. |
| Gemma 4 26B A4B | HTTP 429 on the first request. No task result. |
| Particle-1 | HTTP 429 on the first request. No task result. |

The [Pi selector check](2026-12-08T12-11-00Z_free-models/selector-result.json) used a temporary copy of policy 0.3. Only the two model IDs changed. The selector used reference prices from the non-free variants to exercise switch economics. Its receipt therefore gives a reference cost of $0.02433126, and OpenRouter reported **$0** for all seven calls.

The first request had 38,046 input tokens. After three calls on Ultra, G1 and D1 moved call 4 to Lightning. Cache reads changed from 35,072 tokens before the switch to 0 on the switch, then 38,016 on the next Lightning call. All six file tool calls succeeded, and Lightning returned the expected verification code. The [request log](2026-12-08T12-11-00Z_free-models/events.jsonl) records the model, reasoning effort, request bytes and token usage. Both models used the same OpenRouter connection for this test.

## 2026-12-08 Google, Requesty and OpenCode free provider checks

- **A · Gemini 4 Hydrogen direct from Google.** Google's `generateContent` returned HTTP 503 on the long test. The Interactions API completed both the short and long invoice tests. The long opening was 37,058 input tokens and the tool round trip returned the expected `1275` cents. The project was confirmed to be on the Free Tier. The paid reference price is $1.50 input and $7.50 output per million tokens. [Long request results](2026-12-08T12-37-10Z_free-provider-checks/google-hydrogen-long-interactions.json) · [Google reference pricing](https://aistudio.google.com/docs/pricing#gemini-4-hydrogen)
- **B · NVIDIA Nemotron 3 Ultra.** Requesty's named free route completed the invoice test with a 37,244-token opening and reported $0. Lightning on Requesty returned 429 on the long request and passed the short test at $0. The paid OpenRouter catalog shows $0.25 input and $2.00 output per million tokens for the same Ultra model. The two reference rates differ by 6× on input and 3.75× on output. [Requesty results](2026-12-08T12-37-10Z_free-provider-checks/provider-api-checks.json) · [Ultra reference pricing](https://openrouter.ai/nvidia/nemotron-3-ultra-550b-a55b/pricing)
- **OpenCode Console.** The current docs reserve free chat models such as `deepseek-v4.1-flash-free` for the OpenCode client. Other harnesses receive HTTP 403 for them even with a Console key. Pi can use a funded Console workspace or a Go subscription. From this host, even the Console page and public catalog returned a Cloudflare access-denied page. [OpenCode harness documentation](https://opencode.ai/docs/console/harnesses/)
- **Pi using Google and Requesty.** The selector opened on Hydrogen with 37,825 input tokens and switched to Requesty's Ultra on call 4. Six model calls and all six file operations succeeded. Call 7 received an upstream HTTP 429 before the agent could give the final answer. The receipt counts seven calls because the rejected response still carried a zero-usage record. [Selector result](2026-12-08T12-37-10Z_free-provider-checks/pi-requesty-result.json) · [Decision trace](2026-12-08T12-37-10Z_free-provider-checks/pi-selector-trace/decisions.jsonl)
- **Pi using Google and OpenRouter.** With Ultra's explicit OpenRouter free ID as B, the selector again switched on call 4. It recovered from one failed file read and returned the expected code on call 8. There were no model errors. Google used the confirmed Free Tier project, and every OpenRouter response reported $0. [Selector result](2026-12-08T12-37-10Z_free-provider-checks/pi-openrouter-alternate/result.json) · [Decision trace](2026-12-08T12-37-10Z_free-provider-checks/pi-openrouter-alternate/trace/decisions.jsonl)

## 2026-12-08 Pinned Haiku on reframe-3449

The guarded task-list run used B and a 100-turn cap. Harbor verified reward 0. The target `test_list_type` failed and all 11 regression checks passed. Pi made 25 calls in 72.0 s of agent time. The 343,468 prompt tokens include 321,563 cache reads (93.6% hit rate) and 21,853 cache writes, and there were 7,336 output tokens. Anthropic-reported usage at the recorded rates totals **$0.009620455**, matching Harbor. The guard completed in 209 s without a resource stop. [Guard and raw trial](../2026-12-08-tuning-reframe/B/reframe-hpc__reframe-3449)

## 2026-12-08 Rules router on reframe-3449

Harbor verified reward 0. The same target test failed and all 11 regression checks passed. The agent ran 16 calls in 100.3 s. Call 11 stepped from Sol at medium effort to Haiku at low effort under G1, D1 and E1. The trace counted four foreign thinking blocks and reported zero cache reads on the switch. The router estimated $0.003678375 for that call and the reported Haiku tokens cost $0.003643575.

The ten Sol calls cost $0.052054700, each matching its OpenRouter billing record. The six Haiku calls cost $0.005997525 at the recorded rates. The receipt and Harbor agree on **$0.058052225**. The joined trace includes the verifier outcome on all 16 decisions. [Guard, trial and billing](../2026-12-08-tuning-reframe/Best/reframe-hpc__reframe-3449) · [Joined decisions](../../traces/2026-12-08-tuning-reframe/Best/reframe-hpc__reframe-3449.jsonl)

## 2026-12-08 Jev router on pelita-875

The guard ran the approved Jev trial at a 100-turn cap. Its first preflight stopped at 24.8 GiB free before Harbor started. Removing the temporary verification images and their specific cache records restored 25.2 GiB and let the next preflight pass. Harbor then verified reward 1.0, with the target test and all nine regression tests passing.

All five coding decisions used Jev advice. At call 1, S1 accepted its B recommendation at confidence 0.9 and E1 selected low effort. All five coding calls ran on Haiku at low effort. The agent took 21.6 s. The median of five Jev probes was 183 ms. Harbor recorded $0.001512885 for the Haiku calls. The probes reported 2,007 input tokens, which cost $0.000084294 at the recorded TypeSafe rate. The offline collector and the plugin receipt agree on **$0.001597179** combined. [Raw trial and guard](../2026-12-08-tuning-pelita-jev/Best/ASPP__pelita-875) · [Joined decisions](../../traces/2026-12-08-tuning-pelita-jev/Best/ASPP__pelita-875.jsonl)

## 2026-12-08 Matched Rules and Jev on SQLGlot-4569

Both guarded trials used plugin 0.2.1, policy 0.3, the same source fingerprint and a 100-turn cap. Both passed the target test and all 15 regression tests.

| Engine | Coding calls | Switch to Haiku | Agent time | Coding cost | Probe cost | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Rules](../../traces/2026-12-08-tuning-sqlglot-rules/Best/tobymao__sqlglot-4569.jsonl) | 13 | Call 9 | 69.0 s | $0.064039490 | $0 | $0.064039490 |
| [Jev](../../traces/2026-12-08-tuning-sqlglot-jev/Best/tobymao__sqlglot-4569.jsonl) | 9 | Call 4 | 45.6 s | $0.013020380 | $0.000152040 | $0.013172420 |

All 11 Sol calls matched OpenRouter billing. Jev supplied advice for all nine decisions, with a median probe latency of 150 ms. Jev cost 79.4% less in this pair. Select it as Best for the held-out evaluation. Total spend on the approved pair was $0.077211910. [Rules trial and billing](../2026-12-08-tuning-sqlglot-rules/Best/tobymao__sqlglot-4569) · [Jev trial and billing](../2026-12-08-tuning-sqlglot-jev/Best/tobymao__sqlglot-4569)

## 2026-12-08 Fresh-context sub-task integration

The test ran the real Pi 1.8.0 parent loop and both child processes inside a container with external networking disabled. A loopback provider supplied five responses. The routine spec used B under T1 and the protected path used A under T1 and F1. The fixture checked that each child saw its written spec without the parent marker or tools. Both child outputs reached the parent and both usage records appeared in its session. Provider spend was $0. [Summary](2026-12-08_subtask-pi-loopback/summary.json) · [Trace](2026-12-08_subtask-pi-loopback/trace/decisions.jsonl)

## 2026-12-08 Live Sol and Haiku sub-task smoke

The test hook invoked the production tool twice in a containerized Pi 1.8.0 parent. The routine spec selected direct Haiku at medium effort under T1. The protected `auth/handler.py` spec selected Sol at medium effort through OpenRouter under T1 and F1. Both children returned the requested markers. Each made one request and added its reported usage to the parent session. The startup hook made zero parent requests.

Haiku's reported usage cost $0.000094525 at the recorded rate. Sol cost $0.000952, which matched the OpenRouter billing record. The total was **$0.001046525**. [Outcome](2026-12-08_subtask-pi-live/summary.json) · [Decisions](2026-12-08_subtask-pi-live/decisions.jsonl) · [Accounting](2026-12-08_subtask-pi-live/accounting.json)
