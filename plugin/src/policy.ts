/**
 * The policy decides (R1). It takes the engine's advice only where POLICY.md's rules allow it,
 * lets forcing rules override the engine, and applies floors last, so no advice and nothing
 * in a task can take a task below a floor. Every rule that fired is named in the decision.
 *
 * Order: start (S1), engine advice (G1) gated by step-down (D1) and no-switch rules (N1, N2),
 * step-up signals (U1), latency guard (L1), cost ceiling (C1), floors (F1-F5) last.
 */
import type { Policy, Tier } from "./config.ts";
import type { Advice } from "./engines/engine.ts";

export interface DecisionInput {
	policy: Policy;
	reason: "user" | "continuation" | "retry" | "direct";
	callsSoFar: number;
	current: Tier | null; // tier of the model that answered last
	currentEffort?: string;
	advice: Advice;
	activeSignals: string[];
	cleanStreak: number;
	floorsFired: string[];
	ceilingHit: boolean; // C1 already fired earlier in this task
	costSoFar: number;
	projectedCost: number; // used once projection_min_calls calls have been made
	switchPays: boolean; // estimator: switching to the other tier pays back
	callsSinceSwitch: number;
	fits: Record<Tier, boolean>; // N1: the conversation fits the tier's context window
	latencyRatioB: number | null; // median B latency / median A latency in this task
	bCalls: number;
	retryTier: Tier | null;
	retryEffort?: string;
}

export interface Decision {
	tier: Tier;
	effort: string;
	rules: string[];
	forcedBy: string | null;
	reasons: string[];
	ceilingHit: boolean;
}

function other(t: Tier): Tier {
	return t === "A" ? "B" : "A";
}

