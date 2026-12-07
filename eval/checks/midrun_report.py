"""Summarise the mid-run model-change test (I0.2) from its events.jsonl files.

    uv run python checks/midrun_report.py <output dir containing alternate/, setmodel/, effort/>

Prints, per experiment, one row per model call: what route() chose (alternate mode),
the model the request was sent to, the model that answered, tokens and cost.
"""

import json
import sys
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
PRICES = yaml.safe_load((REPO / "prices" / "prices.yaml").read_text())["models"]


def cost(model_key: str, usage: dict) -> float | None:
    model = PRICES.get(model_key)
    if not model or not usage:
        return None
    prompt = usage.get("input", 0) + usage.get("cacheRead", 0) + usage.get("cacheWrite", 0)
    tier = next(t for t in model["tiers"] if t["up_to_prompt_tokens"] is None or prompt <= t["up_to_prompt_tokens"])
    return (usage.get("input", 0) * tier["input"] + usage.get("cacheRead", 0) * tier["cache_read"]
            + usage.get("cacheWrite", 0) * tier["cache_write"] + usage.get("output", 0) * tier["output"]) / 1e6


def report(mode_dir: Path) -> dict:
    events = [json.loads(line) for line in (mode_dir / "events.jsonl").read_text().splitlines()]
    routes = [e for e in events if e["event"] == "route"]
    requests = [e for e in events if e["event"] == "request"]
    responses = [e for e in events if e["event"] == "response"]
    marks = [e for e in events if e["event"] in ("set_model", "set_thinking_level")]
    print(f"\n== {mode_dir.name}: {len(requests)} requests, {len(responses)} responses, {len(routes)} route() calls")
    for mark in marks:
        print(f"   {mark['event']} after turn {mark['after_turn']} -> {mark['to']}")
    total = 0.0
    for i, resp in enumerate(responses):
        req = requests[i] if i < len(requests) else {}
        route = routes[i]["chosen"] if i < len(routes) else "-"
        u = resp.get("usage") or {}
        c = cost(f"{resp['provider']}/{resp['model']}", u)
        total += c or 0
        print(f"   call {i + 1}: route={route:30s} sent={str(req.get('model')):24s} answered={resp['provider']}/{resp['model']}"
              f" thinking={resp.get('thinkingLevel')} in={u.get('input')} cacheRead={u.get('cacheRead')}"
              f" cacheWrite={u.get('cacheWrite')} out={u.get('output')} cost=${c if c is None else round(c, 5)}"
              f" effort_field={req.get('reasoning') or req.get('output_config')} config_update={req.get('has_configuration_update')}")
    print(f"   total ${total:.5f}")
    return {"mode": mode_dir.name, "calls": len(responses), "route_calls": len(routes), "cost_usd": round(total, 6)}


if __name__ == "__main__":
    base = Path(sys.argv[1])
    summary = [report(d) for d in sorted(base.iterdir()) if (d / "events.jsonl").exists()]
    print("\n" + json.dumps(summary))
