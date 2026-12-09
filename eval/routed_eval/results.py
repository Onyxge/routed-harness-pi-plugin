"""Build the held-out results table from Harbor trials and Pi's saved usage."""

from __future__ import annotations

import argparse
import json
import statistics
from dataclasses import dataclass, field
from datetime import datetime
from math import isclose, isfinite
from pathlib import Path

import yaml

from .guard import PI_VERSION, REPO
from .join_outcomes import task_outcome
from .run_config import ROUTED_MODEL, ROUTED_PI, SAFE_NAME, SAFE_PI, TASK_PREFIX, read_tasks

CONFIGS = ("A", "B", "Best")


def jsonl(path: Path):
    with path.open(encoding="utf-8") as source:
        for line in source:
            if line.strip():
                yield json.loads(line)


def seconds(finished: str, started: str) -> float:
    value = (datetime.fromisoformat(finished) - datetime.fromisoformat(started)).total_seconds()
    if value < 0:
        raise ValueError(f"End time {finished} precedes start time {started}")
    return value


@dataclass
class Trial:
    slug: str
    status: str
    source: Path
    wall_s: float
    cached_input_usd: float = 0
    uncached_input_usd: float = 0
    output_usd: float = 0
    prompt: int = 0
    cached: int = 0
    calls_ms: list[float] = field(default_factory=list)
    switches: int = 0
    untimed_entries: int = 0
    settings: tuple[int, str] | None = None

    @property
    def cost(self) -> float:
        return self.cached_input_usd + self.uncached_input_usd + self.output_usd

    def add_usage(self, usage: dict, jev_input_price: float | None = None) -> None:
        read = usage["cacheRead"]
        write = usage["cacheWrite"]
        fresh = usage["input"]
        self.cached += read
        self.prompt += read + write + fresh
        if jev_input_price is not None:
            # Pi records Jev at zero catalog cost. Its price charges only input.
            self.cached_input_usd += read * jev_input_price
            self.uncached_input_usd += (fresh + write) * jev_input_price
            return
        cost = usage["cost"]
        cached_usd = cost["cacheRead"]
        uncached_usd = cost["input"] + cost["cacheWrite"]
        output_usd = cost["output"]
        if not isclose(cached_usd + uncached_usd + output_usd, cost["total"], abs_tol=1e-8):
            raise ValueError(f"{self.source}: charged total differs from its input and output split")
        self.cached_input_usd += cached_usd
        self.uncached_input_usd += uncached_usd
        self.output_usd += output_usd

    def add_timing(self, milliseconds: float | None) -> None:
        if milliseconds is None:
            self.untimed_entries += 1
        elif not isfinite(milliseconds) or milliseconds < 0:
            raise ValueError(f"{self.source}: invalid call duration")
        else:
            self.calls_ms.append(milliseconds)


def collect(run: Path, slug: str, trace: Path | None, jev_price: float, model: str) -> Trial:
    results = list(run.glob("jobs/*/*/result.json"))
    if len(results) != 1:
        raise ValueError(f"{run}: expected one Harbor result, found {len(results)}")
    result_path = results[0]
    result = json.loads(result_path.read_text(encoding="utf-8"))
    outcome = task_outcome(result)
    if outcome["task_id"] != TASK_PREFIX + slug or outcome["status"] == "unverified":
        raise ValueError(f"{result_path}: expected a verified result for {slug}")
    agent = result["config"]["agent"]
    adapter = ROUTED_PI if trace is not None else SAFE_PI
    if agent["model_name"] != model or agent["name"] != adapter or agent["kwargs"]["version"] != PI_VERSION:
        raise ValueError(f"{result_path}: expected {adapter} with {model} in Pi {PI_VERSION}")
    trial = Trial(slug, outcome["status"], result_path, seconds(result["finished_at"], result["started_at"]))
    max_turns = agent["kwargs"]["max_turns"]
    trial.settings = (max_turns, "pinned")
    sessions = sorted(result_path.parent.glob("agent/pi/sessions/**/*.jsonl"))
    if len(sessions) != 1:
        raise ValueError(f"{result_path.parent}: expected one Pi session, found {len(sessions)}")

    usage_entries = []
    summary_count = 0
    assistant_count = 0
    for entry in jsonl(sessions[0]):
        kind = entry["type"]
        if kind == "message":
            message = entry["message"]
            if message["role"] != "assistant":
                continue
            trial.add_usage(message["usage"])
            if message["stopReason"] not in ("aborted", "error"):
                assistant_count += 1
                finished_ms = datetime.fromisoformat(entry["timestamp"]).timestamp() * 1000
                trial.add_timing(round(finished_ms) - message["timestamp"])
        elif kind == "usage":
            usage_entries.append(entry)
            is_jev = entry.get("kind") == "routing_probe"
            trial.add_usage(entry["usage"], jev_price if is_jev else None)
            if entry.get("kind") not in ("routing_probe", "subagent"):
                trial.add_timing(None)
        elif kind in ("compaction", "branch_summary"):
            if not entry.get("usage"):
                raise ValueError(f"{sessions[0]}: {kind} exists without recorded cost")
            trial.add_usage(entry["usage"])
            trial.add_timing(None)
            summary_count += 1
    if not assistant_count:
        raise ValueError(f"{sessions[0]}: no successful assistant calls")

    if trace is not None:
        decisions = list(jsonl(trace))
        startup = [row for row in decisions if row["type"] == "plugin_start"]
        if len(startup) != 1:
            raise ValueError(f"{trace}: expected one plugin startup")
        trial.settings = (max_turns, f"{startup[0]['engine']} (plugin {startup[0]['plugin_version']}, policy {startup[0]['policy_version']})")
        if not any(row["type"] == "receipt" for row in decisions):
            raise ValueError(f"{trace}: missing end-of-task receipt")
        task_decisions = 0
        direct = 0
        timed_usage_entries = 0
        for row in decisions:
            if row["type"] == "routing_probe" and row.get("usage"):
                trial.add_timing(row["latency_ms"] if row["status"] == "stop" else None)
                timed_usage_entries += 1
            if row["type"] != "decision":
                continue
            if row.get("outcome") != outcome:
                raise ValueError(f"{trace}: decision outcome differs from Harbor")
            if row.get("level") == "subtask":
                for call in row["response"]["calls"]:
                    trial.add_timing(call["latency_ms"] if call["stop_reason"] not in ("error", "aborted") else None)
                    timed_usage_entries += 1
            elif row.get("call") is None:
                direct += 1
            else:
                task_decisions += 1
                if row["from"] is not None and row["from"] != row["to"]:
                    trial.switches += 1
        if task_decisions < assistant_count:
            raise ValueError(f"{trace}: fewer routing decisions than successful assistant calls")
        # Cache warming may also make direct requests. Never silently omit the
        # cost of an unattributed direct call.
        warming = sum(entry.get("kind") == "cache_warm" for entry in usage_entries)
        if direct > summary_count + warming:
            raise ValueError(f"{trace}: direct requests without corresponding saved usage")
        if timed_usage_entries != sum(entry.get("kind") in ("routing_probe", "subagent") for entry in usage_entries):
            raise ValueError(f"{trace}: probe or sub-task usage is missing from the trace or Pi session")
    return trial


