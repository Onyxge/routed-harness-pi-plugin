/**
 * One classify() call to Jev, to check the TypeSafe key (run (c), 7 Dec 2026).
 *
 * Loaded with `pi --mode rpc -e classify-check.ts` inside a throwaway container.
 * On session start it asks Jev one question, writes the answer, usage and any
 * error to $CLASSIFY_OUT (never the key), and exits before any coding-model call.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { writeFileSync } from "node:fs";

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const out = process.env.CLASSIFY_OUT ?? "/out/classify.json";
		let record: Record<string, unknown> = { at: new Date().toISOString() };
		try {
			const jev = ctx.modelRegistry.findOfType("classifier", "typesafe", "jev-latest");
			if (!jev) {
				record.error = "typesafe/jev-latest not available: is TYPESAFE_API_KEY set?";
			} else {
				const started = Date.now();
				const result = await ctx.modelRegistry.classify(jev, {
					state: { prompt: "Rename a local variable inside one Python function. No behaviour change." },
					questions: {
						complexity: {
							type: "choice",
							instructions: "How demanding is the software engineering work requested in `prompt`?",
							criteria: {
								standard: "Ordinary features, fixes, reviews, or questions",
								complex: "Subtle design, cross-cutting changes, or hard debugging",
							},
						},
					},
				});
				record = {
					...record,
					latency_ms: Date.now() - started,
					provider: result.provider,
					model: result.model,
					stopReason: result.stopReason,
					errorMessage: result.errorMessage,
					answers: result.answers,
					usage: result.usage,
					responseId: result.responseId,
				};
			}
		} catch (err) {
			record.error = String(err);
		}
		writeFileSync(out, JSON.stringify(record, null, 1));
		process.exit(0);
	});
}
