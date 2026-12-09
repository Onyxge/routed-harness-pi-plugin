/**
 * The extension end to end, against a stand-in for Pi's extension API: route() decides, the
 * response completes the decision record, a floor holds B's edit, and the task ends with a
 * receipt and route-explain.txt. No model is called.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import routedHarness, { chooseEngine, HOLD_GUIDELINE } from "../src/index.ts";
import { HAIKU, modelCall, SOL, type ToolStep } from "./helpers.ts";

type Handler = (event: any, ctx: any) => any;

function harness() {
	const dir = mkdtempSync(join(tmpdir(), "routed-trace-"));
	process.env.ROUTED_TRACE_DIR = dir;
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, any>();
	const notes: string[] = [];
	const pinned: any[] = [];
	let virtual: any = null;
	const pi: any = {
		on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
		registerVirtualModel: (def: any) => {
			virtual = def;
		},
		registerCommand: (name: string, def: any) => commands.set(name, def),
		registerTool: () => {},
		setModel: async (m: any) => {
			pinned.push(m);
			return true;
		},
	};
	const ctx: any = {
		cwd: "/testbed",
		modelRegistry: {
			find: (provider: string, id: string) => ({ provider, id, contextWindow: provider === "anthropic" ? 200_000 : 400_000 }),
		},
		sessionManager: { getSessionId: () => "s-test" },
		ui: { notify: (msg: string) => notes.push(msg) },
	};
	routedHarness(pi);
	const emit = async (name: string, event: any = {}) => {
		let out: any;
		for (const h of handlers.get(name) ?? []) out = (await h({ type: name, ...event }, ctx)) ?? out;
		return out;
	};
	const records = () =>
		readFileSync(join(dir, "decisions.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
	return { dir, ctx, virtual, emit, records, commands, notes, pinned, route: (req: any) => virtual.route(req, ctx) };
}

/** Usage shaped like the 7 Dec runs: ~1,300 tokens at first, ~800 more a call, mostly cached, ~120 out. */
function usageFor(key: string, prevPrompt: number, solPrompt: number, warm: boolean) {
	const k = key === HAIKU ? 2.23 : 1;
	const prompt = Math.round(solPrompt * k);
	const read = warm ? Math.min(prevPrompt, prompt) : 0;
	return { usage: { input: 3, cacheRead: read, cacheWrite: prompt - read - 3, output: 120 }, prompt };
}

/** Runs one model call through the extension: route, then the response, then tool calls. */
async function step(h: ReturnType<typeof harness>, convo: { messages: any[]; state: any; prompts: Record<string, number> }, tools: ToolStep[], reason = "continuation") {
	const route = await h.route({ reason, messages: [...convo.messages], state: convo.state, thinkingLevel: "medium" });
	if (route.state !== undefined) convo.state = route.state;
	const key = `${route.model.provider}/${route.model.id}`;
	const solPrompt = 1300 + 800 * convo.messages.filter((m) => m.role === "assistant").length;
	const prev = convo.prompts[key] ?? 0;
	const { usage, prompt } = usageFor(key, prev, solPrompt, prev > 0);
	convo.prompts[key] = prompt;
	const [assistant, ...results] = modelCall(key, usage, tools, Date.now());
	await h.emit("message_end", { message: assistant });
	const blocked: any[] = [];
	for (const [i, tc] of assistant.content.entries()) {
		const out = await h.emit("tool_call", { toolCallId: tc.id, toolName: tc.name, input: tc.arguments });
		if (out?.block) {
			blocked.push(out);
			results[i] = { ...results[i], isError: true, content: [{ type: "text", text: out.reason }] };
		}
	}
	convo.messages.push(assistant, ...results);
	return { key, route, blocked };
}

