"""Evaluation code for the Routed Harness: Harbor agent, runner and reports."""

ROUTED_PROVIDER_KEYS = ("OPENROUTER_API_KEY", "ANTHROPIC_API_KEY")


def routed_provider_keys(engine: str) -> tuple[str, ...]:
    if engine == "jev":
        return (*ROUTED_PROVIDER_KEYS, "TYPESAFE_API_KEY")
    return ROUTED_PROVIDER_KEYS
