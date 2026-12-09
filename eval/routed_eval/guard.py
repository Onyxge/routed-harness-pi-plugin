"""Guarded Harbor runs on the shared staging server.

Rules (decided 7 Dec 2026):
- One task at a time (Harbor -n 1).
- The task container's memory is capped so the server keeps at least 3 GB available.
- Start only with at least 25 GB of disk free; stop if it drops under 10 GB.
- The agent gets 45 minutes; the whole run is stopped at 70 minutes.
- Stop (never retry) if memory or disk crosses a limit, a staging container
  becomes unhealthy, restarts or stops, or a key shows up on a host command line.
- Clean up only this run's containers and images, by name. Never prune.
- API keys go into the Harbor process environment, never on a command line
  (use the SafePi agent, which carries them into the container in a file).

Usage, from eval/:
    uv run python -m routed_eval.guard --label sol-smoke \
        --agent routed_eval.safe_pi:SafePi --model openrouter/openai/gpt-6.2-sol \
        --task "*valohai__valohai-cli-321"
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen

from . import ROUTED_PROVIDER_KEYS, routed_provider_keys

REPO = Path(__file__).resolve().parents[2]
EVAL_DIR = REPO / "eval"
DATASET = "swe-rebench/swe-rebench-leaderboard"
PI_VERSION = "1.8.0"

GB = 1024**3
MIN_DISK_START_GB = 25
MIN_DISK_DURING_GB = 10
MIN_MEM_FREE_MB = 3 * 1024
TASK_MEM_MB = 8 * 1024
MIN_TASK_MEM_MB = 6 * 1024
MAX_LOAD_1M = 4.0  # half of this server's 8 CPUs
MAX_STAGING_CPU_PCT = 150.0
RUN_HARD_LIMIT_S = 70 * 60
SAMPLE_EVERY_S = 15
LOCK_PATH = Path(tempfile.gettempdir()) / f"routed-harbor-{os.getuid()}.lock"

# Model provider prefix -> the keys that run needs.
PROVIDER_KEYS = {
    "anthropic": ("ANTHROPIC_API_KEY",),
    "openrouter": ("OPENROUTER_API_KEY",),
    "groq": ("GROQ_API_KEY",),
    "nvidia": ("NVIDIA_API_KEY",),
    "typesafe": ("TYPESAFE_API_KEY",),
    "routed": ROUTED_PROVIDER_KEYS,
}


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sh(*args: str, timeout: int = 60) -> str:
    out = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    return out.stdout


def mem_available_mb() -> int:
    for line in Path("/proc/meminfo").read_text().splitlines():
        if line.startswith("MemAvailable:"):
            return int(line.split()[1]) // 1024
    raise RuntimeError("MemAvailable not found")


def disk_free_gb(path: str = "/") -> float:
    return shutil.disk_usage(path).free / GB


def load_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return {k: v for k, v in values.items() if v}


@dataclass
class Container:
    id: str
    name: str
    image: str
    status: str
    project: str = ""
    restarts: int = 0

    @property
    def unhealthy(self) -> bool:
        s = self.status.lower()
        return "unhealthy" in s or s.startswith("restarting") or not s.startswith("up")


def containers() -> list[Container]:
    rows = sh("docker", "ps", "-a", "--format",
              '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Label "com.docker.compose.project"}}')
    found = []
    for row in rows.splitlines():
        cid, name, image, status, project = (row.split("\t") + [""] * 5)[:5]
        found.append(Container(cid, name, image, status, project))
    if found:
        counts = sh("docker", "inspect", "-f", "{{.Id}} {{.RestartCount}}", *[c.id for c in found])
        by_prefix = {line.split()[0][:12]: int(line.split()[1]) for line in counts.splitlines() if line.strip()}
        for c in found:
            c.restarts = by_prefix.get(c.id[:12], 0)
    return found


def is_harbor(project: str, image: str) -> bool:
    """Harbor task containers: compose project '<task>__<trial>__env' (observed with
    Harbor 0.28.0), or an image Harbor built (named hb__<environment>)."""
    return project.endswith("__env") or image.startswith("hb__")


def is_ours(c: "Container") -> bool:
    return is_harbor(c.project, c.image)


def staging_cpu() -> dict[str, float]:
    rows = sh("docker", "stats", "--no-stream", "--format", "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}", timeout=90)
    usage = {}
    for row in rows.splitlines():
        name, cpu, _mem = row.split("\t", 2)
        try:
            usage[name] = float(cpu.rstrip("%"))
        except ValueError:
            pass
    return usage


def secrets_on_command_lines(secrets: list[str]) -> bool:
    """True if any secret value appears in any process's command line."""
    needles = [s.encode() for s in secrets if len(s) >= 12]
    if not needles:
        return False
    for proc in Path("/proc").iterdir():
        if not proc.name.isdigit():
            continue
        try:
            data = (proc / "cmdline").read_bytes()
        except OSError:
            continue
        if any(n in data for n in needles):
            return True
    return False