const bash = (command: string, result = "ok"): ToolStep => ({ name: "bash", args: { command }, result });
const fixEdit: ToolStep = {
	name: "edit",
	args: { path: "src/parser.py", edits: [{ oldText: "def parse(x):\n    return x", newText: "def parse(x):\n    return int(x)" }] },
	result: "Successfully replaced 1 block in src/parser.py",
};
const floorEdit: ToolStep = {
	name: "edit",
	args: { path: "pyproject.toml", edits: [{ oldText: 'version = "1.0"', newText: 'version = "1.1"' }] },
	result: "Successfully replaced 1 block in pyproject.toml",
};

test("a task starts on A, steps down to B after clean calls, and a floor brings it back to A", async () => {
	const h = harness();
	await h.emit("session_start", { reason: "startup" });
	const convo = { messages: [{ role: "user", content: "Fix the parser bug", timestamp: Date.now() }] as any[], state: undefined as any, prompts: {} };

	const first = await step(h, convo, [bash("grep -rn parse src")], "user");
	assert.equal(first.key, SOL);
	assert.equal((await step(h, convo, [fixEdit])).key, SOL);
	const early = await step(h, convo, [bash("python -m pytest -q tests/test_parser.py", "3 passed in 0.1s")]);
	assert.equal(early.key, SOL, "two clean calls are not enough to step down (D1 needs 3)");
	const down = await step(h, convo, [bash("git diff")]);
	assert.equal(down.key, HAIKU, "after an edit and three clean calls, a switch to B pays back");

	const held = await step(h, convo, [floorEdit]);
	assert.equal(held.key, HAIKU);
	assert.equal(held.blocked.length, 1, "B's edit to pyproject.toml is held back");
	assert.ok(held.blocked[0].reason.startsWith("Not applied yet: routing floor F4"), "the guideline's trigger text");
	const back = await step(h, convo, [floorEdit]);
	assert.equal(back.key, SOL, "F4 sends the held edit to A");
	assert.equal((await step(h, convo, [])).key, SOL, "the floor is sticky");
	await h.emit("agent_end", { messages: convo.messages });

	const recs = h.records();
	assert.equal(recs[0].type, "plugin_start");
	assert.equal(recs[0].policy_version, "0.3");
	const decisions = recs.filter((r) => r.type === "decision");
	assert.equal(decisions.length, 7);
	for (const d of decisions) {
		assert.ok(d.estimate && typeof d.estimate.stay_usd === "number" && typeof d.estimate.switch_usd === "number");
		assert.ok(d.response.cost_usd > 0, "each record carries the cost of the reported usage");
		assert.ok(!("taskText" in d.engine.inputs), "the task text is not written to the trace");
	}
	assert.deepEqual(decisions[0].rules, ["S1"]);
	assert.deepEqual(decisions[2].rules, ["G1", "D1"]);
	assert.match(decisions[2].reasons[0], /D1 2 clean calls, need 3/);
	assert.equal(decisions[2].to, "A");
	assert.deepEqual(decisions[3].rules, ["G1", "D1", "E1"]);
	assert.equal(decisions[3].effort, "low");
	assert.equal(decisions[3].to, "B");
	assert.equal(decisions[3].response.estimated_usd, decisions[3].estimate.switch_usd, "a switch is compared with its switch estimate");
	assert.equal(decisions[1].response.estimated_usd, decisions[1].estimate.stay_usd);
	assert.equal(decisions[5].forced_by, "F4");
	assert.deepEqual(decisions[6].floors, ["F4"]);
	assert.ok(recs.some((r) => r.type === "floor_hold" && r.path === "pyproject.toml"));

	const receipt = recs.find((r) => r.type === "receipt");
	assert.equal(receipt.calls, 7);
	assert.equal(receipt.switches, 2);
	assert.deepEqual(Object.keys(receipt.model_mix).sort(), [HAIKU, SOL].sort());
	assert.ok(receipt.pinned_to_A_estimate_usd > receipt.cost_usd, "the same tokens all on A would cost more");
	assert.deepEqual(receipt.floors, ["F4"]);
	const explanation = readFileSync(join(h.dir, "route-explain.txt"), "utf8");
	assert.match(explanation, /^Call 1: started on A/m);
	assert.match(explanation, /^Call 4: switched A -> B .*Rules: G1, D1/m);
	assert.match(explanation, /^Call 6: switched B -> A .*F4/m);
});

