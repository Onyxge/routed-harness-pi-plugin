"""policy.yaml loads only when valid, and lists exactly the rules POLICY.md describes."""

import copy
import json
import re
from pathlib import Path

import yaml
from jsonschema import Draft202012Validator

REPO = Path(__file__).resolve().parents[2]
POLICY = yaml.safe_load((REPO / "policy" / "policy.yaml").read_text())
SCHEMA = json.loads((REPO / "policy" / "policy.schema.json").read_text())
PRICES = yaml.safe_load((REPO / "prices" / "prices.yaml").read_text())
VALIDATOR = Draft202012Validator(SCHEMA)
RULE_ID = re.compile(r"\b([MGSFCLDUNETOX][0-9]+)\b")


def errors(policy):
    return [e.message for e in VALIDATOR.iter_errors(policy)]


def ids_in(node):
    if isinstance(node, dict):
        found = {node["id"]} if isinstance(node.get("id"), str) else set()
        return found.union(*(ids_in(v) for v in node.values()))
    if isinstance(node, list):
        return set().union(*(ids_in(v) for v in node))
    return set()


def test_policy_file_is_valid():
    assert errors(POLICY) == []


def test_bad_policies_fail_with_a_clear_reason():
    bad_floor = copy.deepcopy(POLICY)
    bad_floor["floors"]["rules"][0]["min"] = "C"
    assert any("'C' is not one of" in m for m in errors(bad_floor))

    no_b = copy.deepcopy(POLICY)
    del no_b["models"]["B"]
    assert any("'B' is a required property" in m for m in errors(no_b))

    bad_confidence = copy.deepcopy(POLICY)
    bad_confidence["engine_advice"]["min_confidence"] = 1.5
    assert any("1.5 is greater than the maximum" in m for m in errors(bad_confidence))

    unknown_key = copy.deepcopy(POLICY)
    unknown_key["step_up"]["signals_needed"] = 2
    assert any("Additional properties" in m for m in errors(unknown_key))


def test_policy_md_and_policy_yaml_list_the_same_rules():
    in_markdown = set(RULE_ID.findall((REPO / "POLICY.md").read_text()))
    in_yaml = ids_in(POLICY)
    assert in_markdown == in_yaml, (sorted(in_markdown - in_yaml), sorted(in_yaml - in_markdown))


def test_policy_versions_match():
    assert f"version {POLICY['version']}" in (REPO / "POLICY.md").read_text()


def test_every_model_in_the_policy_has_prices():
    for tier in ("A", "B"):
        assert POLICY["models"][tier]["model"] in PRICES["models"]


def test_default_efforts_are_allowed():
    for tier in ("A", "B"):
        model = POLICY["models"][tier]
        assert model["effort"] in model["allowed_efforts"]
