import type { Advice, Engine } from "./engine.ts";

export const JEV_MODEL = "typesafe/jev-latest";

export const jevEngine: Engine = {
	name: "jev",
	async suggest(features, probe): Promise<Advice> {
		if (!probe) throw new Error("classifier is unavailable");
		const result = await probe({
			state: {
				callsSoFar: features.callsSoFar,
				current: features.current,
				cleanStreak: features.cleanStreak,
				lastCallFailed: features.lastCallFailed,
				editsSoFar: features.editsSoFar,
				activeSignals: features.activeSignals,
				promptTokens: features.promptTokens,
			},
			questions: {
				tier: {
					type: "choice",
					instructions: "Choose the capability needed for the next software engineering call from these session signals.",
					criteria: {
						A: "Complex diagnosis or sustained difficulty that warrants the higher-capability model",
						B: "Routine retrieval, a straightforward edit, or verification with recent progress",
					},
				},
			},
		});
		const answer = result.answers.tier;
		if (result.stopReason !== "stop" || answer?.type !== "choice" ||
			(answer.choice !== "A" && answer.choice !== "B") ||
			!Number.isFinite(answer.confidence) || answer.confidence < 0 || answer.confidence > 1) {
			throw new Error("classifier did not return valid tier advice");
		}
		return {
			tier: answer.choice,
			effort: answer.choice === "B" ? "low" : "high",
			confidence: answer.confidence,
			reason: `classifier recommended tier ${answer.choice} from session signals`,
		};
	},
};
