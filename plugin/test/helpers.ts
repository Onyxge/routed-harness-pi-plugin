/** Builds Pi-shaped messages for tests: one model call with its tool calls and results. */
let next = 0;

export interface ToolStep {
	name: string;
	args: Record<string, unknown>;
	result: string;
	isError?: boolean;
}

export function modelCall(
	modelKey: string,
	usage: Record<string, number>,
	tools: ToolStep[] = [],
	timestamp = Date.now(),
): any[] {
	const slash = modelKey.indexOf("/");
	const content = tools.map((t) => ({ type: "toolCall", id: `tc${++next}`, name: t.name, arguments: t.args }));
	const assistant = {
		role: "assistant",
		provider: modelKey.slice(0, slash),
		model: modelKey.slice(slash + 1),
		usage,
		timestamp,
		content,
	};
	const results = tools.map((t, i) => ({
		role: "toolResult",
		toolCallId: content[i].id,
		toolName: t.name,
		content: [{ type: "text", text: t.result }],
		isError: Boolean(t.isError),
		timestamp,
	}));
	return [assistant, ...results];
}

export const SOL = "openrouter/openai/gpt-6.2-sol";
export const HAIKU = "anthropic/claude-haiku-5-5";