export function decide(i: DecisionInput): Decision {
	const p = i.policy;
	const rules: string[] = [];
	const reasons: string[] = [];
	let forcedBy: string | null = null;
	let ceilingHit = i.ceilingHit;
	const n1Id = p.no_switch.find((r) => r.when === "target_context_window_smaller_than_conversation")?.id ?? "N1";
	const n2 = p.no_switch.find((r) => r.when === "switched_within_calls");
	const n2Ok = !n2 || i.callsSinceSwitch >= (n2.calls ?? 0);

	let tier: Tier;
	if (i.reason === "retry" && i.retryTier) {
		tier = i.retryTier;
		reasons.push("retry: same model as the failed request");
	} else if (i.callsSoFar === 0 || i.current === null) {
		tier = p.start.model;
		rules.push(p.start.id);
		const rs = p.start.routine_start;
		if (rs && i.advice.tier === rs.model && i.advice.confidence >= rs.min_confidence) {
			tier = rs.model;
			reasons.push(`start on ${tier}: engine is ${i.advice.confidence.toFixed(2)} sure the task is routine`);
		} else {
			reasons.push(`start on ${tier}`);
		}
	} else {
		tier = i.current;
		const target = i.advice.tier;
		if (target !== tier && i.advice.confidence < p.engine_advice.min_confidence) {
			rules.push(p.engine_advice.id);
			reasons.push(`engine advice (${target}) not taken: confidence ${i.advice.confidence.toFixed(2)} < ${p.engine_advice.min_confidence}`);
		} else if (target !== tier) {
			const blocked: { id: string; why: string }[] = [];
			if (!n2Ok && n2) blocked.push({ id: n2.id, why: `switched ${i.callsSinceSwitch} call${i.callsSinceSwitch === 1 ? "" : "s"} ago` });
			if (!i.fits[target]) blocked.push({ id: n1Id, why: "conversation larger than the target's context window" });
			if (target === "B") {
				const d1 = p.step_down;
				if (i.cleanStreak < d1.clean_calls) blocked.push({ id: d1.id, why: `${i.cleanStreak} clean calls, need ${d1.clean_calls}` });
				if (d1.requires_payback && !i.switchPays) blocked.push({ id: d1.id, why: "switch does not pay back" });
				for (const f of i.floorsFired) blocked.push({ id: f, why: "floor holds A" });
			}
			if (blocked.length === 0) {
				tier = target;
				rules.push(p.engine_advice.id);
				if (target === "B") rules.push(p.step_down.id);
				reasons.push(`engine advice taken: ${i.advice.reason}`);
			} else {
				rules.push(p.engine_advice.id, ...blocked.map((b) => b.id));
				reasons.push(`engine advice (${target}) not taken: ${blocked.map((b) => `${b.id} ${b.why}`).join("; ")}`);
			}
		}
	}

	// U1: two trouble signals step a task up to A (no-switch rule N2 still applies).
	if (tier === "B" && i.activeSignals.length >= p.step_up.signals_required && n2Ok && i.fits.A) {
		tier = "A";
		forcedBy = p.step_up.id;
		rules.push(p.step_up.id);
		reasons.push(`step up: ${i.activeSignals.join(", ")}`);
	}

	// L1: B much slower than A in this task.
	if (
		tier === "B" &&
		i.latencyRatioB !== null &&
		i.bCalls >= p.latency_guard.min_b_calls &&
		i.latencyRatioB > p.latency_guard.max_ratio_to_a_median &&
		n2Ok
	) {
		tier = "A";
		rules.push(p.latency_guard.id);
		reasons.push(`latency guard: B is ${i.latencyRatioB.toFixed(1)}x A`);
	}

	// C1: once the projected cost passes the ceiling, step down to B and stay there.
	// A step-down waits while N1 or N2 forbid the switch; the ceiling stays hit meanwhile.
	const ceiling = p.cost_ceiling.usd;
	const projecting = i.callsSoFar >= p.cost_ceiling.projection_min_calls;
	const over = ceiling !== null && (i.costSoFar > ceiling || (projecting && i.projectedCost > ceiling));
	if (ceiling !== null && (ceilingHit || over)) {
		if (!ceilingHit) {
			reasons.push(
				i.costSoFar > ceiling
					? `cost ceiling: spent $${i.costSoFar.toFixed(3)} > $${ceiling}`
					: `cost ceiling: projected $${i.projectedCost.toFixed(3)} > $${ceiling}`,
			);
		}
		ceilingHit = true;
		rules.push(p.cost_ceiling.id);
		if (tier !== "B") {
			const waits: string[] = [];
			if (i.current !== "B" && !n2Ok && n2) waits.push(n2.id);
			if (!i.fits.B) waits.push(n1Id);
			if (waits.length) {
				rules.push(...waits);
				reasons.push(`step-down to B waits: ${waits.join(", ")}`);
			} else {
				tier = "B";
				forcedBy = p.cost_ceiling.id;
			}
		}
	}

	// Floors last: nothing above can take a task below them.
	if (i.floorsFired.length) {
		if (tier !== "A") {
			forcedBy = i.floorsFired[0];
			reasons.push(`floor ${i.floorsFired.join(",")} requires A`);
		}
		tier = "A";
		rules.push(...i.floorsFired);
	}

	const model = p.models[tier];
	const previous = tier === i.current && model.allowed_efforts.includes(i.currentEffort ?? "")
		? i.currentEffort! : model.effort;
	let effort = i.reason === "retry" && tier === i.retryTier && i.retryEffort && model.allowed_efforts.includes(i.retryEffort)
		? i.retryEffort : previous;
	if (i.reason !== "retry" && i.advice.tier === tier && i.advice.confidence >= p.engine_advice.min_confidence &&
		i.advice.effort && model.allowed_efforts.includes(i.advice.effort)) {
		effort = i.advice.effort;
	}
	if (i.floorsFired.length && model.allowed_efforts.indexOf(effort) < model.allowed_efforts.indexOf(model.effort)) {
		effort = model.effort;
	}
	if (effort !== previous) {
		rules.push(p.effort.id);
		reasons.push(`effort ${previous} -> ${effort}`);
	}
	if (i.current !== null && tier !== i.current) reasons.push(`switch ${i.current} -> ${tier}`);
	return {
		tier,
		effort,
		rules: [...new Set(rules)],
		forcedBy,
		reasons,
		ceilingHit,
	};
}

export { other };
