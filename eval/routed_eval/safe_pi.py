"""Harbor's Pi agent with API keys kept off host command lines.

Harbor 0.28.0 passes each command's environment to `docker compose exec` as
`-e KEY=value` arguments (harbor/environments/docker/docker.py, `_compose_exec`).
On a host whose /proc is mounted without `hidepid`, any local user can read
those arguments with `ps`, for as long as the command runs (a whole Pi session).

This subclass moves secret variables into a file that Harbor uploads into the
task container with owner-only permissions. The command sources the file,
deletes it, then runs, so the keys exist only inside the container.

Use it with `harbor run -a routed_eval.safe_pi:SafePi ...`. Put keys in the
Harbor process environment, never in `--ae`: Harbor applies `--ae` values
outside `exec_as_agent`, so this class would not see them.
"""

from __future__ import annotations

import os
import re
import shlex
from typing import Any

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

# Variable names treated as secrets. Everything else (for example Harbor's
# per-run instruction variable) is passed through unchanged.
SECRET_NAME = re.compile(r"(_API_KEY|_AUTH_TOKEN|_OAUTH_TOKEN|_SECRET|_TOKEN)$")

# Inside the task container. Deleted by the command that sources it.
KEYS_PATH = "/tmp/harbor-pi-keys.env"

# Exit code when the keys file cannot be read, so a failure is recognisable.
KEYS_UNREADABLE_EXIT = 97


def split_secrets(env: dict[str, str] | None) -> tuple[dict[str, str], dict[str, str]]:
    """Split an exec environment into (public, secret) variables."""
    public: dict[str, str] = {}
    secret: dict[str, str] = {}
    for key, value in (env or {}).items():
        (secret if SECRET_NAME.search(key) else public)[key] = value
    return public, secret


def keys_file_content(secret: dict[str, str]) -> str:
    """Shell file that exports each secret, safely quoted."""
    return "".join(f"export {key}={shlex.quote(value)}\n" for key, value in sorted(secret.items()))


def wrap_command(command: str, path: str = KEYS_PATH) -> str:
    """Source the keys file, delete it, then run the original command."""
    quoted = shlex.quote(path)
    # Check readability first: in POSIX sh a failed `.` exits the shell before
    # any `||` runs, so the exit code would differ between sh and bash.
    return f"[ -r {quoted} ] || exit {KEYS_UNREADABLE_EXIT}; . {quoted}; rm -f {quoted}; {command}"


class SafePi(Pi):
    """Pi agent whose API keys never appear on a host command line."""

    async def exec_as_agent(
        self,
        environment: BaseEnvironment,
        command: str,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_sec: int | None = None,
    ) -> Any:
        public, secret = split_secrets(env)
        if not secret:
            return await super().exec_as_agent(
                environment, command, env=env, cwd=cwd, timeout_sec=timeout_sec
            )
        # Harbor writes the file in a private temp dir, copies it in with
        # `docker compose cp` (a path on the command line, not the content),
        # then sets owner-only permissions inside the container.
        await self._upload_config_text(
            environment,
            content=keys_file_content(secret),
            remote_path=KEYS_PATH,
            filename="keys.env",
        )
        return await super().exec_as_agent(
            environment,
            wrap_command(command),
            env=public or None,
            cwd=cwd,
            timeout_sec=timeout_sec,
        )

    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        # ROUTED_KEYCHECK=1 replaces the Pi session with a free check: are the
        # keys readable inside the container? Nothing calls a model. The sleep
        # keeps the exec alive so the host can scan process command lines.
        if os.environ.get("ROUTED_KEYCHECK") != "1":
            return await super().run(instruction, environment, context)
        await self._run_keycheck(environment)

    async def _run_keycheck(self, environment: BaseEnvironment) -> None:
        env = dict(self.model_connection.env)
        names = sorted(name for name in env if SECRET_NAME.search(name))
        present = " && ".join(f'test -n "${{{name}}}"' for name in names) or "false"
        out = shlex.quote((self.environment_logs_dir / "keycheck.txt").as_posix())
        listed = shlex.quote(" ".join(names))
        command = (
            f"mkdir -p {shlex.quote(self.environment_logs_dir.as_posix())} || exit; "
            "status=0; "
            f"if {present}; then echo present: {listed} > {out}; "
            f"else echo missing: {listed} > {out}; status=1; fi; "
            f"if test ! -e {shlex.quote(KEYS_PATH)}; then echo keys_file_deleted >> {out}; "
            "else status=1; fi; "
            'sleep 30; exit "$status"'
        )
        await self.exec_as_agent(environment, command, env=env)
