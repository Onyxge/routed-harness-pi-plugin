import assert from "node:assert/strict";
import { test } from "node:test";
import { callsOf } from "../src/conversation.ts";
import { classify, readSignals } from "../src/signals.ts";
import { modelCall, SOL } from "./helpers.ts";

const OPTS = { sameRegionEdits: 3, callsWithoutProgress: 4 };
const u = { input: 3, cacheRead: 1000, cacheWrite: 100, output: 50 };

test("tool results are classified from Pi's real output format", () => {
	// Strings as they appear in the 7 Dec runs.
	assert.equal(classify("rg -n foo src", "/bin/bash: line 1: rg: command not found\n\n\nCommand exited with code 127", true), "missing_search_tool");
	assert.equal(classify("grep -rn 'needle' .", "\n\nCommand exited with code 1", true), "search_miss");
	assert.equal(
		classify("python -m pytest test/test_utils.py", "FAILED test/test_utils.py::test_x - NameError\n1 failed in 0.29s\n\n\nCommand exited with code 1", true),
		"test_fail",
	);
	assert.equal(classify("pytest -q", "5 passed in 0.10s", false), "test_pass");
	assert.equal(classify("python repro.py", "Traceback (most recent call last):\n  File \"repro.py\"\nValueError\n\nCommand exited with code 1", true), "command_error");
	assert.equal(classify("ls", "a b c", false), "ok");
});

test("the first failing test run reproduces the bug and is not a signal", () => {
	const calls = callsOf([
		...modelCall(SOL, u, [{ name: "bash", args: { command: "pytest -q t.py" }, result: "1 failed in 0.1s\n\nCommand exited with code 1", isError: true }]),
	]);
	const s = readSignals(calls, OPTS);
	assert.deepEqual(s.active, []);
	assert.equal(s.cleanStreak, 1);
});

test("a test that still fails after an edit is a signal", () => {
	const fail = { name: "bash", args: { command: "pytest -q t.py" }, result: "1 failed in 0.1s\n\nCommand exited with code 1", isError: true };
	const calls = callsOf([
		...modelCall(SOL, u, [fail]),
		...modelCall(SOL, u, [{ name: "edit", args: { path: "src/a.py" }, result: "ok" }]),
		...modelCall(SOL, u, [fail]),
	]);
	const s = readSignals(calls, OPTS);
	assert.ok(s.active.includes("test_still_failing_after_fix_edit"));
	assert.equal(s.cleanStreak, 0);
	assert.equal(s.lastCallFailed, true);
});

test("editing the same region three times, and four calls without progress, are signals", () => {
	// Each edit rewrites the line the previous one wrote: one region of src/a.py, edited three times.
	const edit = (from: string, to: string) => ({
		name: "edit",
		args: { path: "src/a.py", edits: [{ oldText: `def parse(x):\n    ${from}`, newText: `def parse(x):\n    ${to}` }] },
		result: "ok",
	});
	const read = { name: "read", args: { path: "src/b.py" }, result: "..." };
	const calls = callsOf([
		...modelCall(SOL, u, [edit("return x", "return int(x)")]),
		...modelCall(SOL, u, [edit("return int(x)", "return int(x.strip())")]),
		...modelCall(SOL, u, [edit("return int(x.strip())", "return int(str(x).strip())")]),
		...modelCall(SOL, u, [read]),
		...modelCall(SOL, u, [read]),
		...modelCall(SOL, u, [read]),
	]);
	const s = readSignals(calls, OPTS);
	assert.equal(s.maxEditsToOneRegion, 3);
	assert.ok(s.active.includes("same_region_edits"));
	assert.equal(s.callsWithoutProgress, 5); // only the first edit of src/a.py was progress
	assert.ok(s.active.includes("calls_without_progress"));
});

test("three edits to different parts of one file are not the same region", () => {
	const edit = (oldText: string, newText: string) => ({ name: "edit", args: { path: "src/a.py", edits: [{ oldText, newText }] }, result: "ok" });
	const calls = callsOf([
		...modelCall(SOL, u, [edit("import os", "import os\nimport re")]),
		...modelCall(SOL, u, [edit("def parse(x):\n    return x", "def parse(x):\n    return int(x)")]),
		...modelCall(SOL, u, [edit("def render(y):\n    return y", "def render(y):\n    return str(y)")]),
	]);
	const s = readSignals(calls, OPTS);
	assert.equal(s.maxEditsToOneRegion, 1);
	assert.ok(!s.active.includes("same_region_edits"));
});

test("an edit the tool rejected is not an edit", () => {
	const bad = { name: "edit", args: { path: "src/a.py", edits: [{ oldText: "nope", newText: "x" }] }, result: "Could not find the text", isError: true };
	const s = readSignals(callsOf([...modelCall(SOL, u, [bad])]), OPTS);
	assert.equal(s.editsSoFar, 0);
	assert.equal(s.cleanStreak, 1); // a rejected edit is not a command error
});

test("a missing search tool is not a command error", () => {
	const calls = callsOf([
		...modelCall(SOL, u, [{ name: "bash", args: { command: "rg foo" }, result: "rg: command not found\n\nCommand exited with code 127", isError: true }]),
	]);
	assert.deepEqual(readSignals(calls, OPTS).active, []);
});
