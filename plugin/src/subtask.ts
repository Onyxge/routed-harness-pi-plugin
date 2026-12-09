import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { splitModel, type Policy, type Prices } from "./config.ts";
import { nextCallCost, ratio, usageCost } from "./estimator.ts";
import { floorsFor } from "./floors.ts";
import type { Trace } from "./trace.ts";

const parameters = Type.Object({
	goal: Type.String({ minLength: 1, maxLength: 500 }),
	files: Type.Array(Type.String({ minLength: 1, maxLength: 240 }), { maxItems: 12 }),
	findings: Type.String({ maxLength: 3600 }),
	constraints: Type.String({ maxLength: 500 }),
	done_when: Type.String({ minLength: 1, maxLength: 500 }),
});

export function registerSubtask(
	pi: ExtensionAPI,
	policy: Policy,
	prices: Prices,
	trace: Trace,
	parentState: () => { session: string; floors: string[]; cost: number },
	onCost: (cost: number) => void,
): void {
	let busy = false;
	pi.registerTool({
		name: "routed_subtask",
		label: "Routed sub-task",
		description: "Ask a fresh Pi context to analyze a bounded question. Provide the essential excerpts as findings. The child has no tools and returns advice to the parent.",
		parameters,
		async execute(id, spec, signal, _onUpdate, ctx) {
			const respond = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
			if (ctx.model?.provider !== "routed") return respond("Select routed/auto to use routed sub-tasks.");
			if (busy) return respond("One routed sub-task is already running.");
			const parent = parentState();
			if (policy.cost_ceiling.usd !== null && parent.cost >= policy.cost_ceiling.usd) {
				return respond("The task has reached its routing cost ceiling.");
			}
			const floors = policy.subtasks.floors_apply
				? [...new Set([...parent.floors, ...spec.files.flatMap((file) => floorsFor(file, policy.floors.rules, ctx.cwd))])]
				: [];
			const tier = policy.floors.rules.some((rule) => rule.min === "A" && floors.includes(rule.id))
				? "A" : policy.subtasks.model;
			const model = policy.models[tier];
			const { provider, id: modelId } = splitModel(model.model);
			const prompt = `Analyze this sub-task using its written spec. Return concise findings to the parent.\n\n${JSON.stringify(spec, null, 2)}`;
			const estimate = (key: string) => {
				const tokens = Math.ceil(prompt.length / 4 * ratio(prices, key));
				return { spec_tokens: tokens, estimated_cold_usd: nextCallCost(prices.models[key], tokens, 0, 250).usd };
			};
			const started = Date.now();
			const calls: Record<string, unknown>[] = [];
			let last: AssistantMessage | undefined;
			let exit: number | null = null;
			busy = true;
			try {
				exit = await runChild(ctx.cwd, prompt, [
					"--provider", provider, "--model", modelId, "--thinking", model.effort,
				], signal, (message) => {
					last = message;
					if (!message.usage) return;
					const key = `${message.provider}/${message.model}`;
					const cost = message.usage.cost.totalFromProvider ? message.usage.cost.total
						: usageCost(prices.models[key] ?? prices.models[model.model], message.usage);
					onCost(cost);
					pi.appendUsage({ kind: "subagent", provider: message.provider, model: message.model, usage: message.usage, note: id });
					calls.push({
						model: key, usage: message.usage, cost_usd: cost, response_id: message.responseId,
						stop_reason: message.stopReason, latency_ms: Math.max(0, Date.now() - message.timestamp),
					});
				});
			} finally {
				busy = false;
				trace.write({
					type: "decision", level: "subtask", session: parent.session, call: null, subtask_id: id,
					reason: "fresh_context", policy_version: policy.version, rules: [policy.subtasks.id, ...floors],
					forced_by: floors.find((id) => policy.floors.rules.some((rule) => rule.id === id && rule.min === "A")) ?? null,
					reasons: [floors.length ? "fresh context with sensitive-path floors" : "fresh context at the default sub-task tier"],
					from: null, to: tier, model: model.model, effort: model.effort, spec,
					estimate: { A: estimate(policy.models.A.model), B: estimate(policy.models.B.model), scope: "spec only, excludes Pi's system prompt" },
					response: { status: exit === 0 && last?.stopReason === "stop" ? "answered" : "failed", calls, latency_ms: Date.now() - started },
				});
			}
			const answer = last?.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
			return respond(exit === 0 && last?.stopReason === "stop" && answer
				? answer.slice(0, 8_000) : "The child did not complete. Continue in the parent session.");
		},
	});
}

// Based on the child-process pattern in Pi 1.8.0's examples/extensions/subagent.
async function runChild(
	cwd: string, prompt: string, selection: string[], signal: AbortSignal | undefined,
	onMessage: (message: AssistantMessage) => void,
): Promise<number | null> {
	const timeout = AbortSignal.timeout(90_000);
	const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
	if (stop.aborted) return null;
	const child = spawn("pi", [
		"--mode", "json", "-p", "--offline", "--no-session", "--no-tools", "--no-extensions",
		"--no-skills", "--no-mcp", "--no-context-files", ...selection,
	], { cwd, stdio: ["pipe", "pipe", "ignore"], signal: stop, killSignal: "SIGKILL" });
	child.on("error", () => { /* close also fires on spawn failure or cancellation */ });
	child.stdin.on("error", () => { /* The child may exit before reading the prompt. */ });
	const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
	child.stdin.end(prompt);
	const lines = createInterface({ input: child.stdout });
	for await (const line of lines) {
		if (!line.startsWith("{")) continue;
		let event: { type?: string; message?: AssistantMessage };
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (event.type === "message_end" && event.message?.role === "assistant") onMessage(event.message);
	}
	return closed;
}
