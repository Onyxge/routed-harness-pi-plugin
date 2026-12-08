import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { loadPolicy, ROOT } from "../src/config.ts";

test("the repository's policy loads and validates", () => {
	const p = loadPolicy();
	assert.match(p.version, /^\d+\.\d+$/);
	assert.equal(p.models.A.model, "openrouter/openai/gpt-6.2-sol");
});

test("a bad policy does not load, and the error names the field", () => {
	const text = readFileSync(resolve(ROOT, "policy/policy.yaml"), "utf8").replace("{id: F1, min: A", "{id: F1, min: C");
	const path = join(mkdtempSync(join(tmpdir(), "policy-")), "policy.yaml");
	writeFileSync(path, text);
	assert.throws(() => loadPolicy(path), /\/floors\/rules\/0\/min/);
});