@dataclass
class Preflight:
    ok: bool
    reasons: list[str] = field(default_factory=list)
    memory_cap_mb: int = 0
    snapshot: dict = field(default_factory=dict)


def preflight(task_slug: str | None = None) -> Preflight:
    reasons: list[str] = []
    disk = disk_free_gb()
    image_gb = estimated_image_gb(task_slug) if task_slug and "*" not in task_slug else None
    if image_gb is not None and disk - image_gb < MIN_DISK_DURING_GB + 2:
        reasons.append(f"the task image (~{image_gb:.1f} GB unpacked) would leave {disk - image_gb:.1f} GB free")
    mem = mem_available_mb()
    load1 = os.getloadavg()[0]
    cs = containers()
    ours_running = [c.name for c in cs if is_ours(c) and c.status.lower().startswith("up")]
    staging = [c for c in cs if not is_ours(c) and c.status.lower().startswith("up")]
    sick = [c.name for c in staging if c.unhealthy]
    cpu = staging_cpu()
    our_names = {c.name for c in cs if is_ours(c)}
    busy = [f"{n} {p:.0f}%" for n, p in cpu.items() if p > MAX_STAGING_CPU_PCT and n not in our_names]

    cap = min(TASK_MEM_MB, mem - MIN_MEM_FREE_MB - 512)
    if disk < MIN_DISK_START_GB:
        reasons.append(f"disk free {disk:.1f} GB < {MIN_DISK_START_GB} GB")
    if cap < MIN_TASK_MEM_MB:
        reasons.append(f"memory: {mem} MB available leaves a {cap} MB cap (< {MIN_TASK_MEM_MB} MB)")
    if load1 > MAX_LOAD_1M:
        reasons.append(f"server busy: 1-min load {load1:.2f} > {MAX_LOAD_1M}")
    if busy:
        reasons.append("staging busy: " + ", ".join(busy))
    if sick:
        reasons.append("staging containers not healthy: " + ", ".join(sick))
    if ours_running:
        reasons.append("another Harbor task is running: " + ", ".join(ours_running))

    snapshot = {
        "at": now(),
        "disk_free_gb": round(disk, 1),
        "task_image_estimate_gb": None if image_gb is None else round(image_gb, 1),
        "mem_available_mb": mem,
        "load_1m": round(load1, 2),
        "staging": {c.name: {"status": c.status, "restarts": c.restarts} for c in staging},
    }
    return Preflight(ok=not reasons, reasons=reasons, memory_cap_mb=max(cap, 0), snapshot=snapshot)


def task_image_repo(task_slug: str) -> str:
    """SWE-rebench's base image for a task (Harbor builds FROM it)."""
    return "swerebench/sweb.eval.x86_64." + task_slug.lower().replace("__", "_1776_")


def buildcache_records() -> list[dict]:
    out = sh("docker", "buildx", "du", "--format", "json", timeout=180)
    return [json.loads(line) for line in out.splitlines() if line.strip().startswith("{")]


