"""Run Harbor's oracle on every task in eval/tuning_tasks.txt, one at a time, through the guard.

The oracle applies the reference fix and calls no model, so this costs nothing but time.
A task the oracle cannot pass has a broken environment and is dropped before any tuning run.
Stops at the first run the guard refuses or stops (server limits); never retries.

    uv run python -m routed_eval.oracle_check
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TASKS = REPO / "eval" / "tuning_tasks.txt"
OUT = REPO / "eval" / "data" / "oracle_check.json"


def task_ids() -> list[str]:
    ids = []
    for line in TASKS.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            ids.append(line)
    return ids


def latest_run(label: str) -> Path | None:
    runs = sorted((REPO / "runs" / "smoke").glob(f"*_{label}"))
    return runs[-1] if runs else None


def reward_of(run_dir: Path) -> float | None:
    for result in run_dir.glob("jobs/*/*/result.json"):
        data = json.loads(result.read_text())
        return ((data.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    return None


def main() -> int:
    results = json.loads(OUT.read_text()) if OUT.exists() else {}
    for task in task_ids():
        if results.get(task, {}).get("reward") == 1.0:
            continue
        label = f"oracle-{task}"
        proc = subprocess.run([sys.executable, "-m", "routed_eval.guard", "--label", label,
                               "--task", f"*{task}", "--agent", "oracle"],
                              cwd=REPO / "eval", capture_output=True, text=True)
        run_dir = latest_run(label)
        guard = json.loads((run_dir / "guard.json").read_text()) if run_dir and (run_dir / "guard.json").exists() else {}
        entry = {"guard_exit": proc.returncode, "run": str(run_dir.relative_to(REPO)) if run_dir else None,
                 "reward": reward_of(run_dir) if run_dir else None, "stopped": guard.get("stopped"),
                 "elapsed_s": guard.get("elapsed_s"), "disk_after_gb": (guard.get("after") or {}).get("disk_free_gb")}
        results[task] = entry
        OUT.write_text(json.dumps(results, indent=1) + "\n")
        print(task, entry, flush=True)
        if run_dir is None or entry["stopped"] or not guard.get("preflight", {}).get("ok", True):
            print("Stopping: the guard refused or stopped this run. See its guard.json.", flush=True)
            return 1
    passed = [t for t, r in results.items() if r.get("reward") == 1.0]
    print(f"{len(passed)} of {len(results)} tasks pass the oracle", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
