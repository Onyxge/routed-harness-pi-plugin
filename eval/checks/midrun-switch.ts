/**
 * Mid-run model-change test (I0.2), run inside a throwaway container.
 *
 * MIDRUN_MODE selects the experiment:
 *   alternate  A virtual model "router/alternate" whose route() alternates Sol and Haiku on
 *              every request. Checks that route() runs before every request, which model
 *              answers each call, and what each switch does to the cache.
 *   setmodel   Starts on Sol; after the first turn, pi.setModel(Haiku). Checks whether the
 *              change takes effect at the very next call.
 *   effort     Stays on Sol; after the first turn, pi.setThinkingLevel("high"). Checks how Pi
 *              sends the change (configuration_update or a new top-level effort) and whether
 *              Sol's cache survives (POLICY.md rule E1).
 *
 * Observes only: before_provider_request returns nothing, so requests are never rewritten.
 * Writes one JSON line per event to $MIDRUN_OUT/events.jsonl. Never logs keys or message text.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, mkdirSync } from "node:fs";

const SOL = { provider: "openrouter", id: "openai/gpt-6.2-sol" };
const HAIKU = { provider: "anthropic", id: "claude-haiku-5-5" };

export default function (pi: ExtensionAPI) {
	const mode = process.env.MIDRUN_MODE ?? "alternate";
	const outDir = process.env.MIDRUN_OUT ?? "/out";
	mkdirSync(outDir, { recursive: true });
	const log = (event: string, data: Record<string, unknown>) =>
		appendFileSync(`${outDir}/events.jsonl`, JSON.stringify({ t: Date.now(), mode, event, ...data }) + "\n");
	let requests = 0;
	let turns = 0;

	if (mode === "alternate") {
		pi.registerVirtualModel<{ n: number }>({
			provider: "router",
			id: "alternate",
			name: "Alternate Sol and Haiku (test)",
			thinkingLevels: ["medium"],
			route(request, ctx) {
				if (request.reason === "retry" && request.failed) {
					log("route", { reason: request.reason, chosen: `${request.failed.model.provider}/${request.failed.model.id}` });
					return { model: request.failed.model, thinkingLevel: request.failed.thinkingLevel ?? "medium" };
				}
				const n = request.state?.n ?? 0;
				const target = request.reason === "direct" || n % 2 === 1 ? HAIKU : SOL;
				const model = ctx.modelRegistry.find(target.provider, target.id);
				if (!model) throw new Error(`${target.provider}/${target.id} is not in the catalog`);
				log("route", { reason: request.reason, n, chosen: `${target.provider}/${target.id}` });
				return request.reason === "direct"
					? { model, thinkingLevel: "medium" }
					: { model, thinkingLevel: "medium", state: { n: n + 1 } };
			},
		});
	}

	pi.on("before_provider_request", (event) => {
		requests += 1;
		const payload = event.payload as Record<string, unknown>;
		const text = JSON.stringify(payload);
		// Anthropic per-message effort: empty system messages that carry output_config.effort.
		const effortMarkers = Array.isArray(payload.messages)
			? (payload.messages as Record<string, any>[])
					.filter((m) => m?.role === "system" && m?.output_config?.effort)
					.map((m) => m.output_config.effort)
			: [];
		log("request", {
			effort_markers: effortMarkers,
			request: requests,
			model: payload.model,
			payload_bytes: text.length,
			messages: Array.isArray(payload.messages) ? payload.messages.length : undefined,
			reasoning: payload.reasoning ?? payload.reasoning_effort,
			output_config: payload.output_config,
			thinking: payload.thinking,
			has_configuration_update: text.includes("configuration_update"),
			has_thread: "thread" in payload,
		});
		return undefined; // observe only: the request is never changed
	});

	pi.on("message_end", (event) => {
		const m = event.message as Record<string, any>;
		if (m.role !== "assistant") return;
		log("response", {
			provider: m.provider,
			model: m.model,
			thinkingLevel: m.thinkingLevel,
			stopReason: m.stopReason,
			usage: m.usage,
			responseId: m.responseId,
		});
	});

	pi.on("turn_end", async (_event, ctx) => {
		turns += 1;
		if (turns !== 1) return;
		if (mode === "setmodel") {
			const haiku = ctx.modelRegistry.find(HAIKU.provider, HAIKU.id);
			if (!haiku) throw new Error("Haiku is not in the catalog");
			await pi.setModel(haiku);
			log("set_model", { after_turn: turns, to: `${HAIKU.provider}/${HAIKU.id}` });
		}
		if (mode === "effort") {
			pi.setThinkingLevel("high");
			log("set_thinking_level", { after_turn: turns, to: "high" });
		}
	});
}
