"""The price table is well formed and reproduces a real provider bill."""

import json
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
PRICES = yaml.safe_load((REPO / "prices" / "prices.yaml").read_text())
SOL = "openrouter/openai/gpt-6.2-sol"
RUN_B = REPO / "runs" / "smoke" / "2026-12-07T18-53-50Z_sol-A-smoke" / "openrouter_generations.json"


def tier_for(model: str, prompt_tokens: int) -> dict:
    for tier in PRICES["models"][model]["tiers"]:
        limit = tier["up_to_prompt_tokens"]
        if limit is None or prompt_tokens <= limit:
            return tier
    raise AssertionError("no tier matched")


def call_cost(model: str, usage: dict) -> float:
    prompt = usage["input"] + usage["cacheRead"] + usage["cacheWrite"]
    t = tier_for(model, prompt)
    return (usage["input"] * t["input"] + usage["cacheRead"] * t["cache_read"]
            + usage["cacheWrite"] * t["cache_write"] + usage["output"] * t["output"]) / 1e6


def test_every_model_has_sources_and_complete_tiers():
    for name, model in PRICES["models"].items():
        assert model["sources"], name
        assert model["tiers"][-1]["up_to_prompt_tokens"] is None, name
        for tier in model["tiers"]:
            assert {"input", "cache_read", "cache_write", "output"} <= tier.keys(), name


def test_tiers_switch_at_the_published_thresholds():
    assert tier_for(SOL, 272_000)["input"] == 2.00
    assert tier_for(SOL, 272_001)["input"] == 4.00
    assert tier_for("anthropic/claude-haiku-5-5", 100_001)["cache_read"] == 0.05


def test_table_reproduces_openrouter_bill_for_run_b():
    """Run (b): OpenRouter billed $0.1121419 for 19 Sol calls."""
    calls = json.loads(RUN_B.read_text())
    ours = sum(call_cost(SOL, c["pi_usage"]) for c in calls)
    billed = sum(c["cost_usd"] for c in calls)
    assert abs(ours - billed) < 1e-6
    assert abs(billed - 0.1121419) < 1e-6
