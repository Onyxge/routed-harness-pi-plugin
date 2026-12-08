/**
 * Routed Harness: a Pi extension that routes every model call under policy/policy.yaml.
 *
 * Select the virtual model `routed/auto`. Before every request Pi calls route(), which:
 *   1. reads the conversation (models used, reported usage, tool results),
 *   2. asks the engine for advice (engine 1: rules, no LLM),
 *   3. prices staying against switching (estimator),
 *   4. lets the policy decide, floors last,
 * and records one decision line once the response arrives (trace.ts).
 *
 * `/route` explains the latest decisions; `/route off` pins model A and stops routing.
 * Requests are only observed, never rewritten.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadPolicy, loadPrices, splitModel, type Tier } from "./config.ts";
import { callsOf, editedPaths, newTextTokens } from "./conversation.ts";
import type { Advice, Engine, Features } from "./engines/engine.ts";
import { rulesEngine } from "./engines/rules.ts";
import { nextPromptTokens, ratio, stayVsSwitch, tierFor, usageCost } from "./estimator.ts";
import { floorsFor } from "./floors.ts";
import { decide } from "./policy.ts";
import { readSignals } from "./signals.ts";
import { Trace } from "./trace.ts";

export const PLUGIN_VERSION = "0.1.0";

const HOLD_PREFIX = "Not applied yet: routing floor";
/**
 * Models treat instructions inside tool results as untrusted: on 8 Dec, Sol read the hold message
 * and declined to repeat the edit twice. The protocol is therefore stated in the system prompt.
 */
export const HOLD_GUIDELINE =
	`Model routing is on. If a file change is refused with "${HOLD_PREFIX} ...", the task has been moved ` +
	"to a stronger model for that change: repeat the same tool call unchanged.";

/** Engines are chosen by configuration only (ROUTED_ENGINE); policy code does not change. */
const ENGINES: Record<string, Engine> = { rules: rulesEngine };

export function chooseEngine(name = process.env.ROUTED_ENGINE ?? "rules"): Engine {
	const engine = ENGINES[name];
	if (!engine) throw new Error(`ROUTED_ENGINE=${name} is not a known engine (known: ${Object.keys(ENGINES).join(", ")})`);
	return engine;
}

interface RouterState {
	floorsFired: string[];
	ceilingHit: boolean;
	lastSwitchCall: number | null;
	switches: number;
}

type DecisionRecord = Record<string, any>;

function median(xs: number[]): number | null {
	if (!xs.length) return null;
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
}

function taskTextOf(messages: readonly any[]): string {
	const user = messages.find((m) => m?.role === "user");
	if (!user) return "";
	return typeof user.content === "string"
		? user.content
		: (user.content ?? []).map((b: any) => (typeof b?.text === "string" ? b.text : "")).join("\n");
}

export function explain(r: DecisionRecord): string {
	const where = r.call === null ? `Request outside the task after call ${r.after_call}` : `Call ${r.call}`;
	const move = r.from === null ? `started on ${r.to}` : r.from === r.to ? `stayed on ${r.to}` : `switched ${r.from} -> ${r.to}`;
	const est = r.estimate
		? ` Estimated next call: stay $${r.estimate.stay_usd.toFixed(4)}, switch $${r.estimate.switch_usd.toFixed(4)}.`
		: "";
	const paid = r.response?.cost_usd != null ? ` Reported cost $${r.response.cost_usd.toFixed(4)}.` : "";
	const why = r.reasons.length ? r.reasons.join("; ") : "no rule changed the model";
	return `${where}: ${move} (${r.model}, effort ${r.effort}). Rules: ${r.rules.join(", ") || "none"}. ${why}.${est}${paid}`;
}

