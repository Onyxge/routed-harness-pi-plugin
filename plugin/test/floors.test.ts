import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPolicy } from "../src/config.ts";
import { floorsFor, globMatch } from "../src/floors.ts";

const rules = loadPolicy().floors.rules;

test("globs match the same way as the Python tuning selector", () => {
	assert.ok(globMatch("payments/api.py", "**/payments/**"));
	assert.ok(globMatch("app/payments/api.py", "**/payments/**"));
	assert.ok(!globMatch("app/mypayments/api.py", "**/payments/**"));
	assert.ok(globMatch("setup.py", "**/setup.py"));
	assert.ok(globMatch("pkg/setup.py", "**/setup.py"));
	assert.ok(globMatch(".github/workflows/ci.yml", ".github/workflows/**"));
	assert.ok(!globMatch("docs/.github/workflows/ci.yml", ".github/workflows/**"));
});

test("each path floor fires on its own files", () => {
	const none = "/does-not-exist";
	assert.deepEqual(floorsFor("src/auth/login.py", rules, none), ["F1"]);
	assert.deepEqual(floorsFor("lib/crypto_utils.py", rules, none), ["F2"]);
	assert.deepEqual(floorsFor("app/migrations/0004_add.py", rules, none), ["F3"]);
	assert.deepEqual(floorsFor("pyproject.toml", rules, none), ["F4"]);
});

test("tokenizers and lexers are not security code", () => {
	assert.deepEqual(floorsFor("sqlglot/tokens.py", rules, "/does-not-exist"), []);
	assert.deepEqual(floorsFor("src/lexer.py", rules, "/does-not-exist"), []);
});

test("absolute paths inside the working directory are matched relative to it", () => {
	assert.deepEqual(floorsFor("/testbed/pyproject.toml", rules, "/testbed"), ["F4"]);
});

test("F5 fires on Python files that import a concurrency module", () => {
	const dir = mkdtempSync(join(tmpdir(), "floors-"));
	writeFileSync(join(dir, "worker.py"), "import os\nfrom asyncio import gather\n");
	writeFileSync(join(dir, "plain.py"), "import os\n");
	assert.deepEqual(floorsFor("worker.py", rules, dir), ["F5"]);
	assert.deepEqual(floorsFor("plain.py", rules, dir), []);
});
