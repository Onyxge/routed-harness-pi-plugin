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
import { jevEngine, JEV_MODEL } from "./engines/jev.ts";
import { nextPromptTokens, ratio, stayVsSwitch, tierFor, usageCost } from "./estimator.ts";
import { floorsFor } from "./floors.ts";
import { decide } from "./policy.ts";
import { readSignals } from "./signals.ts";
import { Trace } from "./trace.ts";
import { registerSubtask } from "./subtask.ts";

export const PLUGIN_VERSION = "0.2.1";

const HOLD_PREFIX = "Not applied yet: routing floor";
/**
 * Models treat instructions inside tool results as untrusted: on 8 Dec, Sol read the hold message
 * and declined to repeat the edit twice. The protocol is therefore stated in the system prompt.
 */
export const HOLD_GUIDELINE =
	`Model routing is on. If a file change is refused with "${HOLD_PREFIX} ...", the task has been moved ` +
	"to a stronger model for that change: repeat the same tool call unchanged.";

/** Engines are chosen by configuration only (ROUTED_ENGINE); policy code does not change. */
const ENGINES: Record<string, Engine> = { rules: rulesEngine, jev: jevEngine };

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

export function explain(r: DecisionRecord): string {
	if (r.level === "subtask") {
		return `Sub-task started on ${r.to} (${r.model}, effort ${r.effort}). Rules: ${r.rules.join(", ")}. ${r.reasons.join(". ")}.`;
	}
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
	let probeCost = 0;
	let subtaskCost = 0;
	let parentCost = 0;
	let activeFloors: string[] = [];
	const heldFloors = new Set<string>();
	const lastEffort: Partial<Record<Tier, string>> = {};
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
		probeCost = 0;
		subtaskCost = 0;
		parentCost = 0;
		activeFloors = [];
		heldFloors.clear();
		latency.A = [];
		latency.B = [];
		delete lastEffort.A;
		delete lastEffort.B;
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

	registerSubtask(pi, policy, prices, trace, () => ({
		session, floors: [...heldFloors, ...activeFloors], cost: parentCost + subtaskCost,
	}), (cost) => { subtaskCost += cost; });

	pi.registerVirtualModel<RouterState>({
		provider: "routed",
		id: "auto",
		name: `Routed (policy ${policy.version})`,
		thinkingLevels: ["medium"],
		async route(request, ctx) {
			const now = Date.now();
			const messages = request.messages as readonly any[];
			const calls = callsOf(messages);
			const previous = request.previous;
			const current = previous ? tierOf(`${previous.model.provider}/${previous.model.id}`) : tierOf(calls.at(-1)?.modelKey);

			// X1: Pi's own requests outside the task loop (a compaction summary, an extension call)
			// go to the model that answered last. They are not task calls and change no state.
			if (request.reason === "direct") {
				const tier: Tier = current ?? policy.start.model;
				const effort = previous?.thinkingLevel ?? lastEffort[tier] ?? policy.models[tier].effort;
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
			activeFloors = floorsFired;

			const costs = calls.map((c) => (prices.models[c.modelKey] ? usageCost(prices.models[c.modelKey], c.usage) : 0));
			const observedCost = completed.filter((r) => r.session === session)
				.reduce((total, r) => total + (r.response?.cost_usd ?? 0), 0);
			let costSoFar = Math.max(observedCost, costs.reduce((s, x) => s + x, 0)) + probeCost + subtaskCost;
			const window = costs.slice(-policy.cost_ceiling.projection_window_calls);
			const avgCost = window.length ? window.reduce((s, x) => s + x, 0) / window.length : 0;
			const erc = policy.step_down.expected_remaining_calls;
			const remainingCalls = Math.max(erc.minimum, (erc.median_calls_per_task ?? erc.default_median) - calls.length);

			const newText = newTextTokens(messages);
			const cur: Tier = current ?? policy.start.model;
			const alt: Tier = cur === "A" ? "B" : "A";
			const cacheWarming = (ctx.sessionManager.getBranch?.() ?? []).flatMap((entry) =>
				entry.type === "usage" && entry.kind === "cache_warm"
					? [{ modelKey: `${entry.provider}/${entry.model}`, timestamp: Date.parse(entry.timestamp), usage: entry.usage }]
					: []);
			const economics = {
				calls, prices, current: tierModel[cur], target: tierModel[alt],
				newTextTokens: newText, remainingCalls, now, compactedAt, cacheWarming,
			};
			let estimate = stayVsSwitch(economics);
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
			};
			let advice: Advice;
			let engineUsed = engine.name;
			try {
				advice = await engine.suggest(features, async (input) => {
					const { provider, id } = splitModel(JEV_MODEL);
					const classifier = ctx.modelRegistry.findOfType("classifier", provider, id);
					if (!classifier) throw new Error("Jev is missing from Pi's catalog");
					const start = Date.now();
					const timeout = AbortSignal.timeout(1500);
					const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
					const result = await ctx.modelRegistry.classify(classifier, input, { signal });
					if (result.usage) {
						const cost = usageCost(prices.models[JEV_MODEL], result.usage);
						costSoFar += cost;
						probeCost += cost;
						pi.appendUsage({ kind: "routing_probe", provider, model: id, usage: result.usage });
					}
					trace.write({
						type: "routing_probe", session, call: calls.length + 1, model: JEV_MODEL,
						latency_ms: Date.now() - start, response_id: result.responseId,
						status: result.stopReason, usage: result.usage,
						cost_usd: result.usage ? usageCost(prices.models[JEV_MODEL], result.usage) : null,
					});
					return result;
				});
			} catch {
				engineUsed = rulesEngine.name;
				advice = await rulesEngine.suggest(features);
				advice = { ...advice, reason: `engine ${engine.name} failed; rules engine used. ${advice.reason}` };
			}
			parentCost = costSoFar - subtaskCost;
			const projectedCost = costSoFar + remainingCalls * avgCost;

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
				currentEffort: previous?.thinkingLevel ?? (current ? lastEffort[current] : undefined),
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
				retryEffort: request.failed?.thinkingLevel,
			});

			const target = decision.tier;
			const switched = current !== null && target !== current;
			const effortChanged = lastEffort[target] != null && decision.effort !== lastEffort[target];
			const effortEstimate = effortChanged ? stayVsSwitch({
				...economics, current: tierModel[target], target: tierModel[target],
				targetCacheReset: policy.effort.change_priced_as_switch[target],
			}) : null;
			if (target !== cur && effortEstimate && policy.effort.change_priced_as_switch[target]) {
				estimate = stayVsSwitch({ ...economics, targetCacheReset: true });
			}
			const next: RouterState = {
				floorsFired,
				ceilingHit: decision.ceilingHit,
				lastSwitchCall: switched ? calls.length : state.lastSwitchCall,
				switches: state.switches + (switched ? 1 : 0),
			};
			const model = physical(ctx, target);
			lastTier = target;

			pending = {
				type: "decision",
				session,
				call: calls.length + 1,
				reason: request.reason,
				policy_version: policy.version,
				engine: { name: engine.name, used: engineUsed, inputs: features, output: advice },
				rules: decision.rules,
				forced_by: decision.forcedBy,
				reasons: decision.reasons,
				from: current,
				to: target,
				model: tierModel[target],
				effort: decision.effort,
				effort_estimate: effortEstimate && {
					previous: lastEffort[target], next: decision.effort,
					stay_usd: effortEstimate.stay.usd, change_usd: effortEstimate.switch.usd,
					cached_tokens_after_change: effortEstimate.cachedTokens.target,
				},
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
				context_change: switched ? {
					foreign_thinking_blocks: messages
						.filter((m) => m.role === "assistant" && `${m.provider}/${m.model}` !== tierModel[target])
						.reduce((count, m) => count + (m.content ?? []).filter((b: any) => b.type === "thinking").length, 0),
					note: "Pi drops foreign thinking blocks and normalizes foreign tool call identifiers where the provider requires it.",
				} : undefined,
				compacted_at: compactedAt,
				started_ms: now,
			};
			return { model, thinkingLevel: decision.effort as any, state: next };
		},
	});

	pi.on("before_provider_request", (event) => {
		if (!pending || !event.payload || typeof event.payload !== "object") return;
		const payload = event.payload as { reasoning?: { effort?: string }; output_config?: { effort?: string }; input?: unknown };
		const messages = (event.payload as { messages?: unknown[] }).messages;
		const effortMarker = Array.isArray(messages)
			? messages.findLast((m: any) => m?.role === "system" && typeof m.output_config?.effort === "string")
			: null;
		pending.provider_effort = (effortMarker as any)?.output_config.effort ??
			payload.reasoning?.effort ?? payload.output_config?.effort ?? null;
		pending.provider_top_level_effort = payload.reasoning?.effort ?? payload.output_config?.effort ?? null;
		pending.provider_effort_update = Array.isArray(payload.input) &&
			payload.input.some((item) => item?.type === "configuration_update");
	});

	pi.on("message_end", (event) => {
		const m = event.message as any;
		if (m?.role !== "assistant" || !pending) return;
		const key = `${m.provider}/${m.model}`;
		const mp = prices.models[key];
		const cost = m.usage?.cost?.totalFromProvider ? m.usage.cost.total : mp ? usageCost(mp, m.usage ?? {}) : null;
		// The estimate priced the model in use (stay) and the other tier (switch).
		const estimated = pending.effort_estimate?.change_usd ??
			(pending.model === pending.estimate.current ? pending.estimate.stay_usd : pending.estimate.switch_usd);
		const ms = Math.max(0, Date.now() - (Number.isFinite(m.timestamp) ? m.timestamp : pending.started_ms));
		const tier = tierOf(key);
		if (tier && !["error", "aborted"].includes(m.stopReason)) {
			latency[tier].push(ms);
			lastEffort[tier] = pending.effort;
		}
		parentCost += cost ?? 0;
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
	pi.on("agent_end", (_event, ctx) => {
		const mine = completed.filter((r) => r.type === "decision" && r.session === session);
		const answered = mine.filter((r) =>
			r.response?.usage && !["error", "aborted"].includes(r.response.stop_reason));
		if (!answered.length) return;
		const byModel: Record<string, { calls: number; cost_usd: number }> = {};
		const rulesFired: Record<string, number> = {};
		let cost = 0;
		let read = 0;
		let prompt = 0;
		let pinnedA = 0;
		const a = prices.models[tierModel.A];
		for (const r of mine) for (const id of r.rules) rulesFired[id] = (rulesFired[id] ?? 0) + 1;
		for (const r of mine.filter((row) => row.response?.usage)) {
			const u = r.response.usage;
			const key = r.response.model;
			byModel[key] = byModel[key] ?? { calls: 0, cost_usd: 0 };
			if (!["error", "aborted"].includes(r.response.stop_reason)) byModel[key].calls += 1;
			byModel[key].cost_usd += r.response.cost_usd ?? 0;
			cost += r.response.cost_usd ?? 0;
			read += u.cacheRead ?? 0;
			prompt += (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
			const k = ratio(prices, key);
			const t = tierFor(a, ((u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)) / k);
			pinnedA += ((u.input ?? 0) * t.input + (u.cacheRead ?? 0) * t.cache_read + (u.cacheWrite ?? 0) * t.cache_write) / k / 1e6
				+ ((u.output ?? 0) * t.output) / 1e6;
		}
		let backgroundCost = 0;
		for (const entry of ctx.sessionManager.getEntries?.() ?? []) {
			if (entry.type === "compaction" || entry.type === "branch_summary" ||
				(entry.type === "usage" && entry.kind === "cache_warm")) {
				backgroundCost += entry.usage?.cost.total ?? 0;
			}
		}
		const last = answered.at(-1);
		trace.write({
			type: "receipt",
			session,
			calls: answered.length,
			switches: answered.filter((r) => r.from !== null && r.from !== r.to).length,
			model_mix: byModel,
			cost_usd: cost + probeCost + subtaskCost + backgroundCost,
			probe_cost_usd: probeCost,
			subtask_cost_usd: subtaskCost,
			background_cost_usd: backgroundCost,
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