def task_buildcache_ids(task_slug: str, records: list[dict], new_ids: set[str]) -> set[str]:
    """Build-cache records that belong to this task's image.

    BuildKit keeps the pulled base image in its build cache (reported as 0 B,
    and never listed by `docker images`), so Harbor's --delete leaves 1-4 GB
    behind per new task. Ours: records pulled from this task's swerebench image,
    plus records created during this run that descend from them. Local-source
    records (a few bytes) cannot be tied to this run, so they are left alone.
    """
    repo = task_image_repo(task_slug)
    ours = {r["ID"] for r in records if repo in r.get("Description", "")}
    changed = True
    while changed:
        changed = False
        for r in records:
            if r["ID"] in new_ids and r["ID"] not in ours and set(r.get("Parents") or []) & ours:
                ours.add(r["ID"])
                changed = True
    return ours


def prune_buildcache(ids: set[str], log: list[str]) -> set[str]:
    """Prune exactly these records, one id per call. Children must go before
    their parents, so repeat passes until nothing more is removed."""
    remaining = set(ids)
    while remaining:
        for record_id in sorted(remaining):
            sh("docker", "buildx", "prune", "-f", "--filter", f"id={record_id}", timeout=180)
        still = {r["ID"] for r in buildcache_records()} & remaining
        if len(still) == len(remaining):
            break
        log.append(f"pruned {len(remaining) - len(still)} build-cache records")
        remaining = still
    return remaining


def estimated_image_gb(task_slug: str) -> float | None:
    """Unpacked size of the task's base image if it still has to be pulled:
    compressed size from Docker Hub x 2.5. 0 when it is already cached."""
    repo = task_image_repo(task_slug)
    if any(repo in r.get("Description", "") for r in buildcache_records()):
        return 0.0
    try:
        with urlopen(f"https://hub.docker.com/v2/repositories/{repo}/tags/latest", timeout=20) as resp:
            return json.load(resp)["full_size"] * 2.5 / GB
    except Exception:
        return None


def cleanup(task_slug: str, before_ids: set[str], log: list[str]) -> None:
    """Remove this run's containers and images: new since start, hb__ names, this task."""
    slug = task_slug.lower()
    for c in containers():
        if c.id in before_ids or not is_ours(c):
            continue
        if slug in c.project.lower() or slug in c.name.lower() or slug in c.image.lower():
            sh("docker", "rm", "-f", c.id)
            log.append(f"removed container {c.name}")
    images = sh("docker", "images", "--format", "{{.Repository}}:{{.Tag}}\t{{.ID}}")
    for row in images.splitlines():
        ref, image_id = row.split("\t")
        r = ref.lower()
        mine = (r.startswith("hb__") and slug in r) or (
            r.startswith("swerebench/sweb.eval") and slug.replace("__", "_1776_") in r
        )
        if mine:
            sh("docker", "rmi", "-f", image_id)
            log.append(f"removed image {ref}")


def stop(proc: subprocess.Popen, log: list[str]) -> None:
    for sig, wait in ((signal.SIGINT, 90), (signal.SIGTERM, 30), (signal.SIGKILL, 10)):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            return
        log.append(f"sent {sig.name} to harbor")
        try:
            proc.wait(timeout=wait)
            return
        except subprocess.TimeoutExpired:
            continue


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--label", required=True, help="short name for this run's folder")
    ap.add_argument("--task", required=True, help="Harbor task name or glob, e.g. 'swe-rebench/valohai__valohai-cli-321'")
    ap.add_argument("--run-dir", type=Path, help="new directory for this run (defaults to runs/smoke)")
    ap.add_argument("--agent", default="routed_eval.safe_pi:SafePi")
    ap.add_argument("--model", help="provider/model, e.g. openrouter/openai/gpt-6.2-sol")
    ap.add_argument("--keycheck", action="store_true",
                    help="free test: check keys and RoutedPi startup, call no model")
    ap.add_argument("--preflight-only", action="store_true")
    ap.add_argument("--keep-build-cache", action="store_true",
                    help="keep this task's base image cached (iterating on one task); clean up when switching")
    ap.add_argument("--max-turns", type=int,
                    help="Harbor's Pi turn cap (--ak max_turns); use the same value for every configuration")
    args = ap.parse_args(argv)
    if args.preflight_only:
        return run(args)

    # Preflight sees running containers. The lock also covers the time when
    # Harbor is still pulling or building an image.
    with LOCK_PATH.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Not starting: another guarded Harbor run is active.")
            return 1
        return run(args)


