import json
from pathlib import Path
from shutil import copy2

import pytest

from routed_eval.guard import PI_VERSION, REPO
from routed_eval.join_outcomes import task_outcome
from routed_eval.results import render
from routed_eval.run_config import ROUTED_MODEL, ROUTED_PI, SAFE_PI


SOL = "openrouter/openai/gpt-6.2-sol"
HAIKU = "anthropic/claude-haiku-5-5"
TASK = "org__repo-1"
USAGE = {
    "input": 1, "cacheRead": 2, "cacheWrite": 4, "output": 1,
    "cost": {"input": 0.0001, "cacheRead": 0.0002, "cacheWrite": 0.0004, "output": 0.0005, "total": 0.0012},
}


def jsonl(path: Path, *rows: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


def write_trial(root: Path, config: str, model: str, reward: int):
    trial = root / "runs" / config / TASK / "jobs/job/trial"
    session = trial / "agent/pi/sessions/session.jsonl"
    routed = config == "Best"
    message = {
        "type": "message",
        "timestamp": "2026-12-08T12:00:02Z",
        "message": {"role": "assistant", "stopReason": "stop", "usage": USAGE, "timestamp": 1796731200000},
    }
    if routed:
        jsonl(session, message, {"type": "compaction", "usage": USAGE})
    else:
        jsonl(session, message)
    result = {
        "id": config,
        "task_name": f"swe-rebench/{TASK}",
        "started_at": "2026-12-08T12:00:00Z",
        "finished_at": "2026-12-08T12:00:10Z",
        "config": {"agent": {"name": ROUTED_PI if routed else SAFE_PI, "model_name": model,
                             "kwargs": {"version": PI_VERSION, "max_turns": 100}}},
        "verifier_result": {"rewards": {"reward": reward}},
        "reward_valid": True,
    }
    (trial / "result.json").write_text(json.dumps(result), encoding="utf-8")
    if routed:
        outcome = task_outcome(result)
        jsonl(
            root / "traces/Best" / f"{TASK}.jsonl",
            {"type": "plugin_start", "engine": "rules", "plugin_version": "0.2.0", "policy_version": "0.3"},
            {"type": "decision", "call": 1, "from": None, "to": "A", "outcome": outcome},
            {"type": "decision", "call": None, "from": "A", "to": "A", "outcome": outcome},
            {"type": "receipt"},
        )


def test_results_include_summary_cost_and_reject_an_extra_trial(tmp_path):
    for relative in ("prices/prices.yaml", "policy/policy.yaml"):
        destination = tmp_path / relative
        destination.parent.mkdir()
        copy2(REPO / relative, destination)
    tasks = tmp_path / "HELDOUT.md"
    tasks.write_text(TASK + "\n", encoding="utf-8")
    write_trial(tmp_path, "A", SOL, 1)
    write_trial(tmp_path, "B", HAIKU, 0)
    write_trial(tmp_path, "Best", ROUTED_MODEL, 1)
    args = (tmp_path / "runs", tmp_path / "traces", tasks)
    report = render(*args, repo=tmp_path)
    assert "| Best | 1/1 | $0.00240000 | $0.00040000 | $0.00100000 | $0.00100000 | 28.6% | 2.000 s" in report
    assert "| B | 0/1 | — | — | — | — | 28.6% | 2.000 s" in report
    assert "Best has 1 usage entries" in report
    (tmp_path / "runs/Best/extra-task").mkdir()
    with pytest.raises(ValueError, match="extra-task"):
        render(*args, repo=tmp_path)
