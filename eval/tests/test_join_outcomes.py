import json

import pytest

from routed_eval.join_outcomes import join_outcome


def _trial(tmp_path):
    trial = tmp_path / "trial"
    trace = trial / "agent/routed/decisions.jsonl"
    trace.parent.mkdir(parents=True)
    (trial / "result.json").write_text(
        '{"task_name":"swe-rebench/sample","id":"trial-id","verifier_result":{"rewards":{"reward":1.0}}}'
    )
    trace.write_text(
        '{"type":"plugin_start"}\n'
        '{"type":"decision","call":1}\n'
        '{"type":"decision","call":2}\n'
        '{"type":"receipt","calls":2}\n'
    )
    return trial, trace


def test_join_preserves_raw_trace_and_is_repeatable(tmp_path):
    trial, trace = _trial(tmp_path)
    original = trace.read_text()
    output = tmp_path / "traces/sample.jsonl"

    assert join_outcome(trial, output) == 2
    joined = output.read_text()
    assert join_outcome(trial, output) == 2

    assert output.read_text() == joined
    assert trace.read_text() == original
    rows = [json.loads(line) for line in joined.splitlines()]
    assert rows[0] == {"type": "plugin_start"}
    assert rows[-1] == {"type": "receipt", "calls": 2}
    for row in rows[1:3]:
        assert row["outcome"] == {
            "task_id": "swe-rebench/sample", "trial_id": "trial-id", "status": "passed", "reward": 1.0,
        }


def test_bad_input_leaves_existing_joined_trace_intact(tmp_path):
    trial, trace = _trial(tmp_path)
    output = tmp_path / "joined.jsonl"
    join_outcome(trial, output)
    original = output.read_bytes()
    with trace.open("a") as source:
        source.write("invalid json\n")

    with pytest.raises(ValueError, match="decisions.jsonl:5:"):
        join_outcome(trial, output)

    assert output.read_bytes() == original


def test_join_wont_write_over_raw_trace(tmp_path):
    trial, trace = _trial(tmp_path)
    original = trace.read_bytes()

    with pytest.raises(ValueError, match="separate output"):
        join_outcome(trial, trace)

    assert trace.read_bytes() == original
