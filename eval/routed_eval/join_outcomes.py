"""Add Harbor's result to each decision in a separate JSONL file."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from tempfile import NamedTemporaryFile


def task_outcome(result: dict) -> dict:
    reward = ((result.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    # Older result files may omit reward_valid. In those files a recorded
    # exception leaves us without a verified result.
    valid = result.get("reward_valid", result.get("exception_info") is None)
    if not valid or type(reward) not in (int, float) or reward not in (0, 1):
        status = "unverified"
    else:
        status = "passed" if reward == 1 else "failed"
    return {
        "task_id": result["task_name"],
        "trial_id": result["id"],
        "status": status,
        "reward": reward,
    }


def join_outcome(trial: Path, output: Path) -> int:
    """Keep the original Harbor artifacts and return the number of joined decisions."""
    result_path = trial / "result.json"
    source = trial / "agent/routed/decisions.jsonl"
    if output.resolve() in (source.resolve(), result_path.resolve()):
        raise ValueError("The joined trace needs a separate output file.")
    outcome = task_outcome(json.loads(result_path.read_text(encoding="utf-8")))
    output.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    tmp_path = None
    try:
        with (
            source.open(encoding="utf-8") as decisions,
            NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False) as tmp,
        ):
            tmp_path = Path(tmp.name)
            for line_no, line in enumerate(decisions, 1):
                try:
                    row = json.loads(line)
                except json.JSONDecodeError as exc:
                    raise ValueError(f"{source}:{line_no}: {exc.msg}") from exc
                if not isinstance(row, dict):
                    raise ValueError(f"{source}:{line_no}: expected a JSON object")
                if row.get("type") == "decision":
                    row["outcome"] = outcome
                    line = json.dumps(row, ensure_ascii=False, separators=(",", ":"))
                    count += 1
                tmp.write(line.rstrip("\n") + "\n")
        if not count:
            raise ValueError(f"No routing decisions in {source}")
        tmp_path.replace(output)
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
    return count


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trial", type=Path, help="Harbor trial directory with result.json and agent logs")
    parser.add_argument("--output", required=True, type=Path, help="path for the joined JSONL trace")
    args = parser.parse_args(argv)
    try:
        count = join_outcome(args.trial, args.output)
    except (OSError, ValueError, KeyError) as exc:
        parser.exit(1, f"Could not join outcomes: {exc}\n")
    print(f"Joined {count} decisions in {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
