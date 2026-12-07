"""Floor path matching used to pick tuning tasks (and, later, by the plugin's floors)."""

import yaml

from routed_eval.tuning import REPO, changed_files, changed_lines, floor_rules_hit, glob_match

FLOORS = [r for r in yaml.safe_load((REPO / "policy" / "policy.yaml").read_text())["floors"]["rules"]
          if "python_imports" not in r]


def test_glob_double_star_spans_any_folders():
    assert glob_match("payments/api.py", "**/payments/**")
    assert glob_match("app/payments/api.py", "**/payments/**")
    assert not glob_match("app/mypayments/api.py", "**/payments/**")
    assert glob_match("setup.py", "**/setup.py")
    assert glob_match("pkg/setup.py", "**/setup.py")
    assert glob_match(".github/workflows/ci.yml", ".github/workflows/**")
    assert not glob_match("docs/.github/workflows/ci.yml", ".github/workflows/**")


def test_floors_fire_on_the_right_paths():
    assert floor_rules_hit(["src/auth/login.py"], FLOORS) == ["F1"]
    assert floor_rules_hit(["lib/crypto_utils.py"], FLOORS) == ["F2"]
    assert floor_rules_hit(["app/migrations/0004_add.py"], FLOORS) == ["F3"]
    assert floor_rules_hit(["pyproject.toml"], FLOORS) == ["F4"]
    # Lexers and tokenizers are not security code; "token" alone is not a floor.
    assert floor_rules_hit(["sqlglot/tokens.py", "src/lexer.py"], FLOORS) == []


def test_patch_parsing():
    patch = ("diff --git a/x/a.py b/x/a.py\n--- a/x/a.py\n+++ b/x/a.py\n@@ -1 +1,2 @@\n-old\n+new\n+more\n"
             "diff --git a/b.py b/b.py\n--- a/b.py\n+++ b/b.py\n@@ -1 +1 @@\n-a\n+b\n")
    assert changed_files(patch) == ["b.py", "x/a.py"]
    assert changed_lines(patch) == 5
