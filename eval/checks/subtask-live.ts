// Invoke the registered production tool twice from Pi startup. The parent
// makes no model requests. Run only for an approved live smoke test.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import routedHarness from "../../plugin/src/index.ts";

export default function subtaskLive(pi: ExtensionAPI): void {
	let dispatch: ToolDefinition["execute"] | undefined;
	routedHarness(new Proxy(pi, {
		get(target, key, receiver) {
			if (key !== "registerTool") return Reflect.get(target, key, receiver);
			return (tool: ToolDefinition) => {
				if (tool.name === "routed_subtask") dispatch = tool.execute;
				target.registerTool(tool);
			};
		},
	}));
	pi.on("session_start", async (_event, ctx) => {
		const results: Record<string, unknown>[] = [];
		const checks = [
			{ id: "routine", file: "src/greeting.py", marker: "ROUTINE-431" },
			{ id: "protected", file: "auth/handler.py", marker: "PROTECTED-628" },
		];
		for (const { id, file, marker } of checks) {
			const spec = {
				goal: "Repeat the supplied marker verbatim.",
				files: [file],
				findings: marker,
				constraints: "Use only the findings. Return a single line.",
				done_when: "The response contains the marker.",
			};
			const result = await dispatch?.(id, spec, undefined, undefined, ctx as ExtensionToolContext);
			const answer = result?.content.find((item) => item.type === "text")?.text;
			const recorded = ctx.sessionManager.getEntries().find(
				(entry) => entry.type === "usage" && entry.kind === "subagent" && entry.note === id,
			);
			results.push({
				spec: id, returned_marker: answer?.includes(marker) ?? false,
				usage_recorded_in_parent: Boolean(recorded),
				model: recorded && `${recorded.provider}/${recorded.model}`,
				usage: recorded?.usage,
			});
		}
		writeFileSync(join(process.env.ROUTED_TRACE_DIR ?? "/out", "summary.json"),
			JSON.stringify({ parent_model_requests: 0, children: results }, null, 2) + "\n");
		process.exit(results.every((result) => result.returned_marker && result.usage_recorded_in_parent) ? 0 : 1);
	});
}
