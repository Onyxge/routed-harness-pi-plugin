import json
import shlex
from pathlib import Path
from unittest.mock import Mock

import pytest

from routed_eval import run_config

FIRST = "ASPP__pelita-875"
SECOND = "tobymao__sqlglot-4569"


def test_read_task_ids_in_order(tmp_path):
    task_list = tmp_path / "ids.md"
    task_list.write_text(f"# Task IDs\n- `swe-rebench/{FIRST}`\n2. {SECOND} # select exactly this ID\n")

    assert run_config.read_tasks(task_list) == [FIRST, SECOND]


@pytest.mark.parametrize("line", [f"swe-rebench/{FIRST}", f"*{SECOND}", "../other", "two task IDs"])
def test_rejects_duplicate_or_ambiguous_ids(tmp_path, line):
    task_list = tmp_path / "tasks.txt"
    task_list.write_text(f"{FIRST}\n{line}\n")

    with pytest.raises(ValueError, match="tasks.txt:2:"):
        run_config.read_tasks(task_list)


@pytest.mark.parametrize(
    ("config", "agent", "model"),
    [
        ("A", run_config.SAFE_PI, "openrouter/openai/gpt-6.2-sol"),
        ("B", run_config.SAFE_PI, "anthropic/claude-haiku-5-5"),
        ("Best", run_config.ROUTED_PI, "routed/auto"),
    ],
)
def test_dry_run_selects_the_model_and_never_calls_guard(monkeypatch, tmp_path, capsys, config, agent, model):
    guard = Mock()
    monkeypatch.setattr(run_config.guard, "main", guard)
    monkeypatch.setenv("ROUTED_ENGINE", "jev")
    tasks = tmp_path / "ids.txt"
    tasks.write_text(FIRST + "\n")

    assert run_config.main(["--config", config, "--tasks", str(tasks), "--label", "dry-test", "--dry-run"]) == 0

    command = shlex.split(capsys.readouterr().out)
    if config == "Best":
        assert command[:2] == ["env", "ROUTED_ENGINE=jev"]
        command = command[2:]
    options = dict(zip(command[3::2], command[4::2], strict=True))
    assert options == {
        "--label": f"{config}-{FIRST}",
        "--run-dir": str(run_config.REPO / "runs/dry-test" / config / FIRST),
        "--task": f"swe-rebench/{FIRST}",
        "--agent": agent,
        "--model": model,
        "--max-turns": "100",
    }
    guard.assert_not_called()


@pytest.mark.parametrize(("reward_valid", "return_code", "n_trials"), [(True, 0, 2), (False, 1, 1)])
def test_batch_joins_each_trial_and_only_continues_after_verified_results(
    monkeypatch, tmp_path, reward_valid, return_code, n_trials
):
    def fake_guard(argv):
        opts = dict(zip(argv[::2], argv[1::2], strict=True))
        task = opts["--task"]
        slug = task.rsplit("/", 1)[-1]
        trial = Path(opts["--run-dir"]) / "jobs/job" / slug
        trace = trial / "agent/routed/decisions.jsonl"
        trace.parent.mkdir(parents=True)
        trace.write_text('{"type":"decision","call":1}\n')
        (trial / "result.json").write_text(json.dumps({
            "task_name": task,
            "id": slug,
            "reward_valid": reward_valid,
            "verifier_result": {"rewards": {"reward": 0.0 if slug == FIRST else 1.0}},
        }))
        return 0

    guard = Mock(side_effect=fake_guard)
    monkeypatch.setattr(run_config.guard, "main", guard)
    monkeypatch.setattr(run_config, "REPO", tmp_path)

    assert run_config.run_config("Best", [FIRST, SECOND], "tuning", 80, dry_run=False) == return_code

    assert guard.call_count == n_trials
    traces = tmp_path / "traces/tuning/Best"
    expected_status = "failed" if reward_valid else "unverified"
    assert json.loads((traces / f"{FIRST}.jsonl").read_text())["outcome"]["status"] == expected_status
    assert (traces / f"{SECOND}.jsonl").exists() == reward_valid
    with pytest.raises(ValueError, match="already exists"):
        run_config.run_config("Best", [FIRST, SECOND], "tuning", 80, dry_run=False)
    assert guard.call_count == n_trials


def test_batch_stops_after_the_guard_refuses_a_task(monkeypatch, tmp_path):
    guard = Mock(return_value=1)
    monkeypatch.setattr(run_config.guard, "main", guard)
    monkeypatch.setattr(run_config, "REPO", tmp_path)

    assert run_config.run_config("Best", [FIRST, SECOND], "tuning", 100, dry_run=False) == 1

    guard.assert_called_once()
    assert not (tmp_path / "traces").exists()


def test_resume_reuses_verified_trial_without_calling_guard(monkeypatch, tmp_path):
    guard = Mock()
    monkeypatch.setattr(run_config.guard, "main", guard)
    monkeypatch.setattr(run_config, "REPO", tmp_path)
    monkeypatch.setenv("ROUTED_ENGINE", "rules")
    run = tmp_path / "runs/tuning/Best" / FIRST
    trial = run / "jobs/job/trial"
    trace = trial / "agent/routed/decisions.jsonl"
    trace.parent.mkdir(parents=True)
    trace.write_text('{"type":"plugin_start","engine":"rules"}\n{"type":"decision","call":1}\n')
    (run / "guard.json").write_text('{"harbor_exit":0,"stopped":null}')
    (trial / "result.json").write_text(json.dumps({
        "id": FIRST,
        "task_name": f"swe-rebench/{FIRST}",
        "reward_valid": True,
        "verifier_result": {"rewards": {"reward": 0.0}},
        "config": {"agent": {"name": run_config.ROUTED_PI, "model_name": run_config.ROUTED_MODEL,
                             "kwargs": {"version": run_config.guard.PI_VERSION, "max_turns": 100}}},
    }))

    assert run_config.run_config("Best", [FIRST], "tuning", 100, dry_run=False, resume=True) == 0
    guard.assert_not_called()
    joined = tmp_path / "traces/tuning/Best" / f"{FIRST}.jsonl"
    assert json.loads(joined.read_text().splitlines()[1])["outcome"]["status"] == "failed"
