"""Harbor's Pi adapter with the Routed Harness extension."""

from __future__ import annotations

import os
import shlex
from dataclasses import replace
from pathlib import Path, PurePosixPath

from harbor.agents.agent_auth_resolution import ResolvedModelConnection
from harbor.environments.base import BaseEnvironment

from . import routed_provider_keys
from .safe_pi import SafePi

REPO = Path(__file__).resolve().parents[2]
REMOTE_ROOT = PurePosixPath("/tmp/routed-harness")
EXTENSION = REMOTE_ROOT / "plugin/src/index.ts"
PACKAGE_FILES = ("plugin/package.json", "plugin/package-lock.json")
SOURCE_DIRS = ("plugin/src", "policy", "prices")


class RoutedPi(SafePi):
    """Run Pi with the virtual model `routed/auto` inside the task container."""

    def _parse_model_name(self, model_name: str) -> tuple[str | None, str]:
        # Harbor only strips prefixes for providers it already knows about.
        if model_name == "routed/auto":
            return "routed", "auto"
        return super()._parse_model_name(model_name)

    @classmethod
    def resolve_model_connection_config(cls, model_name, resolve_env, **options):
        if model_name != "routed/auto":
            return super().resolve_model_connection_config(model_name, resolve_env, **options)

        # The virtual model has no credential of its own. SafePi moves both
        # physical providers' keys from this env into the private keys file.
        env = {}
        for name in routed_provider_keys(os.environ.get("ROUTED_ENGINE", "rules")):
            entry = resolve_env(name)
            if entry is not None:
                env[name] = entry[1]
        return ResolvedModelConnection(provider="routed", model_id="auto", env=env)

    def build_cli_flags(self) -> str:
        return f"{super().build_cli_flags()} --extension {shlex.quote(str(EXTENSION))}".strip()

    async def install(self, environment: BaseEnvironment) -> None:
        await super().install(environment)
        dirs = " ".join(shlex.quote(str(REMOTE_ROOT / path)) for path in SOURCE_DIRS)
        await self.exec_as_agent(environment, command=f"mkdir -p {dirs}")
        for path in SOURCE_DIRS:
            await environment.upload_dir(REPO / path, str(REMOTE_ROOT / path))
        for path in PACKAGE_FILES:
            await environment.upload_file(REPO / path, str(REMOTE_ROOT / path))
        await self.exec_as_agent(
            environment,
            command=". ~/.nvm/nvm.sh && npm ci --omit=dev --ignore-scripts",
            cwd=str(REMOTE_ROOT / "plugin"),
        )

    def _routing_env(self) -> dict[str, str]:
        return {
            "ROUTED_HOME": str(REMOTE_ROOT),
            "ROUTED_TRACE_DIR": (self.environment_logs_dir / "routed").as_posix(),
            "ROUTED_ENGINE": os.environ.get("ROUTED_ENGINE", "rules"),
        }

    @property
    def model_connection(self) -> ResolvedModelConnection:
        connection = super().model_connection
        return replace(connection, env={**connection.env, **self._routing_env()})

    async def _run_keycheck(self, environment: BaseEnvironment) -> None:
        await super()._run_keycheck(environment)
        files = (
            "plugin/src/index.ts",
            *PACKAGE_FILES,
            "policy/policy.yaml",
            "policy/policy.schema.json",
            "prices/prices.yaml",
            "plugin/node_modules/ajv/package.json",
            "plugin/node_modules/yaml/package.json",
        )
        files_present = " && ".join(
            f"test -r {shlex.quote(str(REMOTE_ROOT / path))}" for path in files
        )
        trace = shlex.quote(str(self.environment_logs_dir / "routed/decisions.jsonl"))
        boot_log = shlex.quote(str(self.environment_logs_dir / "plugin-startup.log"))
        keycheck_log = shlex.quote(str(self.environment_logs_dir / "keycheck.txt"))
        # A fresh RPC session with empty stdin starts the extension and exits.
        # Pass only the routing paths to this command. No provider keys or prompt.
        await self.exec_as_agent(
            environment,
            command=(
                f"{files_present} && echo plugin_files_present >> {keycheck_log} && "
                ". ~/.nvm/nvm.sh && "
                "pi --mode rpc --offline --no-session --no-extensions "
                f"--provider routed --model auto {self.build_cli_flags()} "
                f"</dev/null >{boot_log} 2>&1 && "
                f"""grep -qF '"type":"plugin_start"' {trace} && """
                f"echo plugin_started >> {keycheck_log}"
            ),
            env=self._routing_env(),
        )