def run(args: argparse.Namespace) -> int:
    task_slug = args.task.rsplit("/", 1)[-1].strip("*")
    run_dir = args.run_dir or (
        REPO / "runs" / "smoke" / f"{datetime.now(timezone.utc):%Y-%m-%dT%H-%M-%SZ}_{args.label}"
    )
    run_dir = run_dir.resolve()
    log: list[str] = []
    record: dict = {"label": args.label, "task": args.task, "agent": args.agent, "model": args.model}

    pf = preflight(task_slug)
    record["preflight"] = {"ok": pf.ok, "reasons": pf.reasons, "memory_cap_mb": pf.memory_cap_mb, **pf.snapshot}
    print(json.dumps(record["preflight"], indent=1))
    if args.preflight_only:
        return 0 if pf.ok else 1
    if not pf.ok:
        print("Not starting: " + "; ".join(pf.reasons))
        return 1

    # Pass only the selected provider's keys, in the environment only.
    env = dict(os.environ)
    for names in PROVIDER_KEYS.values():
        for name in names:
            env.pop(name, None)
    secrets: list[str] = []
    if args.model:
        provider = args.model.split("/", 1)[0]
        dotenv = load_env_file(REPO / ".env")
        names = PROVIDER_KEYS.get(provider, ())
        if provider == "routed":
            engine = env.get("ROUTED_ENGINE", "rules")
            if engine not in ("rules", "jev"):
                print(f"Not starting: unknown routing engine {engine!r}")
                return 1
            names = routed_provider_keys(engine)
            record["engine"] = engine
        for key_name in names:
            if key_name not in dotenv:
                print(f"Not starting: {key_name} is empty in .env")
                return 1
            env[key_name] = dotenv[key_name]
            secrets.append(dotenv[key_name])
    env.pop("ROUTED_KEYCHECK", None)
    if args.keycheck:
        env["ROUTED_KEYCHECK"] = "1"

    try:
        run_dir.mkdir(parents=True)
    except FileExistsError:
        print(f"Not starting: run folder already exists at {run_dir}")
        return 1
    cmd = ["uv", "run", "-q", "harbor", "run", "-d", DATASET, "-a", args.agent, "-i", args.task,
           "-n", "1", "-o", str(run_dir / "jobs"), "--quiet",
           "--override-memory-mb", str(pf.memory_cap_mb), "--memory", "limit",
           "--agent-timeout-multiplier", "0.9",               # 3000 s -> 45 min
           "--verifier-timeout-multiplier", "0.2",            # 3000 s -> 10 min
           "--environment-build-timeout-multiplier", "0.34"]  # 1800 s -> ~10 min
    if args.model:
        cmd += ["-m", args.model]
    if "pi" in args.agent.lower():
        cmd += ["--ak", f"version={PI_VERSION}"]
        if args.max_turns:
            cmd += ["--ak", f"max_turns={args.max_turns}"]
    record["command"] = cmd  # holds no secrets by construction

    before = containers()
    before_ids = {c.id for c in before}
    cache_before = {r["ID"] for r in buildcache_records()}
    disk_before = disk_free_gb()
    # Only containers that were up at the start count as staging services to watch.
    staging_before = {c.name: c.restarts for c in before
                      if not is_ours(c) and c.status.lower().startswith("up")}
    started = time.time()
    stop_reason = None
    with open(run_dir / "harbor.log", "w") as out, open(run_dir / "watchdog.jsonl", "w") as wd:
        proc = subprocess.Popen(cmd, cwd=EVAL_DIR, env=env, stdout=out, stderr=subprocess.STDOUT,
                                start_new_session=True)
        try:
            while proc.poll() is None:
                time.sleep(SAMPLE_EVERY_S)
                if proc.poll() is not None:
                    break
                mem, disk = mem_available_mb(), disk_free_gb()
                cs = containers()
                staging = [c for c in cs if not is_ours(c)]
                sick = [c.name for c in staging if c.name in staging_before and
                        (c.unhealthy or c.restarts > staging_before[c.name])]
                leaked = secrets_on_command_lines(secrets)
                # Harbor names containers after the compose project, not hb__; only
                # their images carry the hb__ prefix, so match stats rows by name.
                our_names = {c.name for c in cs if is_ours(c)}
                stats = sh("docker", "stats", "--no-stream", "--format",
                           "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}", timeout=90).splitlines()
                rows = [r.split("\t") for r in stats if r.count("\t") == 2]
                staging_cpu_max = max((float(cpu.rstrip("%")) for name, cpu, _ in rows
                                       if name not in our_names
                                       and cpu.rstrip("%").replace(".", "", 1).isdigit()), default=0.0)
                sample = {"at": now(), "elapsed_s": int(time.time() - started), "mem_available_mb": mem,
                          "disk_free_gb": round(disk, 1), "load_1m": round(os.getloadavg()[0], 2),
                          "ours": [f"{c.name} {c.status}" for c in cs if is_ours(c)],
                          "ours_stats": ["\t".join(r) for r in rows if r[0] in our_names],
                          "staging_cpu_max_pct": staging_cpu_max,
                          "staging_problems": sick, "key_on_command_line": leaked}
                wd.write(json.dumps(sample) + "\n")
                wd.flush()
                if mem < MIN_MEM_FREE_MB:
                    stop_reason = f"memory available {mem} MB < {MIN_MEM_FREE_MB} MB"
                elif disk < MIN_DISK_DURING_GB:
                    stop_reason = f"disk free {disk:.1f} GB < {MIN_DISK_DURING_GB} GB"
                elif sick:
                    stop_reason = "staging containers unhealthy or restarted: " + ", ".join(sick)
                elif leaked:
                    stop_reason = "an API key appeared on a host command line"
                elif time.time() - started > RUN_HARD_LIMIT_S:
                    stop_reason = f"run exceeded {RUN_HARD_LIMIT_S // 60} minutes"
                if stop_reason:
                    log.append(f"stopping: {stop_reason}")
                    stop(proc, log)
                    break
        except KeyboardInterrupt:
            stop_reason = "interrupted"
            log.append("stopping: interrupted")
            stop(proc, log)
        exit_code = proc.wait()

    cleanup(task_slug, before_ids, log)
    records = buildcache_records()
    ours = task_buildcache_ids(task_slug, records, {r["ID"] for r in records} - cache_before)
    if args.keep_build_cache:
        log.append(f"kept {len(ours)} build-cache records for {task_image_repo(task_slug)}")
    elif ours:
        left = prune_buildcache(ours, log)
        if left:
            log.append(f"could not prune build-cache records: {sorted(left)}")
    disk_after = disk_free_gb()
    if not args.keep_build_cache and disk_after < disk_before - 0.5:
        log.append(f"WARNING: disk free {disk_after:.1f} GB after cleanup, "
                   f"{disk_before - disk_after:.1f} GB below the {disk_before:.1f} GB before the run")
    record.update({
        "started_at": datetime.fromtimestamp(started, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "finished_at": now(), "elapsed_s": int(time.time() - started),
        "harbor_exit": exit_code, "stopped": stop_reason, "actions": log,
        "disk_free_gb_before": round(disk_before, 1),
        "after": {"disk_free_gb": round(disk_after, 1), "mem_available_mb": mem_available_mb()},
    })
    (run_dir / "guard.json").write_text(json.dumps(record, indent=1))
    print(json.dumps({k: record[k] for k in ("harbor_exit", "stopped", "elapsed_s", "actions", "after")}, indent=1))
    print(f"run folder: {run_dir}")
    return 0 if exit_code == 0 and not stop_reason else 2


if __name__ == "__main__":
    sys.exit(main())
