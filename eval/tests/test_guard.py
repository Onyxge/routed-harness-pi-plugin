"""The guard prunes only this task's build-cache records, never other users'."""

import fcntl
from unittest.mock import Mock

from routed_eval import guard
from routed_eval.guard import task_buildcache_ids, task_image_repo

SLUG = "valohai__valohai-cli-321"
IMAGE = "docker.io/" + task_image_repo(SLUG) + ":latest@sha256:abc"


def rec(rid, description, parents=()):
    return {"ID": rid, "Description": description, "Parents": list(parents)}


def test_image_repo_follows_swe_rebench_naming():
    assert task_image_repo(SLUG) == "swerebench/sweb.eval.x86_64.valohai_1776_valohai-cli-321"


def test_takes_the_base_image_and_its_new_descendants_only():
    records = [
        rec("base1", "pulled from " + IMAGE),
        rec("base2", "pulled from " + IMAGE, ["base1"]),
        rec("uv", "mount / from exec /bin/bash -c (curl -fsSL \"$UV_URL\" ...)", ["base2"]),
        rec("logs", "mount / from exec /bin/bash -c mkdir -p /logs", ["uv"]),
        rec("ctx", "local source for context"),
        rec("other-base", "pulled from docker.io/library/python:3.12-slim"),
        rec("other-step", "mount / from exec pip install x", ["other-base"]),
        rec("old-child", "mount / from exec echo kept", ["base2"]),
    ]
    new_ids = {"base1", "base2", "uv", "logs", "ctx", "other-base", "other-step"}
    ours = task_buildcache_ids(SLUG, records, new_ids)
    assert ours == {"base1", "base2", "uv", "logs"}


def test_a_different_task_is_left_alone():
    records = [rec("b", "pulled from docker.io/" + task_image_repo("other__repo-1") + ":latest")]
    assert task_buildcache_ids(SLUG, records, {"b"}) == set()


def test_harbor_containers_are_recognised_by_compose_project():
    from routed_eval.guard import is_harbor
    # Observed in the 7 Dec Sol run: project valohai__valohai-cli-321__denuu36__env.
    assert is_harbor("valohai__valohai-cli-321__denuu36__env", "valohai__valohai-cli-321__denuu36__env-main")
    assert is_harbor("", "hb__valohai__valohai-cli-321:abc")
    # Staging services on the same server are never matched.
    assert not is_harbor("tenx-compass-fresh-20260917", "tenx_compass:check-8a93e2b")
    assert not is_harbor("", "ttms-platform:dev-339633f")


def test_guard_refuses_a_second_run_while_the_first_is_building(monkeypatch, tmp_path):
    lock_path = tmp_path / "harbor.lock"
    monkeypatch.setattr(guard, "LOCK_PATH", lock_path)
    run = Mock()
    monkeypatch.setattr(guard, "run", run)

    with lock_path.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert guard.main(["--label", "other-run", "--task", f"swe-rebench/{SLUG}"]) == 1

    run.assert_not_called()


def test_guard_uses_the_package_slug_for_preflight(monkeypatch):
    preflight = Mock(return_value=guard.Preflight(ok=True))
    monkeypatch.setattr(guard, "preflight", preflight)

    assert guard.main(["--label", "name-check", "--task", f"swe-rebench/{SLUG}", "--preflight-only"]) == 0

    preflight.assert_called_once_with(SLUG)
