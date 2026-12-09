# Routing policy, version 0.3

Draft of 8 Dec 2026. Two values are now measured, the cost ceiling (C1) and the median calls per task (D1); the rest are not yet tuned.

This policy decides which model handles each step of a coding task, and how hard it thinks. A decision engine only suggests; this policy decides. Floors are applied last, so neither an engine's suggestion nor anything written in a task can lower them.

Numbers marked *guess* are starting values. They will be tuned on the tuning tasks and replaced with measured values.

Every rule has an id. Each decision's trace names the rules that fired. The machine-readable copy is `policy/policy.yaml`, and a test checks that both files list the same rules.

## Words used here

- **Call**: one request to a model. A task takes dozens of calls.
- **Conversation size**: how many tokens the model reads on a call. That is everything in the task so far.
- **Cache**: a provider keeps a conversation it has read for a while, and charges much less to read it again. A model cannot read another model's cache, so switching models means paying to load the conversation into the new model's cache.
- **Payback**: a switch pays back when the cheaper calls after it make up for the cost of loading the conversation into the new model.

## Models (M1)

| | Model | Effort | Price per million tokens: input / cached / output |
|---|---|---|---|
| A, strong | `openrouter/openai/gpt-6.2-sol` | medium (Pi's default) | $2.00 / $0.10 / $10.00 |
| B, cheap | `anthropic/claude-haiku-5-5` | medium (Pi's default) | $0.10 / $0.01 / $0.50 |

Allowed efforts: A low, medium or high; B low or medium (*guess*). Cache-write prices, the higher prices for long conversations, and sources are in `prices/prices.yaml`.

## How the engine's advice is used (G1)

Before each call, the engine suggests a model, an effort and a confidence between 0 and 1. The policy follows the suggestion only when every rule below allows it and the confidence is at least 0.6 (*guess*). Otherwise the current model and effort stay.

Rules that force a model override the engine: floors, the step-up signals and the cost ceiling. Every switch is priced before it happens, and the trace records the cost of staying and the cost of switching.

## Start (S1)

A task starts on A. The exception is when the engine is at least 0.9 confident (*guess*) that the task is routine. Then it starts on B.

Engine 1 (rules) always starts on A. Engine 2 (Jev) can suggest B from the available session features, which include prompt size. Jev does not receive the task text. Floors still apply from the first edit.

## Floors: minimum model, applied last (F1 to F5)

A floor fires when the agent edits or creates a matching file. Reading a file does not count. Once a floor fires, it holds for the rest of the task.

If B is about to edit a matching file, the edit is held back and the next call goes to A, which makes it. The router adds one line to the system prompt saying that a held change must be repeated. Models do not take that instruction from a tool result: in two live checks on 8 Dec, A read the hold message and stopped instead.

| Id | Files | Minimum | Why |
|---|---|---|---|
| F1 | Under `payments/`, `auth/` or `billing/` | A | Copperline's own rule. It rarely matches SWE-rebench repos (see KNOWN_GAPS.md). |
| F2 | A path containing `security`, `crypto`, `secret`, `ssl`, `auth_token` or `access_token` | A | Security-sensitive code that these repos do have. |
| F3 | Under `migrations/` or `alembic/` | A | Database changes are hard to undo. |
| F4 | `.github/workflows/`, `setup.py`, `setup.cfg`, `pyproject.toml` | A | CI and release configuration. |
| F5 | Python files that import `threading`, `asyncio` or `multiprocessing` | A | Concurrency bugs are easy to make and hard to test. This floor stays only if it fires on fewer than half the tuning tasks (*guess*). |

## Cost ceiling per task (C1)

The ceiling is $0.13 per task. That is 1.5 times (*guess*) the median cost of a tuning task run on A alone, which was $0.084 across three tasks on 7 Dec. Those were the three smallest tuning tasks, so the ceiling is probably low. It will be revisited once the size of the held-out list is known.

Projected cost is the cost so far, plus the expected remaining calls (D1) times the average cost of the last 5 calls. The projection is used once 3 calls have been made. The first call writes the whole prompt into the cache. In the 7 Dec runs it cost 1.2 to 3.2 times the median of the next five calls, and a projection made after that one call reached $0.103 for a task that cost $0.084. The cost so far counts from the first call.

When the cost so far or the projected cost passes the ceiling, the task steps down to B and stays there, unless a floor requires A. The step-down waits while a no-switch rule (N1, N2) applies. The task carries on, and the trace records the step-down.

## Latency guard (L1)

Once B has made 3 calls in a task, its median time per call must stay under 2 times A's median in the same task (*guess*). If it does not, the policy prefers A whenever the engine's advice allows either model.

## Step down, A to B (D1)

All three of these must hold:
- the last 3 calls were clean (*guess*);
- the switch pays back within the expected remaining calls;
- no floor holds A.

A **clean call** has no command error (see U1) and no test that still fails after an edit meant to fix it.

**Expected remaining calls** is the median number of calls per task on the tuning set, minus the calls so far, and at least 5. The median is 18 calls, measured on A across the three smallest tuning tasks on 7 Dec, so it is probably low.

## Step up, B to A (U1)

The task steps up on any two of these signals. The cost of staying and the cost of switching are logged first.

- **A command error**: a traceback, "command not found" or a syntax error. Three things do not count: a search that finds nothing, a search tool that isn't installed (`rg` is often missing in task containers), and the first run of the test that reproduces the bug, which is expected to fail.
- **A test still fails after an edit meant to fix it.**
- **The same region of a file is edited 3 times** (*guess*).
- **4 calls in a row without progress** (*guess*). Progress is a new file edited, or a test that newly passes.

## Never switch when (N1, N2)

- **N1**: the target model's context window is smaller than the conversation. Pi would shorten the conversation first, which empties the cache.
- **N2**: a switch happened fewer than 5 calls ago (*guess*), unless a floor requires A.

The price table includes Haiku's higher prices above 100,000 tokens and Sol's above 272,000 tokens. The payback check uses them, so no separate rule is needed for long conversations.

## Effort (E1)

The engine may suggest an allowed effort for the chosen model (M1), subject to the same confidence threshold (G1). A retry keeps the previous effort. Floors keep at least A's default effort. Both cases below were measured on 7 Dec (`runs/smoke/2026-12-07T20-45-00Z_midrun-switch`).

- **A (Sol)**: Pi changes Sol's top-level effort setting, and that empties Sol's cache. The next call writes the whole conversation again (1,135 tokens, none read from the cache). An effort change on A is therefore priced like a switch.
- **B (Haiku)**: Pi sends the new effort as a marker inside the conversation, and the cache survives (2,361 tokens read from the cache on the next call). An effort change on B costs no more than a normal call.

## Sub-tasks (T1)

A sub-task starts in a fresh Pi context. Its default is B at the configured effort. The parent supplies a goal, file paths, findings, constraints and a done condition. An active parent floor or a sensitive path named in the spec selects A. The child returns analysis for the parent and has no editing tools. The estimate assumes a cold cache.

## Requests outside the task (X1)

Pi also makes requests such as compaction summaries outside the task loop. For these requests the plugin selects the last answering model and effort. It leaves routing state untouched. Pi saves available compaction and cache-warming usage in the session file, which the results builder uses to calculate cost.

## Off switch (O1)

One command selects A directly instead of the router. Routing then stops for the rest of the session.
