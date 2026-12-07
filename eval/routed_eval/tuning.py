"""Choose the tuning tasks: reproducible, from SWE-rebench's 2025 monthly splits only.

Two steps, both committed so anyone can rerun them:

    uv run python -m routed_eval.tuning snapshot --harbor-dir <downloaded dataset dir>
        Reads the 2025 splits of nebius/SWE-rebench-leaderboard (Hugging Face) and the
        task names in Harbor's swe-rebench/swe-rebench-leaderboard dataset. Writes
        eval/data/tuning_candidates.jsonl (no patch text, only what selection needs).

    uv run python -m routed_eval.tuning select --n 10 --seed 20261207
        Picks tasks for coverage, seeded: some whose reference fix touches a floor path
        (rules F1-F4 in policy/policy.yaml), a few long ones, the rest regular, one task
        per repository, and only images up to --max-image-gb (compressed, from Docker Hub,
        cached in eval/data/image_sizes.json). Writes eval/tuning_tasks.txt.

Never uses SWE-rebench's 2026 splits or the swe-rebench-07-2026 dataset, so the tuning set
cannot overlap any window the shared held-out list may come from.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
from datetime import date
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

import yaml

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / "eval" / "data"
CANDIDATES = DATA / "tuning_candidates.jsonl"
SIZES = DATA / "image_sizes.json"
OUT = REPO / "eval" / "tuning_tasks.txt"
HF_ROWS = "https://datasets-server.huggingface.co/rows"
HF_DATASET = "nebius/SWE-rebench-leaderboard"
SPLITS_2025 = [f"2025_{m:02d}" for m in range(1, 13)]
GB = 1e9


def changed_files(patch: str) -> list[str]:
    return sorted(set(re.findall(r"^diff --git a/(\S+) b/", patch or "", flags=re.M)))


def changed_lines(patch: str) -> int:
    return sum(1 for line in (patch or "").splitlines()
               if (line.startswith("+") or line.startswith("-")) and not line.startswith(("+++", "---")))


def glob_match(path: str, pattern: str) -> bool:
    """Match a repo-relative path against a policy glob.

    `**/` matches any number of leading folders (including none), a trailing `/**`
    matches anything below, and `*` and `?` stay within one path segment. The plugin's
    floors must use the same rules.
    """
    regex, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            regex, i = regex + "(?:.*/)?", i + 3
        elif pattern.startswith("/**", i) and i + 3 == len(pattern):
            regex, i = regex + "(?:/.*)?", i + 3
        elif pattern[i] == "*":
            regex, i = regex + "[^/]*", i + 1
        elif pattern[i] == "?":
            regex, i = regex + "[^/]", i + 1
        else:
            regex, i = regex + re.escape(pattern[i]), i + 1
    return re.fullmatch(regex, path) is not None


def floor_rules_hit(files: list[str], floors: list[dict]) -> list[str]:
    """Path-based floors (F1-F4) a reference fix would trigger. F5 needs file contents."""
    hits = []
    for rule in floors:
        globs = rule.get("path_globs") or []
        words = rule.get("path_contains") or []
        if any(any(glob_match(f.lower(), g) for g in globs) or any(w in f.lower() for w in words) for f in files):
            hits.append(rule["id"])
    return hits


def fetch_split(split: str) -> list[dict]:
    rows, offset = [], 0
    while True:
        query = urlencode({"dataset": HF_DATASET, "config": "default", "split": split, "offset": offset, "length": 100})
        with urlopen(f"{HF_ROWS}?{query}", timeout=60) as resp:
            page = json.load(resp)
        batch = [r["row"] for r in page.get("rows", [])]
        rows.extend(batch)
        offset += len(batch)
        if not batch or offset >= page.get("num_rows_total", 0):
            return rows


def snapshot(harbor_dir: Path) -> None:
    policy = yaml.safe_load((REPO / "policy" / "policy.yaml").read_text())
    floors = [r for r in policy["floors"]["rules"] if "python_imports" not in r]
    in_harbor = {p.name for p in harbor_dir.iterdir() if p.is_dir()}
    DATA.mkdir(parents=True, exist_ok=True)
    count = 0
    with CANDIDATES.open("w") as out:
        for split in SPLITS_2025:
            for row in fetch_split(split):
                files = changed_files(row.get("patch", ""))
                record = {
                    "instance_id": row["instance_id"], "split": split, "repo": row["repo"],
                    "created_at": row.get("created_at"), "image": row.get("image_name"),
                    "in_harbor": row["instance_id"] in in_harbor,
                    "files_changed": len(files), "lines_changed": changed_lines(row.get("patch", "")),
                    "fail_to_pass": len(row.get("FAIL_TO_PASS") or []), "floor_rules": floor_rules_hit(files, floors),
                }
                out.write(json.dumps(record) + "\n")
                count += 1
    meta = {"source": HF_DATASET, "splits": SPLITS_2025, "harbor_dataset": "swe-rebench/swe-rebench-leaderboard",
            "snapshot_date": date.today().isoformat(), "rows": count}
    (DATA / "tuning_candidates.meta.json").write_text(json.dumps(meta, indent=1) + "\n")
    print(f"{count} candidates written to {CANDIDATES}")


def image_gb(image: str, cache: dict) -> float | None:
    if image in cache:
        return cache[image]
    repo, _, tag = image.partition(":")
    try:
        with urlopen(f"https://hub.docker.com/v2/repositories/{repo}/tags/{tag or 'latest'}", timeout=20) as resp:
            cache[image] = round(json.load(resp)["full_size"] / GB, 2)
    except Exception:
        cache[image] = None
    return cache[image]


def select(n: int, seed: int, max_image_gb: float, n_floor: int, n_long: int, exclude: set[str],
           long_fraction: float = 0.05) -> None:
    rows = [json.loads(line) for line in CANDIDATES.read_text().splitlines()]
    pool = sorted((r for r in rows if r["in_harbor"] and r["fail_to_pass"] > 0 and r["instance_id"] not in exclude),
                  key=lambda r: r["instance_id"])
    # "Long" = the largest reference fixes (top 5% by lines changed, about 100+ lines):
    # a proxy, since a session's length is only known after running it.
    by_size = sorted(pool, key=lambda r: (r["lines_changed"], r["files_changed"]), reverse=True)
    long_ids = {r["instance_id"] for r in by_size[: max(1, round(len(by_size) * long_fraction))]}
    strata = {
        "floor": [r for r in pool if r["floor_rules"]],
        "long": [r for r in pool if r["instance_id"] in long_ids and not r["floor_rules"]],
        "regular": [r for r in pool if r["instance_id"] not in long_ids and not r["floor_rules"]],
    }
    rng = random.Random(seed)
    for members in strata.values():
        rng.shuffle(members)

    sizes = json.loads(SIZES.read_text()) if SIZES.exists() else {}
    chosen, repos = [], set()

    def take(stratum: str, quota: int) -> None:
        for r in strata[stratum]:
            if quota <= 0 or len(chosen) >= n:
                return
            if r["repo"] in repos:
                continue
            gb = image_gb(r["image"], sizes)
            if gb is None or gb > max_image_gb:
                continue
            chosen.append({**r, "stratum": stratum, "image_gb": gb})
            repos.add(r["repo"])
            quota -= 1

    take("floor", n_floor)
    take("long", n_long)
    take("regular", n - len(chosen))
    SIZES.write_text(json.dumps(dict(sorted(sizes.items())), indent=1) + "\n")

    lines = [f"# Tuning tasks: {len(chosen)} from SWE-rebench 2025 splits, seed {seed}, images <= {max_image_gb} GB.",
             f"# Generated by: uv run python -m routed_eval.tuning select --n {n} --seed {seed}"
             + (f" --exclude {','.join(sorted(exclude))}" if exclude else ""),
             "# Harbor task names are swe-rebench/<id>. Columns after # are for reading only."]
    for r in chosen:
        lines.append(f"{r['instance_id']:55s} # {r['split']} {r['stratum']:7s} files={r['files_changed']} "
                     f"lines={r['lines_changed']} floors={','.join(r['floor_rules']) or '-'} image={r['image_gb']}GB")
    OUT.write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("snapshot")
    s.add_argument("--harbor-dir", type=Path, required=True)
    c = sub.add_parser("select")
    c.add_argument("--n", type=int, default=10)
    c.add_argument("--seed", type=int, default=20261207)
    c.add_argument("--max-image-gb", type=float, default=1.5)
    c.add_argument("--n-floor", type=int, default=3)
    c.add_argument("--n-long", type=int, default=2)
    c.add_argument("--exclude", default="", help="comma-separated instance ids to leave out (e.g. failed the oracle)")
    args = ap.parse_args()
    if args.cmd == "snapshot":
        snapshot(args.harbor_dir)
    else:
        select(args.n, args.seed, args.max_image_gb, args.n_floor, args.n_long,
               {x for x in args.exclude.split(",") if x})
    return 0


if __name__ == "__main__":
    sys.exit(main())
