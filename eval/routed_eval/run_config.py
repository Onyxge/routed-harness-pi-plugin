"""Run one guarded Harbor configuration over a list of SWE-rebench tasks."""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import sys
from datetime import datetime, timezone
from pathlib import Path

import yaml

from . import guard
from .guard import REPO
from .join_outcomes import join_outcome, task_outcome

SAFE_PI = "routed_eval.safe_pi:SafePi"
ROUTED_PI = "routed_eval.routed_pi:RoutedPi"
ROUTED_MODEL = "routed/auto"
SAFE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
TASK_PREFIX = "swe-rebench/"


def read_tasks(path: Path) -> list[str]:
    """Read plain task IDs or a Markdown list, in order, without globs."""
    tasks: dict[str, int] = {}
    for line_no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = line.strip()
        if not line or line.startswith(("#", "```")):
            continue
        item = line.split("#", 1)[0].strip()
        item = re.sub(r"^(?:[-*+] |\d+[.)] )", "", item).strip()
        slug = item.removeprefix("`").removesuffix("`").removeprefix(TASK_PREFIX)
        if not SAFE_NAME.fullmatch(slug):
            raise ValueError(f"{path}:{line_no}: expected one SWE-rebench task ID")
        if slug in tasks:
            raise ValueError(f"{path}:{line_no}: duplicate task {slug} (first on line {tasks[slug]})")
        tasks[slug] = line_no
    if not tasks:
        raise ValueError(f"No task IDs found in {path}")
    return list(tasks)


def run_config(config: str, tasks: list[str], label: str, max_turns: int, dry_run: bool, resume: bool = False) -> int:
    routed = config == "Best"
    agent = ROUTED_PI if routed else SAFE_PI
    model = ROUTED_MODEL
    if not routed:
        policy = yaml.safe_load((REPO / "policy/policy.yaml").read_text(encoding="utf-8"))
        model = policy["models"][config]["model"]

    batch_dir = REPO / "runs" / label / config
    trace_dir = REPO / "traces" / label / config
    if not dry_run:
        if not resume and (batch_dir.exists() or (routed and trace_dir.exists())):
            raise ValueError(f"{batch_dir}: batch already exists. Use --resume or a new label.")
        batch_dir.mkdir(parents=True, exist_ok=resume)

    for slug in tasks:
        task_name = TASK_PREFIX + slug
        run_dir = batch_dir / slug
        args = [
            "--label", f"{config}-{slug}", "--run-dir", str(run_dir),
            "--task", task_name, "--agent", agent, "--model", model, "--max-turns", str(max_turns),
        ]
        if dry_run:
            engine_env = ["env", f"ROUTED_ENGINE={os.environ.get('ROUTED_ENGINE', 'rules')}"] if routed else []
            print(shlex.join([*engine_env, sys.executable, "-m", "routed_eval.guard", *args]))
            continue

        existing = resume and run_dir.exists()
        if not existing:
            print(f"Running {config} on {task_name}", flush=True)
            if guard.main(args):
                print(f"Stopping {config} at {task_name}. Check the guard output and {run_dir}.", file=sys.stderr)
                return 1
        results = list(run_dir.glob("jobs/*/*/result.json"))
        if len(results) != 1:
            raise ValueError(f"Expected one Harbor trial result in {run_dir}, found {len(results)}")
        result_path = results[0]
        result = json.loads(result_path.read_text(encoding="utf-8"))
        if result.get("task_name") != task_name:
            raise ValueError(f"{result_path}: expected a result for {task_name}")
        outcome = task_outcome(result)
        if existing:
            guard_record = json.loads((run_dir / "guard.json").read_text(encoding="utf-8"))
            if guard_record.get("harbor_exit") != 0 or guard_record.get("stopped"):
                raise ValueError(f"{run_dir}: previous trial did not complete under the guard")
            agent_config = result["config"]["agent"]
            options = agent_config["kwargs"]
            if (
                agent_config["model_name"] != model or agent_config["name"] != agent
                or options["version"] != guard.PI_VERSION or options["max_turns"] != max_turns
            ):
                raise ValueError(f"{run_dir}: previous trial used a different agent configuration")
            print(f"Using the existing {config} trial for {task_name}", flush=True)
        if routed:
            source = result_path.parent / "agent/routed/decisions.jsonl"
            if source.is_file() or outcome["status"] != "unverified":
                if existing:
                    with source.open(encoding="utf-8") as entries:
                        startup = next((row for row in map(json.loads, entries) if row.get("type") == "plugin_start"), None)
                    if not startup or startup.get("engine") != os.environ.get("ROUTED_ENGINE", "rules"):
                        raise ValueError(f"{run_dir}: previous trial used a different routing engine")
                join_outcome(result_path.parent, trace_dir / f"{slug}.jsonl")
        print(f"{config} {task_name}: {outcome['status']} ({result_path})", flush=True)
        if outcome["status"] == "unverified":
            return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, choices=["A", "B", "Best"])
    parser.add_argument("--tasks", required=True, help="file containing one task ID per line")
    parser.add_argument("--label", help="batch folder name (defaults to a UTC timestamp)")
    parser.add_argument("--max-turns", type=int, default=100)
    parser.add_argument("--dry-run", action="store_true", help="print guard commands without starting Harbor")
    parser.add_argument("--resume", action="store_true", help="reuse existing verified trials and run missing IDs")
    args = parser.parse_args(argv)
    if not args.tasks:
        parser.error("--tasks requires a task-list file")
    if args.max_turns < 1:
        parser.error("--max-turns must be at least one")
    label = args.label or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
    if not SAFE_NAME.fullmatch(label):
        parser.error("--label must start with a letter or digit and use only letters, digits, dot, dash or underscore")
    try:
        return run_config(args.config, read_tasks(Path(args.tasks)), label, args.max_turns, args.dry_run, args.resume)
    except (OSError, ValueError, KeyError, yaml.YAMLError) as exc:
        parser.exit(1, f"Cannot complete the batch: {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
