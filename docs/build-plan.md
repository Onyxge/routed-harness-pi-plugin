# TRP2 Week 1 Routed Harness: Build Plan and Engineering Checks

Dec 7, 2026 · @Y

## Purpose and sources

We build our own reference version of the Week 1 Routed Harness, at the bar the Final rubric scores 5, so we can teach it and grade against it. The plan follows the docs as edited on 7 December 2026.

Plan approved by Y on 7 December 2026.

Sources read:

- [TRP2 Week 1: The Routed Harness (brief)](https://docs.google.com/document/d/1jN0K7cnK_Dl5Hf1Frg0Z6ULxT2phZUtd-Wlo1GI7Dxg/edit): problem, requirements R1 to R9, how you prove it.
- [TRP2 Week 1 Interim](https://docs.google.com/document/d/146QrjFYbXO2lkjyM84nEe7hzN2JbUxOl1VpiKQpd7t8/edit): Sim Hours world, three scenarios, PREDICTIONS.md. Due Wednesday 20:00 UTC, 30%.
- [TRP2 Week 1 Final](https://docs.google.com/document/d/1oVZg6Ht9IUQW7t57pdPRaD3J2yZXUogVxVaNzrAe1e8/edit): ten deliverables and an eight-row rubric. Due Saturday 20:00 UTC, 70%.
- [TRP2 Curriculum: The Gym](https://docs.google.com/document/d/1fKHEtpNscJIjsKqr8FuW_atXfTmTYGwo8aG-rAtQV6g/edit): the delivery loop, code confidence, agentic correctness.
- The Week 0 codebase rubric on tenx (smart rubric 136), which we used to rank trainee repos. Its software-engineering and documentation rows set our code standard here.

What the 7 December edits settled: only configurations A, B and Best are required; the held-out task ids are one shared list from the program team by Friday; repeat runs, confidence intervals, REPLAY.md and the injection test are no longer required.

### Decisions log

| Date | Decision | Why |
| --- | --- | --- |
| 7 Dec 2026 | Graded runs (A, B, Best) use API keys only: Anthropic API key direct, a second provider through OpenRouter, Jev on its own key | Per-token prices for "cost at the prices you paid"; no subscription rate limits mid-batch; no personal account tokens inside task containers |
| 7 Dec 2026 | Subscription logins (Claude, ChatGPT/Codex) are for exploration only | Claude subscription use in third-party harnesses is billed per token from extra usage anyway, and Anthropic's terms on it have changed several times this year |
| 7 Dec 2026 | Engine 1 is rules (no LLM); engine 2 is Jev | R2 needs one engine with no LLM |
| 7 Dec 2026 | Routing between calls uses Pi's virtual model (`pi.registerVirtualModel`), as found in the installed Pi 1.8.0 | Pi calls our `route()` before every request and records which model answered |
| 7 Dec 2026 | SWE-rebench runs do not run on the staging server | It hosts staging services and has 31 GB of disk free after the 7 Dec cleanup: enough for smoke runs, not for the batch; runs need about 30 GB and 4 GB of memory per task |

## Before we code: setup checklist

Before any plugin code, we need two provider API keys, a Docker machine, Pi and Harbor installed and pinned, the Pi source to read, and an empty repo with the layout below. No OAuth is needed except GitHub: we use API keys, not chat subscriptions, because graded runs need the per-call cached and uncached token counts and published API prices.

### Accounts and keys

- [x] Graded runs: an Anthropic API key and an OpenRouter key for the second provider, each a separate key with a spend cap, used only for Harbor runs. The dearest model must cost at least 3 times the cheapest per token.
- [x] Jev: in hand, on its own key. Pi 1.8.0 already has the recommend-only call, `ctx.modelRegistry.classify()`; see Engine 2.
- [x] A GitHub account and a new repo for the build; trainees will need the same.
- [x] Ask the program team which providers and token budget they fund (open question in this doc).

Exploration (manual Pi sessions, Monday to Thursday) may use the Claude and ChatGPT/Codex subscription logins. Those tokens live in `~/.pi/agent/auth.json`, so they never enter a Harbor container. Anything that loads our plugin runs in a container with a capped key, never next to those logins.

Usage is tracked in four places that should agree: the Anthropic console, the OpenRouter dashboard, the Jev account, and our own ledger in runs/ and traces/. Pi's `/session` command splits a session's cost by model.

### Machine

- [x] Docker installed, at least 4 GB memory per task container, about 30 GB free disk.
- [x] Node.js 22.19 or newer, for Pi and the plugin.
- [x] Python 3.12 or newer and `uv`, for Harbor and the eval scripts.

### Tools to install and pin

- [x] Pi: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`; record the exact version.
- [x] Harbor: `uv tool install harbor==0.28.0`; record the version from `harbor --version`.
- [x] Smoke test: `harbor run -d swe-rebench/`` swe-rebench-leaderboard -a pi  ``-m <provider/model> --ak version=1.8.0 -l 1` on one task, with keys passed through `--ae`.

### Code to fetch and read

- [x] Pi source: [github.com/earendil-works/pi](https://github.com/earendil-works/pi). Read `packages/coding-agent` (the agent loop) and the [extension docs](https://docs.pi.dev/latest/extensions): `pi.setModel`, `model_select`, `before_provider_request`.
- [x] Pi extension examples in `packages/coding-agent/examples/extensions`. Confirmed in Pi 1.8.0: `subagent` runs each child as a separate `pi --mode json -p --no-session` process.
- [x] [pi-jev-router](https://pi.dev/packages/pi-jev-router?name=jev) source, to read and credit, not to install unreviewed.
- [x] Provider caching pages (linked in Tutorial sessions) for the price table.

### Safety before the first run

- [x] Pi runs only inside a container, never on a machine holding personal keys or credentials.
- [x] Keys live in `.env` (git-ignored), with a committed `.env.example` listing the variable names only.
- [x] A secret scanner (for example gitleaks) runs in CI from the first commit.

### Decisions to make before code

- [x] The model pool: which two providers and models, A's strongest model, B's cheapest.
- [x] Engine 2: decided, Jev through OpenRouter (see Engine 2 below). Engine 1 stays the rules engine with no LLM, as R2 requires.
- [x] Policy v0: the sensitive paths, floors and cost ceiling we start from.
- [ ] The tuning task list, drawn from SWE-rebench tasks that cannot be in the shared held-out list.

### Engine 2: Jev through OpenRouter

Pi 1.8.0 can ask Jev for advice without running a coding model: `ctx.modelRegistry.classify()` sends Jev typed questions and returns each answer with probabilities. Pi's `jev-router.ts` example calls it with `typesafe/jev-latest` on a TypeSafe key. That is our recommend-only call; the OpenRouter probe below is the fallback if classify is not open to our key.

- **Fallback, how it is called:** model `typesafe/jev-router` on OpenRouter, with the header `X-OpenRouter-Metadata: enabled`. The `jev-router` entry in `openrouter_metadata` returns `resolved_models`, candidates with model, effort, tier and estimated cost, and a `reason`.
- **Fallback probe, not the real call:** send a short request with the session features and the current task summary, with output capped at a few tokens. Read Jev's chosen model and effort from the metadata and discard the text. The policy then decides, the estimator prices the switch, and Pi makes the real call.
- **Candidates:** with classify(), the question offers only the models the policy allows, so Jev answers among them. On the fallback probe, pass our allowed pool as `models`, and the models below a floor as `excluded_models`, which Jev treats as a hard restriction. The policy still applies floors after Jev answers.
- **Confidence:** `classify()` returns a probability for each answer, which is the confidence. Only the fallback probe needs one derived from the candidate list.
- **Cost and delay:** each probe is a paid call and adds latency. Log both; they count in Best's cost and wall-clock time. Pi has no catalog price for TypeSafe's direct `jev-latest`, so price it from TypeSafe's sheet and record it with `pi.appendUsage()`.
- **Injection risk:** Jev reads task text, and the brief cites a test where one injected sentence moved its choice on 73.5% of tickets. This is why the floors are applied after Jev, and why the probe gets features and a summary rather than raw ticket text.
- **Start from:** Pi 1.8.0 ships a \`jev-router.ts\` extension example, and pi-jev-router calls Jev once per session. Read both before writing engine 2, and check whether your Jev key offers a recommend-only call that removes the need for a probe.

**Two provider paths in graded runs.** Anthropic goes direct through Pi's own Anthropic provider; the second provider goes through OpenRouter. They behave differently, so the mid-run test (I0.2) and the estimate-versus-actual check run on both paths:

- **Direct Anthropic:** Pi 1.8.0 sends only the new messages by default, so prefix size is read from Pi's context, not from the outgoing request.
- **OpenRouter:** prompt caching passes through, and usage reports `cached_tokens` and `cache_write_tokens`. Let Pi send the session id, not our plugin (`compat.sessionAffinityFormat: "openrouter"` in models.json sends `x-session-id`) so follow-up calls stick to one provider and keep the cache warm; a manual `provider.order` turns that off. Record OpenRouter's prices in the price table, since those are the prices we pay.

### Repo layout

The plugin is TypeScript because Pi extensions are; the eval scripts are Python because Harbor is. Paths are our proposal; file names in capitals are required by the Final.

```text
routed-harness/
  README.md  POLICY.md  DESIGN.md  RESULTS.md  FAILURES.md
  CLAIMS.md  KNOWN_GAPS.md  MEMO.md  PREDICTIONS.md  HELDOUT.md
  Makefile  Dockerfile  .env.example  .gitignore
  policy/
    policy.yaml          # the rules a non-engineer reads
    policy.schema.json   # validated on load
  prices/
    prices.yaml          # per model: prices, cache lifetime, source, date
  plugin/                # the Pi extension (TypeScript)
    package.json
    src/
      index.ts           # registers hooks and commands
      engines/           # engine.ts (interface), rules.ts, jev.ts
      policy/            # load.ts, decide.ts (floors applied last)
      economics/         # cache_state.ts, estimator.ts
      routing/           # virtual_model.ts, subtask.ts, signals.ts
      observe/           # trace.ts, route_cmd.ts, receipt.ts, off_switch.ts
    test/
  eval/                  # Harbor runner and reports (Python)
    run_config.py        # A, B or Best on a task-id list
    harbor_agent.py      # Harbor's Pi agent + our plugin (--extension)
    join_outcomes.py     # adds Harbor's test result to each decision record
    build_results.py     # RESULTS.md from runs/ and traces/ only
    brier.py             # PREDICTIONS.md vs FAILURES.md
    tuning_tasks.txt
  runs/                  # Harbor output per config and task
  traces/                # JSONL decision records
  interim/
    world/  ADMISSION.md  SOURCES.md
  .github/workflows/ci.yml   # tests, schema checks, secret scan
```

## Architecture

The engine only advises; the policy decides, the estimator prices the switch, and every decision becomes one JSONL record.

&#91;embedded content: one routing decision · 6 steps and its record\]

In code, routing between calls lives in a Pi virtual model: Pi calls our \`route()\` before every request, and engine, policy and estimator all run inside it. Selecting a real model is the off switch. Sub-tasks take the same path, but the child runs as a separate Pi process from a written spec in a fresh context, which is a cheap moment to switch because its cache is cold.

## Build plan: eight workstreams

The build splits into eight workstreams. W1 to W4 are the plugin, W5 is the evaluation, and W6 and W7 are the interim and the written claims.

1. **W0 Platform and sandbox.** Pin Pi (`@earendil-works/pi-coding-agent`) and Harbor, run everything in a container with no personal keys, and run one SWE-rebench task end to end with Harbor's oracle agent and with plain Pi. Settle the model pool: two providers, the dearest at least 3 times the cheapest per token. Test whether `pi.setModel` during a run takes effect at the next LLM call, and write down how.
2. **W1 Policy and engines.** A policy file a non-engineer can read, a loader that validates it, one `Engine` interface, a rules engine with no LLM, and a second engine (Jev, a hosted decision model called through `classify()`). The policy applies its floors after the engine answers, so task text can never push a tier below a floor.
3. **W2 Switch economics.** A price table per model (input, output, cache read, cache write, cache lifetime), a cache-state tracker (prefix size, time since last call, compaction seen), and a stay-versus-switch estimator called before every model change. After each call, the reported cached and uncached tokens are logged next to the estimate.
4. **W3 Routing levels and context integrity.** Level 1 routes between LLM calls in one session. Level 2 hands a sub-task to a fresh context with a written spec, starting from Pi's sub-agent extension example. Session signals (failed command, failing tests, repeated edits to one region, turns without progress) drive step-up, with an explicit step-down rule. The plugin never rewrites the request outside a sub-task, and treats compaction as a cache reset.
5. **W4 Observability and control.** One JSONL decision record per decision, a `/route` command that explains recent decisions in plain words, an end-of-task receipt (model mix, cost, cache hit rate, estimated cost of staying pinned to A), and one off switch that pins Pi to a single model.
6. **W5 Evaluation.** A Harbor runner for A, B and Best over a list of task ids, a tuning loop on tasks outside the held-out list, then the held-out runs once the shared list arrives. A results builder computes RESULTS.md only from `runs/` and `traces/`.
7. **W6 Interim: Sim Hours world.** Copperline's agent platform as a Sim Hours world, at least three admitted scenarios (one inside the plugin, one from Pi or a provider), SOURCES.md, ADMISSION.md and PREDICTIONS.md.
8. **W7 Reports and claims.** POLICY.md, DESIGN.md (two pages at most), FAILURES.md, CLAIMS.md, KNOWN\_GAPS.md and the one-page MEMO.md, each figure traced to a file and line.

## Implementation breakdown

Every implementation below maps to a brief requirement (R1 to R9) or a Final deliverable (D1 to D10), and has a done-when we can check. Proposed repo paths are ours, not the brief's.

| ID | Implementation | Sub-implementations | Covers | Done when |
| --- | --- | --- | --- | --- |
| I0.1 | Pinned platform | Pi version pinned in `package.json`; Harbor version and Pi adapter named; Dockerfile; `make install` installs the plugin into that Pi; the runner always passes `--ak version=1.8.0`, since Harbor installs Pi `@latest` without it | R9, D1 | A clean container installs and runs with one command |
| I0.2 | Mid-run model-change test | Script that calls `pi.setModel` between two LLM calls, plus a virtual model whose route() alternates two models; checks which model answered each call, that route() ran before every request, and the cache tokens after each switch, on both provider paths | R9, D3 | DESIGN.md states the finding and the test, with a trace |
| I0.3 | Plugin-loaded proof | A plugin-start record written in a Harbor run; Harbor 0.28.0's Pi adapter passes `--extension` only for its own extensions, so our agent class subclasses it, installs the plugin and adds the flag | R9 | One Harbor trace shows the plugin loaded |
| I1.1 | Policy file and loader | `policy.yaml` with version, allowed models, cost ceiling per task, latency target, sensitive-path floors (`payments/`, `auth/`), step-up, step-down and no-switch rules, including never switching to a model whose context window is smaller than the conversation (Pi would compact first); floors widened to paths SWE-rebench repos actually have (security, crypto, migrations, CI config); schema validation on load | R1, D2 | A bad policy file fails to load with a clear error |
| I1.2 | Engine interface | `suggest(features) -> {model, effort, confidence, reason}`; engine chosen by config only | R2 | Swapping engines changes no policy code |
| I1.3 | Engine 1: rules | Deterministic rules on session features, no LLM | R2 | Unit tests cover every rule |
| I1.4 | Engine 2: learned or hosted | Jev through Pi's `classify()` (typed answers with probabilities), or the OpenRouter probe if classify is not open to our key; falls back to engine 1 on error or timeout | R2 | Same interface, tested behind it |
| I1.5 | Policy decision with floors | `decide(engine_advice, state)` applies allowed models, ceilings, no-switch rules, then floors last; sets effort explicitly on every switch, and the trace records the level Pi dispatched, since Pi clamps it to each model | R1 | A test proves no advice drops a sensitive task below its floor |
| I2.1 | Price table | Per model: input, output, cache read, cache write, cache lifetime, with source URL and date | R3 | Prices cite the provider page |
| I2.2 | Cache-state tracker | Prefix tokens read from Pi's context (not the outgoing request), last-call time, Pi's cache warming (on by default), compaction seen | R3, R5 | Cold after lifetime with no warming, or after compaction, tested |
| I2.3 | Stay vs switch estimator | Cost of next call staying vs switching, including the cache-write premium | R3 | The brief's 60k-token example reproduces 3,000 vs 15,000 |
| I2.4 | Usage reconciliation | After each call, log reported cached and uncached tokens next to the estimate | R3 | Every switch record has both numbers |
| I3.1 | Level 1: between calls | Pi virtual model: `route()` runs before every request; switch only via the policy decision | R4 | Traces show call-level switches |
| I3.2 | Level 2: sub-tasks | Sub-agent from Pi's extension example; a written spec (goal, files, findings, constraints, done-when) instead of the history; the child runs as a separate Pi process, so its tokens are recorded with `pi.appendUsage()` | R4, R5 | Trace shows the spec sent and its token size |
| I3.3 | Session signals | Failed command, failing tests, repeated edits to one region, turns without progress | R6 | Each signal has a detector and a test |
| I3.4 | Step-up and step-down rules | Step up on two signals; step down after N clean turns (N is set in POLICY.md; start at 3 and tune it on the tuning set) when the estimator shows the switch pays back over the expected remaining calls (with Pi's cache warming on, cold moments mid-task are rare) | R6 | Both rules in POLICY.md and in code |
| I3.5 | Context integrity guard | No request rewriting outside sub-tasks; switch records note dropped thinking blocks; compaction resets cache state | R5 | A test fails if our `before_provider_request` handler returns a value, or if Pi's context (read through the `context` event) changes earlier messages outside a sub-task, compaction or switch |
| I4.1 | Decision records | One JSONL line per decision: engine inputs and output, rule fired, stay and switch estimates, reported usage, outcome | R8, D6 | Schema-checked; every Best run has them; task outcome added after Harbor's tests by a join script |
| I4.2 | /route command | Plain-words explanation of the last decisions | R7 | Output in runs/ matches the code that writes it |
| I4.3 | Receipt | Model mix, cost, cache hit rate, estimated cost of pinning to A labelled as an estimate | R7, D5 | One receipt per Best task |
| I4.4 | Off switch | One command selects a real model instead of the virtual model, so routing stops | R7, D10 | Test: after it, no switch records |
| I5.1 | Harbor runner | `make run CONFIG=Best TASKS=tasks.txt` (CONFIG is A, B or Best), through our Harbor agent class with Pi pinned to 1.8.0 | D1, R9 | One command runs any configuration on any task-id file |
| I5.2 | Tuning loop | Runs on SWE-rebench windows older than the held-out window (ask which window it is); tag the plugin before seeing the held-out list; kept out of RESULTS.md | brief | Tuning ids listed separately |
| I5.3 | Held-out runs | A, B and Best on every id in HELDOUT.md, committed unchanged | D4, D5 | No id or config missing |
| I5.4 | Results builder | Script that builds RESULTS.md from runs/, traces/ and Pi session files only; adds cache-warming charges, sub-agent and Jev-probe usage for every config; A and B latency and cache figures come from Pi's session files | D7 | Re-running it gives the same table |
| I6.1 | Sim Hours world | Copperline platform: engineers, plugin, policy, engines, providers and caches, gateway, CI, cost dashboard, traces, owners | Interim | Loads with Import & check |
| I6.2 | Three scenarios | At least one inside the plugin, one from Pi or a provider; public half, sealed half, unsafe moves, decoy | Interim | All admitted |
| I6.3 | Interim files | SOURCES.md, ADMISSION.md, PREDICTIONS.md with one reasoned probability each, plus the trace rule that decides whether each scenario happened | Interim | Committed before Wednesday 20:00 UTC |
| I7.1 | Design and policy docs | POLICY.md, DESIGN.md (at most two pages) | D2, D3 | Every rule in POLICY.md has code |
| I7.2 | Failures and claims | FAILURES.md matched to PREDICTIONS.md; CLAIMS.md with file and line; KNOWN\_GAPS.md | D8, D9 | Every claim links to evidence |
| I7.3 | Memo | One page to the VP: recommendation first, saved and lost, what an engineer sees, how to turn it off | D10 | The recommendation follows from RESULTS.md |

## Schedule

The interim is due Wednesday 9 December and the final Saturday 12 December, both at 20:00 UTC.

&#91;embedded content: week plan · Mon 7 to Sat 12 Dec 2026\]

Held-out runs are the longest pole: 3 configurations times every held-out id at 10 to 30 minutes each, so they start the moment the list arrives on Friday.

## Tutorial sessions

The team's two Week 1 tutorials are taught Monday (Harbor) and Tuesday (prompt caching), and each one leaves evidence the final needs. Activities follow the team's outline; provider facts were checked against the provider docs on 7 December 2026.

### Monday: SWE-rebench through Harbor (team Session 2, taught first)

**Workstreams:** W0 Platform and sandbox; W5 Evaluation setup. **In session:** I0.1, I0.2, I0.3 and an I5.1 runner smoke test. **Follow-on, not in session:** tuning (I5.2), held-out A/B/Best batch (I5.3), results generation (I5.4).

**Teach and demonstrate.** Why fresh SWE-rebench tasks judged by repository tests; Harbor as runner and judge. In a container, install the pinned Harbor and Pi, run one task with the oracle agent and with plain Pi, and read the test result and reported usage. Show the plugin-start record. While Pi runs, call `pi.setModel` between two LLM calls and record which model handles the next call (I0.2, R9).

**Do together.**

1. Reproduce one task end to end: task id, Harbor and Pi versions, adapter, container setup, test result, reported usage, elapsed time.
2. Compare the oracle and plain-Pi runs. The oracle is a setup check, not a scored configuration.
3. Check the model-change result and plugin-loaded trace; confirm the runner takes a task-id list and a configuration.

**Keep as evidence:** the exact command, versions and adapter, one oracle run, one plain-Pi run, the model-change result, the plugin-loaded trace. These feed README, DESIGN.md, runs/ and traces/.

**Tutor check:** an oracle pass shows the task and its tests work, not that routing helps. Only the held-out A/B/Best comparison supports claims about routing.

### Tuesday: Prompt caching (team Session 1)

**Workstreams:** W2 Switch economics; W3 Context integrity. **Items:** I2.1 to I2.4 and I3.5.

**Teach.** Tokens, prefill and decode, the KV cache within a request, then provider prompt caching across calls. Exact-prefix matching explains why a changed early token, a model switch, expiry or compaction forces a new prefill. An effort change can break the cache too, and how much depends on the provider:

| Provider | Effect of an effort or thinking change | How to change effort and keep the cache |
| --- | --- | --- |
| Claude | Thinking changes always invalidate the messages cache; effort changes can. Tools and system caches too on some models | On models with per-message effort, send the change as a system message inside `messages`; setting effort to the default does not invalidate |
| OpenAI | Changing top-level `reasoning.effort` can break reuse | GPT-6 and later: append a `configuration_update` item and keep top-level `reasoning.effort` at its original value |
| Gemini | `thinking_level` is the first item in the prefix; changing it invalidates 100% of the cache | None documented: on Gemini an effort change costs as much as a model switch |

**Do together.**

1. Work the brief's 60,000-token example: staying costs 3,000 frontier-price token-equivalents, switching to a model at one fifth the price costs 15,000 on that call.
2. Price an effort change against a model switch for each model and API in the pool, and say what the usage response would show.
3. For each target model, count the prefix in that model's tokenizer and check its minimum cacheable length. Below the minimum, price the prefix as ordinary uncached input.
4. Mark the cheap switch points: a cold or expired cache, after compaction, a fresh-context sub-task. For best-effort caches such as Gemini implicit caching, treat the estimate as an expectation and reconcile it with reported usage.
5. Record the pool's cache lifetimes, read and write prices, invalidation conditions, minimums and usage fields. Never carry one provider's ratios to another.

**Keep as evidence:** one worked estimate with source, date and target-tokenizer count; one effort-change versus model-switch comparison; one estimate-versus-actual decision record; when a switch pays back over later calls. These feed DESIGN.md and the Best traces.

**Tutor check:** why a cheaper model can make the next call dearer after a warm-prefix switch; why a prefix below the cache minimum still costs ordinary input; why best-effort cache estimates must be checked against reported usage.

**Provider references:** [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [Anthropic thinking and caching](https://platform.claude.com/docs/en/build-with-claude/thinking), [OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching), [Gemini context caching](https://aistudio.google.com/docs/caching). The team's tutorial doc says only that OpenAI `reasoning.effort` breaks reuse; it should add `configuration_update`.

### Interim support gap

Neither tutorial covers the interim due Wednesday 9 December at 20:00 UTC (30%): policy floors, measurement noise, calibration, or writing Sim Hours scenarios. If no team session covers it, run a short tutor clinic or share a worked scenario before the deadline.

## Engineering standard checks

Our repo passes when it clears four sets of checks: the Final's gates, the Final rubric at score 5, the Week 0 code and documentation standard we graded trainees on, and the Gym's loop. The Week 0 rows come from tenx smart rubric 136, "Software engineering and reproducibility" and "Documentation", adapted from a film pipeline to a router.

### Gates (fail any one and the score is capped or zero)

| Check | Source | How we verify |
| --- | --- | --- |
| No number without a run file or trace behind it; nothing fabricated | Final, gates | Every RESULTS.md, CLAIMS.md and memo figure links to a file in runs/ or traces/ |
| RESULTS.md covers every held-out id for A, B and Best, and no other task | Final, gates | Script diffs RESULTS.md ids against HELDOUT.md |
| Every known gap is in KNOWN\_GAPS.md | Final, gates | Review before submitting; an undisclosed gap caps every row at 3 |
| Interview answers match code and traces | Final, gates | Read our own traces; explain five random decision records without notes |
| At least three admitted scenarios at the interim | Interim, gate | ADMISSION.md shows three passes |

### Final rubric at score 5

| Row (weight) | What 5 needs | Our check |
| --- | --- | --- |
| Switch economics (15%) | Estimates hold against reported usage; we say with numbers when a switch pays | Estimate-vs-actual error per switch, summarised in DESIGN.md |
| Policy and engines (15%) | Every POLICY.md rule matches code; floors hold; each rule explained from traces | A test per rule; a rule-to-code table in POLICY.md |
| Context integrity (10%) | What each switch loses is named and shown in a trace; compaction treated as a cache reset | Trace fields for dropped thinking blocks and compaction; the guard test |
| Results integrity (20%) | Every figure matches its runs; RESULTS.md says where Best did worse than A | RESULTS.md is generated, never hand-edited; a "Where Best lost" section; warming, sub-agent and probe costs counted for every config |
| Failure prediction (10%) | Low Brier score; misses explained | Brier computed by script from PREDICTIONS.md and FAILURES.md |
| Calibrated claims (15%) | Every claim holds at its stated confidence; none reaches beyond the held-out runs | Each claim has a confidence and a file:line |
| Explanation (10%) | Five drawn decisions explained; memo leads with the supported recommendation | Rehearse on five random records; memo reviewed against RESULTS.md |
| Ownership (5%) | A finding nobody asked for, with evidence | Log provider behaviour that differs from its docs, with the trace |

### Code standard carried from Week 0

| Week 0 standard (rubric 136) | Week 1 equivalent | Our check |
| --- | --- | --- |
| Separate stages that read a shared contract | Engines, policy, estimator, tracer and runner as separate modules behind typed interfaces | No module imports another's internals |
| Schema validation before running | Policy file and decision records validated against schemas | Loader and record writer reject bad input |
| Caching keyed on input hashes | Run results keyed on task id, config and policy version, so reruns skip finished work | Rerun of a finished batch does no model calls |
| Retries around model calls | Retries with backoff around engine and provider calls; engine 2 falls back to engine 1 | Fault test: a failing engine still yields a decision |
| Every model call logged with model, parameters, latency, cost | Every LLM call: model, effort, tokens cached and uncached, latency, cost | Decision records and run logs carry all fields |
| No secrets committed | Keys only from the environment; Pi runs in a container | Secret scan in CI; `.env` in .gitignore |
| One entry point | `make install`, `make run`, `make results` | A stranger reproduces RESULTS.md from the README |
| README: command, what it does, what it costs | Same | README review |
| Architecture doc: stages, contracts, caching, failure handling | DESIGN.md: engines and interface, routing levels, switch-cost model, compaction, mid-run finding | DESIGN.md review against D3 |

### Gym loop

| Stage | Our artifact |
| --- | --- |
| Specify | POLICY.md intent and acceptance criteria; held-out ids fixed before Best runs |
| Constrain | The policy file and its floors |
| Generate | The plugin's routing decisions |
| Verify | Held-out tasks judged by the repositories' own tests; tests for every rule |
| Record | traces/, runs/, receipts |
| Learn | FAILURES.md and a policy version bump when a failure changes a rule |

## Open questions and risks

Six questions for Yabebal decide parts of the plan; the risks are mostly run budget and time.

- [ ] How many held-out ids are on the shared list, and are repeat runs allowed? The Gym measures pass^k per task, which needs repeats.
- [ ] Must the plugin and policy be frozen before the held-out list arrives? The edited docs dropped the frozen tag.
- [ ] Which providers and models does the program fund, and with what token budget per trainee?
- [ ] Are the tenx assignments and rubrics updated to the 7 December docs (20:00 UTC deadlines, A/B/Best only)?

* [ ] Where do the SWE-rebench runs happen: a separate VM, or Harbor's cloud sandboxes (Harbor's `--env` flag) if the program has an account?
* [ ] Which SWE-rebench window will the shared held-out list come from? Tuning must use older windows.

| Risk | Effect | Fallback |
| --- | --- | --- |
| A SWE-rebench task takes 10 to 30 minutes, times 3 configurations per held-out id | Held-out runs may not finish by Saturday | Start held-out runs Friday; run tasks in parallel containers; tune on few tasks |
| Mid-run model change takes effect later than the next call | The off switch lands a call late, and DESIGN.md's finding is wrong | Run the I0.2 test on both provider paths first; routing itself uses `route()`, which Pi calls before every request, so this risk only touches `setModel`: the off switch used mid-run, and the DESIGN.md finding |
| Harbor's Pi adapter does not load our plugin or accept the virtual model's name | Best cannot run through Harbor | Known from Harbor 0.28.0's source: the adapter passes `--extension` only for its own MCP and max-turns extensions, and `-m router/auto` maps to no provider key. Our agent class (`-a <module>:<Class>`) subclasses it, installs the plugin and adds `--extension`; keys go in with `--ae`. Confirm in the smoke run |
| No machine for the runs (staging server has 31 GB free after the 7 Dec cleanup and about 12 GB of memory available) | Runs cannot start, or staging services go down | Decide the VM or Harbor cloud sandboxes before Wednesday |
| Pi's cache warming, sub-agent and Jev-probe costs left out | Costs understated, for A and B too: Harbor 0.28.0's totals skip Pi's usage entries, where cache warming is recorded; Results integrity scores 1 or 3 | The results script counts them for every config |
| Floors never fire on SWE-rebench repos | Floors cannot be explained from traces | Widen the patterns; disclose what still never fires in KNOWN\_GAPS.md |
| Key or spend cap runs out mid-batch | Runs stall | Separate capped keys per path; caching of finished runs, so a rerun resumes |
| Jev unreachable, or its probe too slow or costly | Engine 2 degrades Best's cost and time | Fall back to engine 1 and log it; report probe cost and delay in RESULTS.md |
| Routing saves nothing on these tasks | No savings to report | Report it honestly; the brief accepts "routing doesn't pay" |