export default function routedHarness(pi: ExtensionAPI): void {
	const policy = loadPolicy();
	const prices = loadPrices();
	const engine = chooseEngine();
	const trace = new Trace();
	const tierModel: Record<Tier, string> = { A: policy.models.A.model, B: policy.models.B.model };
	const tierOf = (key?: string): Tier | null => (key === tierModel.A ? "A" : key === tierModel.B ? "B" : null);
	const physical = (ctx: { modelRegistry: { find(p: string, id: string): any } }, tier: Tier) => {
		const { provider, id } = splitModel(tierModel[tier]);
		const model = ctx.modelRegistry.find(provider, id);
		if (!model) throw new Error(`${tierModel[tier]} is not in Pi's model catalog`);
		return model;
	};

	let session = "";
	let pending: DecisionRecord | null = null;
	let lastTier: Tier | null = null;
	let compactedAt: number | null = null;
	const heldFloors = new Set<string>();
	const latency: Record<Tier, number[]> = { A: [], B: [] };
	const completed: DecisionRecord[] = [];

	const finish = (record: DecisionRecord) => {
		trace.write(record);
		completed.push(record);
	};

	pi.on("session_start", (_event, ctx) => {
		session = ctx.sessionManager.getSessionId?.() ?? "";
		pending = null;
		lastTier = null;
		compactedAt = null;
		heldFloors.clear();
		latency.A = [];
		latency.B = [];
		trace.write({
			type: "plugin_start",
			plugin_version: PLUGIN_VERSION,
			policy_version: policy.version,
			engine: engine.name,
			models: tierModel,
			session,
			node: process.versions.node,
		});
	});

	pi.registerVirtualModel<RouterState>({
		provider: "routed",
		id: "auto",
		name: `Routed (policy ${policy.version})`,
		thinkingLevels: ["medium"],
		async route(request, ctx) {
			const now = Date.now();
			const messages = request.messages as readonly any[];
			const calls = callsOf(messages);
			const current = tierOf(calls.at(-1)?.modelKey);

			// X1: Pi's own requests outside the task loop (a compaction summary, an extension call)
			// go to the model that answered last. They are not task calls and change no state.
			if (request.reason === "direct") {
				const tier: Tier = current ?? policy.start.model;
				const effort = policy.models[tier].effort;
				finish({
					type: "decision",
					session,
					call: null,
					after_call: calls.length,
					reason: request.reason,
					policy_version: policy.version,
					rules: [policy.outside_loop.id],
					forced_by: null,
					reasons: [current ? "request outside the task: the model that answered last" : "request outside the task: start model"],
					from: current,
					to: tier,
					model: tierModel[tier],
					effort,
					response: { status: "not_observed", note: "Pi reports no message_end for requests outside the task loop" },
				});
				return { model: physical(ctx, tier), thinkingLevel: effort as any };
			}

			if (pending) finish({ ...pending, response: { status: "no_response" } });
			const state: RouterState = request.state ?? { floorsFired: [], ceilingHit: false, lastSwitchCall: null, switches: 0 };

			const signals = readSignals(calls, {
				sameRegionEdits: policy.step_up.signals.same_region_edits,
				callsWithoutProgress: policy.step_up.signals.calls_without_progress,
			});
			const floorSet = new Set([...state.floorsFired, ...heldFloors]);
			for (const path of editedPaths(calls)) for (const id of floorsFor(path, policy.floors.rules, ctx.cwd)) floorSet.add(id);
			const floorsFired = [...floorSet].sort();

			const costs = calls.map((c) => (prices.models[c.modelKey] ? usageCost(prices.models[c.modelKey], c.usage) : 0));
			const costSoFar = costs.reduce((s, x) => s + x, 0);
			const window = costs.slice(-policy.cost_ceiling.projection_window_calls);
			const avgCost = window.length ? window.reduce((s, x) => s + x, 0) / window.length : 0;
			const erc = policy.step_down.expected_remaining_calls;
			const remainingCalls = Math.max(erc.minimum, (erc.median_calls_per_task ?? erc.default_median) - calls.length);
			const projectedCost = costSoFar + remainingCalls * avgCost;

			const newText = newTextTokens(messages);
			const cur: Tier = current ?? policy.start.model;
			const alt: Tier = cur === "A" ? "B" : "A";
			const estimate = stayVsSwitch({
				calls, prices, current: tierModel[cur], target: tierModel[alt],
				newTextTokens: newText, remainingCalls, now, compactedAt,
			});
			const fits = {} as Record<Tier, boolean>;
			for (const t of ["A", "B"] as Tier[]) {
				const contextWindow = physical(ctx, t).contextWindow || Number.POSITIVE_INFINITY;
				fits[t] = nextPromptTokens(calls, prices, tierModel[t], newText) < contextWindow * 0.9;
			}

			const features: Features = {
				callsSoFar: calls.length,
				current,
				cleanStreak: signals.cleanStreak,
				lastCallFailed: signals.lastCallFailed,
				editsSoFar: signals.editsSoFar,
				activeSignals: signals.active,
				promptTokens: nextPromptTokens(calls, prices, tierModel[cur], newText),
				taskText: taskTextOf(messages),
			};
			let advice: Advice;
			try {
				advice = await engine.suggest(features);
			} catch (err) {
				advice = await rulesEngine.suggest(features);
				advice = { ...advice, reason: `engine ${engine.name} failed (${String(err)}); rules engine used` };
			}

			const latA = median(latency.A);
			const latB = median(latency.B);
			const retryTier = request.reason === "retry" && request.failed
				? tierOf(`${request.failed.model.provider}/${request.failed.model.id}`)
				: null;
			const decision = decide({
				policy,
				reason: request.reason,
				callsSoFar: calls.length,
				current,
				advice,
				activeSignals: signals.active,
				cleanStreak: signals.cleanStreak,
				floorsFired,
				ceilingHit: state.ceilingHit,
				costSoFar,
				projectedCost,
				switchPays: estimate.pays,
				callsSinceSwitch: state.lastSwitchCall === null ? Number.POSITIVE_INFINITY : calls.length - state.lastSwitchCall,
				fits,
				latencyRatioB: latA && latB ? latB / latA : null,
				bCalls: latency.B.length,
				retryTier,
			});

			const target = decision.tier;
			const switched = current !== null && target !== current;
			const next: RouterState = {
				floorsFired,
				ceilingHit: decision.ceilingHit,
				lastSwitchCall: switched ? calls.length : state.lastSwitchCall,
				switches: state.switches + (switched ? 1 : 0),
			};
			const model = physical(ctx, target);
			lastTier = target;

			const { taskText: _omit, ...engineInputs } = features;
			pending = {
				type: "decision",
				session,
				call: calls.length + 1,
				reason: request.reason,
				policy_version: policy.version,
				engine: { name: engine.name, inputs: engineInputs, output: advice },
				rules: decision.rules,
				forced_by: decision.forcedBy,
				reasons: decision.reasons,
				from: current,
				to: target,
				model: tierModel[target],
				effort: decision.effort,
				floors: floorsFired,
				signals: signals.active,
				cost_so_far_usd: costSoFar,
				projected_cost_usd: projectedCost,
				ceiling_hit: decision.ceilingHit,
				estimate: {
					current: estimate.current,
					target: estimate.target,
					prompt_tokens: estimate.promptTokens,
					cached_tokens: estimate.cachedTokens,
					stay_usd: estimate.stay.usd,
					switch_usd: estimate.switch.usd,
					premium_usd: estimate.premium,
					saving_per_call_usd: estimate.savingPerCall,
					remaining_calls: estimate.remainingCalls,
					stay_total_usd: estimate.stayTotal,
					switch_total_usd: estimate.switchTotal,
					switch_pays: estimate.pays,
				},
				compacted_at: compactedAt,
				started_ms: now,
			};
			return { model, thinkingLevel: decision.effort as any, state: next };
		},
	});

	pi.on("message_end", (event) => {
		const m = event.message as any;
		if (m?.role !== "assistant" || !pending) return;
		const key = `${m.provider}/${m.model}`;
		const mp = prices.models[key];
		const cost = mp ? usageCost(mp, m.usage ?? {}) : null;
		// The estimate priced the model in use (stay) and the other tier (switch).
		const estimated = pending.model === pending.estimate.current ? pending.estimate.stay_usd : pending.estimate.switch_usd;
		const ms = Date.now() - pending.started_ms;
		const tier = tierOf(key);
		if (tier && m.stopReason !== "error") latency[tier].push(ms);
		finish({
			...pending,
			response: {
				model: key,
				usage: m.usage,
				cost_usd: cost,
				pi_cost_usd: m.usage?.cost?.total ?? null,
				estimated_usd: estimated,
				estimate_error_usd: cost === null ? null : cost - estimated,
				latency_ms: ms,
				stop_reason: m.stopReason,
				error: m.errorMessage,
				response_id: m.responseId,
			},
		});
		pending = null;
	});

	// Floors hold B's edits to protected files: the edit is refused and the next call goes to A.
	pi.on("tool_call", (event, ctx) => {
		if (!policy.floors.hold_edit_on_b || lastTier !== "B") return;
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const path = (event.input as any)?.path;
		if (typeof path !== "string") return;
		const hits = floorsFor(path, policy.floors.rules, ctx.cwd);
		if (!hits.length) return;
		for (const h of hits) heldFloors.add(h);
		trace.write({ type: "floor_hold", session, path, floors: hits, model: tierModel.B });
		// The next call always goes to A (floors are applied last), so A reads this; HOLD_GUIDELINE
		// in the system prompt tells it what to do.
		return {
			block: true,
			reason:
				`${HOLD_PREFIX} ${hits.join(", ")} requires the stronger model for changes to ${path}. ` +
				"The task has been moved to the stronger model: repeat this exact tool call.",
		};
	});

	// One guideline bullet, added only when the routed model is selected. It is the same text on
	// every run, so it stays in the cached prefix.
	pi.on("before_agent_start", (event, ctx) => {
		if (!policy.floors.hold_edit_on_b || ctx.model?.provider !== "routed") return;
		const guidelines = event.systemPromptOptions.promptGuidelines ?? [];
		if (guidelines.includes(HOLD_GUIDELINE)) return;
		event.systemPromptOptions.promptGuidelines = [...guidelines, HOLD_GUIDELINE];
		trace.write({ type: "system_prompt", session, added_guideline: HOLD_GUIDELINE });
	});

	pi.on("session_compact", () => {
		compactedAt = Date.now();
		trace.write({ type: "compaction", session, note: "every model's cache is treated as empty from here" });
	});

	// Receipt at the end of each task: model mix, cost, cache hits, and what pinning to A would cost.
	pi.on("agent_end", () => {
		const mine = completed.filter((r) => r.type === "decision" && r.session === session);
		const answered = mine.filter((r) => r.response?.usage);
		if (!answered.length) return;
		const byModel: Record<string, { calls: number; cost_usd: number }> = {};
		const rulesFired: Record<string, number> = {};
		let cost = 0;
		let read = 0;
		let prompt = 0;
		let pinnedA = 0;
		const a = prices.models[tierModel.A];
		for (const r of mine) for (const id of r.rules) rulesFired[id] = (rulesFired[id] ?? 0) + 1;
		for (const r of answered) {
			const u = r.response.usage;
			const key = r.response.model;
			byModel[key] = byModel[key] ?? { calls: 0, cost_usd: 0 };
			byModel[key].calls += 1;
			byModel[key].cost_usd += r.response.cost_usd ?? 0;
			cost += r.response.cost_usd ?? 0;
			read += u.cacheRead ?? 0;
			prompt += (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
			const k = ratio(prices, key);
			const t = tierFor(a, ((u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)) / k);
			pinnedA += ((u.input ?? 0) * t.input + (u.cacheRead ?? 0) * t.cache_read + (u.cacheWrite ?? 0) * t.cache_write) / k / 1e6
				+ ((u.output ?? 0) * t.output) / 1e6;
		}
		const last = answered.at(-1);
		trace.write({
			type: "receipt",
			session,
			calls: answered.length,
			switches: answered.filter((r) => r.from !== null && r.from !== r.to).length,
			model_mix: byModel,
			cost_usd: cost,
			cache_hit_rate: prompt ? read / prompt : null,
			pinned_to_A_estimate_usd: pinnedA,
			pinned_to_A_note: "estimate: the same tokens priced at A's rates; A would have taken a different path",
			rules_fired: rulesFired,
			floors: last?.floors ?? [],
			ceiling_hit: last?.ceiling_hit ?? false,
		});
		trace.writeText("route-explain.txt", mine.map(explain).join("\n"));
	});

	pi.registerCommand("route", {
		description: "Explain the router's latest decisions. '/route off' pins model A and stops routing.",
		handler: async (args, ctx) => {
			if (args.trim() === "off") {
				const pinned = policy.off_switch.pins;
				if (await pi.setModel(physical(ctx, pinned))) {
					trace.write({ type: "off_switch", rule: policy.off_switch.id, session, pinned: tierModel[pinned] });
					ctx.ui.notify(`Routing is off. Pi is pinned to ${tierModel[pinned]}.`, "info");
				}
				return;
			}
			const lines = completed.filter((r) => r.type === "decision").slice(-5).map(explain);
			ctx.ui.notify(lines.length ? lines.join("\n") : "No routing decisions yet.", "info");
		},
	});
}