def render(runs: Path, traces: Path, task_file: Path, *, repo: Path = REPO) -> str:
    tasks = read_tasks(task_file)
    prices = yaml.safe_load((repo / "prices/prices.yaml").read_text(encoding="utf-8"))
    policy = yaml.safe_load((repo / "policy/policy.yaml").read_text(encoding="utf-8"))
    jev_price = prices["models"]["typesafe/jev-latest"]["tiers"][0]["input"] / 1e6
    groups = {}
    for config in CONFIGS:
        batch = runs / config
        found = {path.name for path in batch.iterdir() if path.is_dir()}
        if found != set(tasks):
            raise ValueError(f"{batch}: missing {sorted(set(tasks) - found)}, extra {sorted(found - set(tasks))}")
        groups[config] = [
            collect(
                batch / slug, slug, traces / config / f"{slug}.jsonl" if config == "Best" else None,
                jev_price, ROUTED_MODEL if config == "Best" else policy["models"][config]["model"],
            )
            for slug in tasks
        ]
    caps = {trial.settings[0] for trials in groups.values() for trial in trials}
    engines = {trial.settings[1] for trial in groups["Best"]}
    if len(caps) != 1 or len(engines) != 1:
        raise ValueError("Held-out comparison requires one turn cap and one Best engine, plugin and policy version")

    lines = [
        "# Held-out results",
        "",
        f"Best uses {next(iter(engines))}. Each trial had a {next(iter(caps))}-turn cap.",
        "",
        "| Configuration | Passed | USD per passed task | Cached input USD | Uncached input USD | Output USD | Cache hit rate | Median LLM call | Trial wall time by task | Switches |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |",
    ]
    for config, trials in groups.items():
        passed = sum(trial.status == "passed" for trial in trials)
        dollars = [
            f"${sum(getattr(trial, metric) for trial in trials) / passed:.8f}" if passed else "—"
            for metric in ("cost", "cached_input_usd", "uncached_input_usd", "output_usd")
        ]
        prompt = sum(trial.prompt for trial in trials)
        hit_rate = f"{sum(trial.cached for trial in trials) / prompt:.1%}" if prompt else "—"
        latencies = [ms for trial in trials for ms in trial.calls_ms]
        latency = f"{statistics.median(latencies) / 1000:.3f} s" if latencies else "—"
        wall = "<br>".join(f"[`{trial.slug}`]({trial.source.relative_to(repo).as_posix()}) {trial.wall_s:.1f} s" for trial in trials)
        lines.append(
            f"| {config} | {passed}/{len(tasks)} | {' | '.join(dollars)} | {hit_rate} | {latency} | {wall} | "
            f"{sum(trial.switches for trial in trials)} |"
        )
    lost = [best.slug for a, best in zip(groups["A"], groups["Best"]) if a.status == "passed" and best.status == "failed"]
    lines += [
        "",
        "A passed and Best failed on " + ", ".join(f"`{slug}`" for slug in lost) + "." if lost
        else "Best passed every task that A passed.",
        "",
        "Cost per pass includes the spend on failed tasks. Uncached input includes cache writes. "
        "Cache hit rate is cache reads divided by all prompt tokens. Trial wall time includes container setup, "
        "agent execution and verification. Switches count in-session changes between model tiers.",
        "",
        "Latency uses the saved Pi request and completion timestamps. It includes observed probes and sub-task "
        "calls. Background usage entries without valid timings are excluded from the median.",
    ]
    for config, trials in groups.items():
        untimed = sum(trial.untimed_entries for trial in trials)
        if untimed:
            lines.append(f"{config} has {untimed} usage entries without a successful call duration.")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--label", required=True, help="directory name under runs/ and traces/")
    parser.add_argument("--output", type=Path, help="write the table to this path after all evidence checks pass")
    args = parser.parse_args(argv)
    if not SAFE_NAME.fullmatch(args.label):
        parser.error("--label must be a run folder name")
    try:
        report = render(REPO / "runs" / args.label, REPO / "traces" / args.label, REPO / "HELDOUT.md")
        if args.output:
            args.output.write_text(report, encoding="utf-8")
        else:
            print(report, end="")
    except (OSError, ValueError, KeyError) as exc:
        parser.exit(1, f"Could not build results: {exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
