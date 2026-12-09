"""Verify Harbor's adapter runs the extension and uses SafePi for both keys."""

import asyncio
from pathlib import PurePosixPath
from unittest.mock import AsyncMock, Mock

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.agents.installed.pi import Pi
from harbor.models.agent.context import AgentContext

from routed_eval.routed_pi import EXTENSION, REMOTE_ROOT, REPO, RoutedPi
from routed_eval.safe_pi import KEYS_PATH


def _agent(tmp_path, **options):
    return RoutedPi(
        logs_dir=tmp_path,
        environment_logs_dir=PurePosixPath("/logs/agent"),
        model_name="routed/auto",
        version="1.8.0",
        **options,
    )


def test_install_uploads_only_plugin_sources_and_runtime_config(monkeypatch, tmp_path):
    install_pi = AsyncMock()
    monkeypatch.setattr(Pi, "install", install_pi)
    agent = _agent(tmp_path)
    agent.exec_as_agent = AsyncMock()
    environment = Mock(upload_dir=AsyncMock(), upload_file=AsyncMock())

    asyncio.run(agent.install(environment))

    install_pi.assert_awaited_once_with(environment)
    assert [call.args for call in environment.upload_dir.await_args_list] == [
        (REPO / path, str(REMOTE_ROOT / path)) for path in ("plugin/src", "policy", "prices")
    ]
    assert [call.args for call in environment.upload_file.await_args_list] == [
        (REPO / path, str(REMOTE_ROOT / path))
        for path in ("plugin/package.json", "plugin/package-lock.json")
    ]
    agent.exec_as_agent.assert_awaited_with(
        environment,
        command=". ~/.nvm/nvm.sh && npm ci --omit=dev --ignore-scripts",
        cwd=str(REMOTE_ROOT / "plugin"),
    )


def test_real_harbor_run_command_preserves_turn_cap_and_hides_both_keys(monkeypatch, tmp_path):
    monkeypatch.delenv("ROUTED_KEYCHECK", raising=False)
    monkeypatch.setenv("ROUTED_ENGINE", "rules")
    monkeypatch.setenv("OPENROUTER_API_KEY", "fake-openrouter")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "fake-anthropic")
    monkeypatch.setenv("OPENAI_API_KEY", "unrelated-key")
    exec_command = AsyncMock()
    monkeypatch.setattr(BaseInstalledAgent, "exec_as_agent", exec_command)
    agent = _agent(tmp_path, max_turns=100)
    agent._upload_config_text = AsyncMock()
    environment = Mock()

    asyncio.run(agent.run("Fix the test", environment, AgentContext()))

    uploads = agent._upload_config_text.await_args_list
    assert any(call.kwargs["filename"] == "max-turns.ts" for call in uploads)
    keys_upload = next(call.kwargs for call in uploads if call.kwargs["remote_path"] == KEYS_PATH)
    assert keys_upload["content"] == (
        "export ANTHROPIC_API_KEY=fake-anthropic\n"
        "export OPENROUTER_API_KEY=fake-openrouter\n"
    )
    command = exec_command.await_args.args[1]
    env = exec_command.await_args.kwargs["env"]
    assert "--provider routed --model auto" in command
    assert "--extension " in command and "max-turns.ts" in command
    assert f"--extension {EXTENSION}" in command
    assert f". {KEYS_PATH}; rm -f {KEYS_PATH};" in command
    assert env["ROUTED_HOME"] == str(REMOTE_ROOT)
    assert env["ROUTED_TRACE_DIR"] == "/logs/agent/routed"
    assert env["ROUTED_ENGINE"] == "rules"
    assert not any(name.endswith("_API_KEY") for name in env)
    assert "fake-openrouter" not in command and "fake-anthropic" not in command


def test_keycheck_launches_offline_pi_without_keys_or_prompt(monkeypatch, tmp_path):
    monkeypatch.setenv("ROUTED_KEYCHECK", "1")
    monkeypatch.setenv("OPENROUTER_API_KEY", "fake-openrouter")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "fake-anthropic")
    monkeypatch.delenv("ROUTED_ENGINE", raising=False)
    agent = _agent(tmp_path)
    agent.exec_as_agent = AsyncMock()
    environment = Mock()

    asyncio.run(agent.run("Do not send this prompt", environment, AgentContext()))

    keycheck, startup = agent.exec_as_agent.await_args_list
    assert 'test -n "${ANTHROPIC_API_KEY}"' in keycheck.args[1]
    assert 'test -n "${OPENROUTER_API_KEY}"' in keycheck.args[1]
    command = startup.kwargs["command"]
    assert "plugin/node_modules/yaml/package.json" in command
    assert "pi --mode rpc --offline --no-session" in command
    assert f"--extension {EXTENSION} </dev/null" in command
    assert "plugin_start" in command
    assert "Do not send this prompt" not in command
    assert startup.kwargs["env"] == {
        "ROUTED_HOME": str(REMOTE_ROOT),
        "ROUTED_TRACE_DIR": "/logs/agent/routed",
        "ROUTED_ENGINE": "rules",
    }
