"""SafePi keeps API keys off host command lines and still delivers them to Pi."""

import asyncio
import os
import subprocess

import pytest
from harbor.agents.installed.base import BaseInstalledAgent

from routed_eval import safe_pi
from routed_eval.safe_pi import SafePi, keys_file_content, split_secrets, wrap_command

FAKE_KEY = "sk-or-v1-FAKEFAKEFAKE'quote\"and$dollar"


def test_split_secrets_separates_keys_from_public_vars():
    public, secret = split_secrets({"OPENROUTER_API_KEY": "k", "PI_INSTRUCTION_AB12": "fix the bug"})
    assert secret == {"OPENROUTER_API_KEY": "k"}
    assert public == {"PI_INSTRUCTION_AB12": "fix the bug"}


@pytest.mark.parametrize("shell", ["sh", "bash"])
def test_wrapped_command_sources_keys_then_deletes_the_file(tmp_path, shell):
    keys = tmp_path / "keys.env"
    keys.write_text(keys_file_content({"OPENROUTER_API_KEY": FAKE_KEY}))
    command = wrap_command('printf "%s" "$OPENROUTER_API_KEY"', path=str(keys))
    out = subprocess.run([shell, "-c", command], capture_output=True, text=True, check=True)
    assert out.stdout == FAKE_KEY
    assert not keys.exists()


@pytest.mark.parametrize("shell", ["sh", "bash"])
def test_missing_keys_file_fails_with_a_recognisable_code(tmp_path, shell):
    command = wrap_command("echo should-not-run", path=str(tmp_path / "absent.env"))
    out = subprocess.run([shell, "-c", command], capture_output=True, text=True)
    assert out.returncode == safe_pi.KEYS_UNREADABLE_EXIT
    assert "should-not-run" not in out.stdout


def _agent_with_captures(monkeypatch):
    calls, uploads = [], []

    async def fake_parent_exec(self, environment, command, env=None, cwd=None, timeout_sec=None):
        calls.append({"command": command, "env": env})

    async def fake_upload(environment, *, content, remote_path, filename):
        uploads.append({"content": content, "remote_path": remote_path})

    monkeypatch.setattr(BaseInstalledAgent, "exec_as_agent", fake_parent_exec)
    agent = object.__new__(SafePi)  # skip Harbor's constructor; only exec_as_agent is under test
    agent._upload_config_text = fake_upload
    return agent, calls, uploads


def test_exec_moves_keys_into_an_uploaded_file(monkeypatch):
    agent, calls, uploads = _agent_with_captures(monkeypatch)
    env = {"OPENROUTER_API_KEY": FAKE_KEY, "PI_INSTRUCTION_AB12": "fix the bug"}  # gitleaks:allow (made-up test key)
    asyncio.run(agent.exec_as_agent(None, "pi --print", env=env))

    assert uploads and uploads[0]["remote_path"] == safe_pi.KEYS_PATH
    assert "export OPENROUTER_API_KEY=" in uploads[0]["content"]
    sent = calls[0]
    assert sent["env"] == {"PI_INSTRUCTION_AB12": "fix the bug"}
    assert sent["command"].startswith(f"[ -r {safe_pi.KEYS_PATH} ] ")
    assert sent["command"].endswith("pi --print")
    assert FAKE_KEY not in sent["command"]
    assert all(FAKE_KEY not in v for v in sent["env"].values())


def test_exec_without_keys_is_unchanged(monkeypatch):
    agent, calls, uploads = _agent_with_captures(monkeypatch)
    asyncio.run(agent.exec_as_agent(None, "pi --version", env={"HOME": "/root"}))
    assert not uploads
    assert calls == [{"command": "pi --version", "env": {"HOME": "/root"}}]


def test_keycheck_mode_is_off_by_default():
    assert os.environ.get("ROUTED_KEYCHECK") != "1"
