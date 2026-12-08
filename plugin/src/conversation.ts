/**
 * Reads the conversation Pi hands to route(): one entry per model call, with the model that
 * answered, the usage it reported, and the tool calls and results that followed. Everything
 * the router needs (cost so far, cache state, signals) is derived from this, so it cannot
 * drift from what Pi actually sent.
 */

export interface Usage {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export interface ToolCall {
	id: string;
	name: string;
	arguments: Record<string, unknown>;
}

export interface ToolResult {
	toolCallId: string;
	toolName: string;
	text: string;
	isError: boolean;
}

export interface Call {
	index: number;
	modelKey: string; // provider/model of the model that answered
	usage: Usage;
	timestamp: number;
	toolCalls: ToolCall[];
	results: ToolResult[];
}

type Message = Record<string, any>;

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((block) => (block && typeof block.text === "string" ? block.text : "")).join("\n");
}

export function callsOf(messages: readonly Message[]): Call[] {
	const calls: Call[] = [];
	const byToolCallId = new Map<string, Call>();
	for (const m of messages) {
		if (m?.role === "assistant") {
			const toolCalls: ToolCall[] = (Array.isArray(m.content) ? m.content : [])
				.filter((b: any) => b?.type === "toolCall")
				.map((b: any) => ({ id: String(b.id), name: String(b.name), arguments: (b.arguments ?? {}) as Record<string, unknown> }));
			const call: Call = {
				index: calls.length,
				modelKey: `${m.provider}/${m.model}`,
				usage: (m.usage ?? {}) as Usage,
				timestamp: Number(m.timestamp ?? 0),
				toolCalls,
				results: [],
			};
			calls.push(call);
			for (const tc of toolCalls) byToolCallId.set(tc.id, call);
		} else if (m?.role === "toolResult") {
			const owner = byToolCallId.get(String(m.toolCallId));
			owner?.results.push({
				toolCallId: String(m.toolCallId),
				toolName: String(m.toolName),
				text: textOf(m.content),
				isError: Boolean(m.isError),
			});
		}
	}
	return calls;
}

export function promptTokens(u: Usage): number {
	return (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
}

/** Characters added after the latest model call (tool results, user text), as rough tokens. */
export function newTextTokens(messages: readonly Message[]): number {
	let last = -1;
	messages.forEach((m, i) => {
		if (m?.role === "assistant") last = i;
	});
	let chars = 0;
	for (const m of messages.slice(last + 1)) chars += textOf(m?.content).length;
	return Math.ceil(chars / 4);
}

/** Paths the agent edited or created, in order. */
export function editedPaths(calls: Call[]): string[] {
	const paths: string[] = [];
	for (const call of calls) {
		for (const tc of call.toolCalls) {
			if ((tc.name === "edit" || tc.name === "write") && typeof tc.arguments.path === "string") {
				paths.push(tc.arguments.path);
			}
		}
	}
	return paths;
}
