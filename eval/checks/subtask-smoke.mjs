// Real Pi parent and child processes against an OpenAI-compatible loopback fixture.
// Run in a container with --network none. No provider keys are needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const { parse, stringify } = createRequire(join(repo, "plugin/package.json"))("yaml");
const scratch = await mkdtemp(join(tmpdir(), "routed-subtask-"));
const out = process.env.SMOKE_OUT ?? scratch;
const traceDir = join(out, "trace");
const agentDir = join(scratch, "agent");
const sessionsDir = join(scratch, "sessions");
const parentMarker = "parent-only-context-717";
const specs = [
	{ goal: "Summarize the routine finding", files: ["src/greeting.py"], findings: "routine-finding-241", constraints: "Use the supplied text", done_when: "Return the routine finding" },
	{ goal: "Summarize the protected finding", files: ["auth/handler.py"], findings: "protected-finding-513", constraints: "Use the supplied text", done_when: "Return the protected finding" },
];
const requests = [];
const errors = [];
let parentCalls = 0;
const server = createServer(async (req, res) => {
	try {
		assert.equal(req.url, "/v1/chat/completions");
		let source = "";
		for await (const chunk of req) source += chunk;
		const payload = JSON.parse(source);
		assert.ok(requests.length < 5, "unexpected model call");
		const messages = JSON.stringify(payload.messages);
		const isParent = messages.includes(parentMarker);
		let delta, finish = "stop";
		if (isParent) {
			const index = parentCalls++;
			assert.ok(payload.tools.some((tool) => tool.function?.name === "routed_subtask"));
			if (index < specs.length) {
				delta = { role: "assistant", tool_calls: [{
					index: 0, id: `call_subtask_${index}`, type: "function",
					function: { name: "routed_subtask", arguments: JSON.stringify(specs[index]) },
				}] };
				finish = "tool_calls";
			} else {
				for (const spec of specs) {
					assert.ok(payload.messages.some((message) =>
						message.role === "tool" && JSON.stringify(message.content).includes(spec.findings)));
				}
				delta = { role: "assistant", content: "Both findings received." };
			}
		} else {
			const spec = specs.find(({ findings }) => messages.includes(findings));
			assert.ok(spec, "child request needs its written spec");
			assert.ok(messages.includes(spec.files[0]));
			assert.ok(messages.includes(spec.done_when));
			assert.equal(payload.tools?.length ?? 0, 0);
			assert.equal(payload.model, spec === specs[0] ? "routine" : "frontier");
			delta = { role: "assistant", content: spec.findings };
		}
		requests.push({ model: payload.model, parent: isParent, tools: payload.tools?.length ?? 0 });
		const chunk = { id: `fixture-${requests.length}`, object: "chat.completion.chunk", created: 1, model: payload.model };
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
		res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 80, completion_tokens: 8, total_tokens: 88 } })}\n\n`);
		res.end("data: [DONE]\n\n");
	} catch (error) {
		errors.push(String(error));
		res.writeHead(400).end(JSON.stringify({ error: { message: "Invalid fixture request" } }));
	}
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
	await mkdir(agentDir);
	await mkdir(sessionsDir);
	await mkdir(out, { recursive: true });
	const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
	await writeFile(join(agentDir, "models.json"), JSON.stringify({
		providers: { fixture: { api: "openai-completions", apiKey: "fixture", baseUrl, models: [
			{ id: "frontier", reasoning: true }, { id: "routine", reasoning: true },
		] } },
	}));
	const policy = parse(await readFile(join(repo, "policy/policy.yaml"), "utf8"));
	const prices = parse(await readFile(join(repo, "prices/prices.yaml"), "utf8"));
	prices.models["fixture/frontier"] = prices.models[policy.models.A.model];
	prices.models["fixture/routine"] = prices.models[policy.models.B.model];
	policy.models.A.model = "fixture/frontier";
	policy.models.B.model = "fixture/routine";
	await writeFile(join(scratch, "policy.yaml"), stringify(policy));
	await writeFile(join(scratch, "prices.yaml"), stringify(prices));
	const pi = spawn("pi", [
		"--mode", "json", "-p", "--offline", "--no-extensions", "--no-skills", "--no-mcp",
		"--no-context-files", "--provider", "routed", "--model", "auto", "--session-dir", sessionsDir,
		"--extension", join(repo, "plugin/src/index.ts"),
		`Run both specified sub-task checks. ${parentMarker}`,
	], {
		cwd: scratch,
		env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, ROUTED_HOME: repo,
			ROUTED_TRACE_DIR: traceDir, ROUTED_ENGINE: "rules",
			ROUTED_POLICY: join(scratch, "policy.yaml"), ROUTED_PRICES: join(scratch, "prices.yaml") },
		stdio: ["ignore", "pipe", "pipe"],
		signal: AbortSignal.timeout(45_000),
	});
	let log = "";
	pi.stdout.on("data", (chunk) => { log += chunk; });
	pi.stderr.on("data", (chunk) => { log += chunk; });
	const code = await new Promise((resolve, reject) => {
		pi.once("error", reject);
		pi.once("close", resolve);
	});
	assert.equal(code, 0, log);
	assert.deepEqual(errors, [], log);
	assert.equal(parentCalls, 3, log);
	assert.equal(requests.filter(({ parent }) => !parent).length, 2, log);
	const records = (await readFile(join(traceDir, "decisions.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
	const decisions = records.filter(({ level }) => level === "subtask");
	assert.deepEqual(decisions.map(({ to, rules, response }) => [to, rules, response.status]),
		[["B", ["T1"], "answered"], ["A", ["T1", "F1"], "answered"]]);
	const sessions = (await readdir(sessionsDir, { recursive: true })).filter((name) => name.endsWith(".jsonl"));
	assert.equal(sessions.length, 1);
	const session = (await readFile(join(sessionsDir, sessions[0]), "utf8")).trim().split("\n").map(JSON.parse);
	const usage = session.filter(({ type, kind }) => type === "usage" && kind === "subagent");
	assert.deepEqual(usage.map(({ model, usage }) => [model, usage.input, usage.output]),
		[["routine", 80, 8], ["frontier", 80, 8]]);
	const receipt = records.find(({ type }) => type === "receipt");
	assert.ok(receipt?.subtask_cost_usd > 0);
	await writeFile(join(out, "summary.json"), JSON.stringify({
		requests, decisions: decisions.map(({ to, rules, response }) => ({ to, rules, status: response.status })),
		child_usage: usage.map(({ model, usage }) => ({ model, input: usage.input, output: usage.output })),
		estimated_subtask_cost_usd: receipt.subtask_cost_usd, billed_usd: 0,
	}, null, 2) + "\n");
	console.log("Real Pi ran both sub-tasks with isolated context, no child tools, and usage in the parent session.");
} finally {
	server.close();
}
