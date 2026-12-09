import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadPolicy, loadPrices } from "../src/config.ts";
import { registerSubtask } from "../src/subtask.ts";
import { Trace } from "../src/trace.ts";

test("the child gets the written spec, the policy-selected model and a separate usage entry", async () => {
	const dir = mkdtempSync(join(tmpdir(), "routed-subtask-"));
	const originalPath = process.env.PATH;
	process.env.PATH = `${dir}:${originalPath}`;
	try {
		writeFileSync(join(dir, "pi"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const model = args[args.indexOf("--model") + 1];
const provider = args[args.indexOf("--provider") + 1];
const usage = { input: 10, output: 4, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
const text = JSON.stringify({ args, spec: fs.readFileSync(0, "utf8") });
console.log(JSON.stringify({ type: "message_end", message: {
  role: "assistant", provider, model, usage, stopReason: "stop", timestamp: Date.now(),
  content: [{ type: "text", text }],
} }));
`, { mode: 0o755 });
		let tool: any;
		const usages: any[] = [];
		const costs: number[] = [];
		const trace = new Trace(dir);
		registerSubtask({
			registerTool: (value: any) => { tool = value; },
			appendUsage: (entry: any) => usages.push(entry),
		} as any, loadPolicy(), loadPrices(), trace, () => ({ session: "parent", floors: [], cost: 0 }),
		(cost) => { costs.push(cost); });
		const ctx = { cwd: dir, model: { provider: "routed" }, messages: ["private parent transcript"] };
		const spec = { goal: "Review these findings", findings: "one relevant excerpt", constraints: "", done_when: "explain", files: ["src/app.py"] };
		const routine = await tool.execute("routine", spec, undefined, undefined, ctx);
		const protectedFile = await tool.execute("protected", { ...spec, files: ["auth/handler.py"] }, undefined, undefined, ctx);
		const payload = JSON.parse(routine.content[0].text);
		assert.ok(payload.args.includes("--no-tools"));
		assert.ok(payload.args.includes("--no-session"));
		assert.ok(payload.spec.includes("one relevant excerpt"));
		assert.ok(!payload.spec.includes("private parent transcript"));
		assert.ok(!payload.args.join(" ").includes(spec.findings));
		assert.equal(usages[0].provider, "anthropic");
		assert.equal(usages[1].provider, "openrouter");
		assert.equal(costs.length, 2);
		assert.ok(protectedFile.content[0].text.includes("openai/gpt-6.2-sol"));
		const rows = readFileSync(trace.file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
		assert.deepEqual(rows.map((row) => row.rules), [["T1"], ["T1", "F1"]]);
	} finally {
		process.env.PATH = originalPath;
		rmSync(dir, { recursive: true, force: true });
	}
});
