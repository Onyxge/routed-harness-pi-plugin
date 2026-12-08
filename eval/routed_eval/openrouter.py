"""OpenRouter billing lookups for run accounting. The key is read from .env in-process,
so it never appears on a command line.

    uv run python -m routed_eval.openrouter usage            # key's total spend so far
    uv run python -m routed_eval.openrouter generations RUN  # per-call host, tokens and cost
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from urllib.request import Request, urlopen

from routed_eval.guard import REPO, load_env_file

API = "https://openrouter.ai/api/v1"


def _get(path: str) -> dict:
    key = load_env_file(REPO / ".env")["OPENROUTER_API_KEY"]
    req = Request(API + path, headers={"Authorization": f"Bearer {key}"})
    with urlopen(req, timeout=30) as resp:
        return json.load(resp)


def key_usage() -> dict:
    data = _get("/key").get("data", {})
    return {k: data.get(k) for k in ("usage", "limit", "limit_remaining")}


def generation(gen_id: str, retries: int = 3) -> dict:
    """One call's billing record. OpenRouter can take a few seconds to publish it."""
    for attempt in range(retries):
        try:
            return _get(f"/generation?id={gen_id}").get("data", {})
        except Exception:
            time.sleep(3 * (attempt + 1))
    return {}


def session_response_ids(run_dir: Path) -> list[dict]:
    """Assistant messages in the Pi session files under a run folder, in order."""
    calls = []
    for path in sorted(run_dir.rglob("pi/sessions/**/*.jsonl")):
        for line in path.read_text().splitlines():
            entry = json.loads(line)
            msg = entry.get("message") or {}
            if entry.get("type") == "message" and msg.get("role") == "assistant":
                calls.append({"responseId": msg.get("responseId"), "provider": msg.get("provider"),
                              "model": msg.get("model"), "usage": msg.get("usage"),
                              "timestamp": msg.get("timestamp"), "stopReason": msg.get("stopReason")})
    return calls


def main() -> int:
    if sys.argv[1:2] == ["usage"]:
        print(json.dumps(key_usage()))
        return 0
    if sys.argv[1:2] == ["generations"] and len(sys.argv) > 2:
        run_dir = Path(sys.argv[2])
        rows = []
        for call in session_response_ids(run_dir):
            gid = call["responseId"]
            if call["provider"] not in (None, "openrouter"):
                # Routed runs mix providers; other providers' calls are billed elsewhere.
                rows.append({"responseId": gid, "pi_provider": call["provider"], "model": call["model"],
                             "cost_usd": None, "pi_usage": call["usage"]})
                continue
            g = generation(gid) if gid else {}
            rows.append({"responseId": gid, "pi_provider": "openrouter", "model": call["model"],
                         "provider": g.get("provider_name"),
                         "native_prompt": g.get("native_tokens_prompt"),
                         "native_cached": g.get("native_tokens_cached"),
                         "native_completion": g.get("native_tokens_completion"),
                         "native_reasoning": g.get("native_tokens_reasoning"),
                         "cost_usd": g.get("total_cost"), "cache_discount": g.get("cache_discount"),
                         "pi_usage": call["usage"]})
        out = run_dir / "openrouter_generations.json"
        out.write_text(json.dumps(rows, indent=1))
        print(f"{len(rows)} calls written to {out}")
        return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main())
