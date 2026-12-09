# Rules for coding agents in this repo

Read `HANDOFF.md` first: it holds the current state and the next steps.

## Working with the owner
- **Never commit or push without approval.** Show the commit message and the file list, run the tests and the secret scan, then wait. Commit only after a yes; push only after the push is approved too.
- **Keys:** the owner adds API keys to `.env` (git-ignored, mode 600) themselves. Name the variable and make sure it is listed in `.env.example`. Never print a key, never put one on a command line (`/proc` has no hidepid here, so every user on the server can read argv), and never use Harbor's `--ae` for keys.
- **Budget:** $5 on OpenRouter in total (about $4.63 left on 8 Dec). The Anthropic key is the owner's own money, capped at $2. Report each run's cost.
- **Requirements:** `docs/brief.md`, `docs/interim.md` and `docs/final.md` (copies of the live docs, made on 8 Dec) are the requirements. The `.docx` files under `Week 1 /` are stale (5 Dec); ignore them.
- **Findings:** add them as rows to `docs/findings-log.md`. Change `docs/build-plan.md` only for decisions the owner makes.

## The staging server (shared, hosts live staging services)
- Pi and the plugin run **only inside containers**, never on the host. That includes `pi --version`. Read Pi's catalog from `plugin/node_modules/@earendil-works/pi-ai/dist/providers/data/*.json`.
- Every Harbor run goes through `eval/routed_eval/guard.py` with the SafePi agent, or a subclass of it. The guard enforces these limits:
  - one task at a time, and 3 GB of memory must stay available;
  - start only with 25 GB of disk free, and stop if it drops under 10 GB;
  - 45 minutes for the agent.
- If a limit is crossed, stop and report. Never retry in a loop.
- Remove containers and images **by name only**. Never run `docker system prune` or any other blanket prune. Remove throwaway images (`node:22-slim`, gitleaks) when you are done with them.
- Check `df -h /`, `free -h` and `uptime` before proposing a run.
- The held-out batch does not run on this server.

## Tests
- Python: `cd eval && uv run pytest -q` (24 tests).
- Plugin: in a throwaway container, as the owner's uid:

      docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --memory 1g -v "$PWD:/repo:ro" -w /repo/plugin node:22-slim npm test

  38 tests; no model is called.
- Secret scan before any commit: `zricethezav/gitleaks:v8.30.1`, with `gitleaks dir` on the changed paths.

## Style
Plain, short sentences in docs; numbers with units; every claim backed by a file in `runs/` or a test. POLICY.md must stay readable by a non-engineer, and every rule id in it must also appear in `policy/policy.yaml` (a test checks this).