test("a retry stays on the model that failed, and a request outside the task uses the last model", async () => {
	const h = harness();
	await h.emit("session_start", { reason: "startup" });
	const convo = { messages: [{ role: "user", content: "Fix it", timestamp: Date.now() }] as any[], state: undefined as any, prompts: {} };
	await step(h, convo, [bash("ls")], "user");
	const retry = await h.route({
		reason: "retry",
		messages: convo.messages,
		state: convo.state,
		thinkingLevel: "medium",
		failed: { model: { provider: "openrouter", id: "openai/gpt-6.2-sol" }, message: { stopReason: "error" } },
	});
	assert.equal(retry.model.id, "openai/gpt-6.2-sol");
	const direct = await h.route({ reason: "direct", messages: convo.messages, thinkingLevel: "off" });
	assert.equal(direct.model.id, "openai/gpt-6.2-sol");
	assert.equal(direct.state, undefined, "a request outside the task changes no routing state");
	const recs = h.records().filter((r) => r.type === "decision");
	const outside = recs.find((r) => r.reason === "direct");
	assert.deepEqual(outside.rules, ["X1"]);
	assert.equal(outside.call, null);
});

test("a request that gets no response is still recorded", async () => {
	const h = harness();
	await h.emit("session_start", { reason: "startup" });
	const messages = [{ role: "user", content: "Fix it", timestamp: Date.now() }];
	await h.route({ reason: "user", messages, thinkingLevel: "medium" });
	await h.route({ reason: "user", messages, thinkingLevel: "medium" });
	const first = h.records().find((r) => r.type === "decision");
	assert.equal(first.response.status, "no_response");
});

test("/route off pins model A and records the off switch", async () => {
	const h = harness();
	await h.emit("session_start", { reason: "startup" });
	await h.commands.get("route").handler("off", h.ctx);
	assert.equal(h.pinned[0].id, "openai/gpt-6.2-sol");
	assert.ok(h.records().some((r) => r.type === "off_switch" && r.rule === "O1"));
	assert.ok(!existsSync(join(h.dir, "route-explain.txt")));
});

test("the hold protocol is added to the system prompt once, and only for the routed model", async () => {
	const h = harness();
	await h.emit("session_start", { reason: "startup" });
	const options = { promptGuidelines: ["Be concise."] as string[] };
	h.ctx.model = { provider: "routed", id: "auto" };
	await h.emit("before_agent_start", { systemPromptOptions: options });
	await h.emit("before_agent_start", { systemPromptOptions: options });
	assert.deepEqual(options.promptGuidelines, ["Be concise.", HOLD_GUIDELINE]);
	const plain = { promptGuidelines: [] as string[] };
	h.ctx.model = { provider: "openrouter", id: "openai/gpt-6.2-sol" };
	await h.emit("before_agent_start", { systemPromptOptions: plain });
	assert.deepEqual(plain.promptGuidelines, []);
});

test("an unknown engine name fails loudly at load", () => {
	assert.throws(() => chooseEngine("magic"), /ROUTED_ENGINE=magic is not a known engine/);
	assert.equal(chooseEngine("rules").name, "rules");
	assert.equal(chooseEngine("jev").name, "jev");
});

test("the outgoing request observer records an Anthropic effort marker without modifying the payload", async () => {
	const h = harness();
	await h.emit("session_start");
	await h.route({ reason: "user", messages: [] });
	const payload = Object.freeze({
		output_config: Object.freeze({ effort: "low" }),
		messages: Object.freeze([{ role: "system", output_config: { effort: "medium" } }]),
	});
	assert.equal(await h.emit("before_provider_request", { payload }), undefined);
	await h.emit("message_end", { message: modelCall(SOL, { input: 20, output: 1 })[0] });
	const decision = h.records().find((row) => row.type === "decision");
	assert.equal(decision.provider_top_level_effort, "low");
	assert.equal(decision.provider_effort, "medium");
});
