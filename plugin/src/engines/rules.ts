/**
 * Engine 1: deterministic rules on session features. No LLM (R2).
 * It never reads the task text, so nothing written in a task can move it.
 *
 * It follows the policy's own thresholds rather than adding new ones: one trouble signal holds
 * the current model (no step-down while there is trouble, no step-up on one signal), and two
 * signals advise A, as U1 does. Advising A on a single signal would quietly lower U1 to one
 * signal through G1 (seen in the 8 Dec live check, where N2 alone stopped a switch back).
 */
import type { Advice, Engine, Features } from "./engine.ts";

export const rulesEngine: Engine = {
	name: "rules",
	suggest(f: Features): Advice {
		if (f.callsSoFar === 0) {
			return { tier: "A", confidence: 0.5, reason: "first call: no evidence yet" };
		}
		const trouble = f.activeSignals.length ? f.activeSignals.join(", ") : "last call failed";
		if (f.activeSignals.length >= 2) {
			return { tier: "A", effort: "high", confidence: 0.9, reason: `trouble signals: ${trouble}` };
		}
		if (f.activeSignals.length === 1 || f.lastCallFailed) {
			return { tier: f.current ?? "A", confidence: 0.7, reason: `one trouble signal (${trouble}): hold the current model` };
		}
		if (f.editsSoFar > 0 && f.cleanStreak >= 2) {
			return {
				tier: "B",
				effort: "low",
				confidence: Math.min(0.9, 0.5 + 0.1 * f.cleanStreak),
				reason: `${f.cleanStreak} clean calls after edits: routine work`,
			};
		}
		if (f.editsSoFar === 0) {
			return { tier: "A", confidence: 0.6, reason: "still exploring: no edits yet" };
		}
		return { tier: f.current ?? "A", confidence: 0.5, reason: "no strong signal: stay" };
	},
};
