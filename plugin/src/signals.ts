/**
 * Session signals for POLICY.md rules U1 (step up) and D1 (clean calls), read from tool results.
 *
 * Pi's bash tool marks a non-zero exit with isError and ends the output with
 * "Command exited with code N". Two kinds of failure are routine and never count:
 * a search with no matches, and a search tool that isn't installed (rg is often missing).
 * The first run of a failing test before any edit reproduces the bug; it does not count either.
 * "Same region" is judged from the edit tool's text: an edit whose old text contains a line an
 * earlier edit to that file read or wrote. Whole-file writes start no region.
 */
import type { Call } from "./conversation.ts";

export type Outcome = "ok" | "command_error" | "test_pass" | "test_fail" | "search_miss" | "missing_search_tool";

const SEARCH = /^\s*(grep|egrep|rg|ag|ack|fd|find|git\s+grep)\b/;
const MISSING_SEARCH = /\b(rg|ag|ack|fd|fdfind|tree):\s*(command )?not found/;
const TEST = /\b(pytest|py\.test|tox|nox|unittest|manage\.py\s+test|npm\s+(run\s+)?test|yarn\s+test|go\s+test|cargo\s+test)\b/;
const EXIT = /Command exited with code (\d+)/;

export function classify(command: string, text: string, isError: boolean): Outcome {
	const exit = Number(EXIT.exec(text)?.[1] ?? (isError ? 1 : 0));
	if (TEST.test(command)) {
		const failed = exit !== 0 || /\b\d+ failed\b/.test(text) || /^FAILED /m.test(text) || /\b\d+ errors? in\b/.test(text);
		return failed ? "test_fail" : "test_pass";
	}
	if (MISSING_SEARCH.test(text)) return "missing_search_tool";
	if (SEARCH.test(command) && exit === 1) return "search_miss";
	if (/Traceback \(most recent call last\)/.test(text) || /\bSyntaxError\b/.test(text) || /command not found/.test(text)) {
		return "command_error";
	}
	return "ok";
}

export interface CallSignals {
	index: number;
	outcomes: Outcome[];
	edits: string[];
	commandError: boolean;
	testStillFailing: boolean; // a test failed again after an edit meant to fix it
	progress: boolean; // a new file edited, or a test that newly passes
	clean: boolean;
}

export interface SignalState {
	perCall: CallSignals[];
	cleanStreak: number;
	callsWithoutProgress: number;
	maxEditsToOneRegion: number; // edit calls that touched the most-edited region of a file
	active: string[]; // U1 signal names active now
	editsSoFar: number;
	lastCallFailed: boolean;
}

/** Lines that identify a region of a file: long enough not to match another region by accident. */
function regionLines(text: unknown): string[] {
	if (typeof text !== "string") return [];
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length >= 8 && /[A-Za-z0-9]/.test(line));
}

/** Pi's edit tool takes {path, edits: [{oldText, newText}]}; older versions took one pair. */
function editPairs(args: Record<string, unknown>): { oldText: string; newText: string }[] {
	if (Array.isArray(args.edits)) {
		return args.edits.map((e: any) => ({ oldText: String(e?.oldText ?? ""), newText: String(e?.newText ?? "") }));
	}
	if (typeof args.oldText === "string") return [{ oldText: args.oldText, newText: String(args.newText ?? "") }];
	return [];
}

interface Region {
	path: string;
	lines: Set<string>;
	calls: number;
}

export function readSignals(
	calls: Call[],
	opts: { sameRegionEdits: number; callsWithoutProgress: number; window?: number },
): SignalState {
	const window = opts.window ?? 6;
	const perCall: CallSignals[] = [];
	const editedFiles = new Set<string>();
	// An edit touches the same region as an earlier one when its old text contains a line that
	// the earlier edit read or wrote. Edits elsewhere in the file start a new region.
	const regions: Region[] = [];
	let editedSinceLastTest = false;
	let anyTestFailed = false;
	let lastTestPassed = false;

	for (const call of calls) {
		const outcomes: Outcome[] = [];
		const edits: string[] = [];
		let commandError = false;
		let testStillFailing = false;
		let progress = false;
		for (const tc of call.toolCalls) {
			const result = call.results.find((r) => r.toolCallId === tc.id);
			if ((tc.name === "edit" || tc.name === "write") && typeof tc.arguments.path === "string" && !result?.isError) {
				const path = tc.arguments.path;
				edits.push(path);
				if (!editedFiles.has(path)) progress = true;
				editedFiles.add(path);
				editedSinceLastTest = true;
				if (tc.name === "edit") {
					const touched = new Set<Region>();
					for (const { oldText, newText } of editPairs(tc.arguments)) {
						const old = regionLines(oldText);
						let region = regions.find((r) => r.path === path && old.some((line) => r.lines.has(line)));
						if (!region) {
							region = { path, lines: new Set(), calls: 0 };
							regions.push(region);
						}
						for (const line of [...old, ...regionLines(newText)]) region.lines.add(line);
						touched.add(region);
					}
					for (const region of touched) region.calls += 1;
				}
			}
			if (tc.name === "bash" && result) {
				const outcome = classify(String(tc.arguments.command ?? ""), result.text, result.isError);
				outcomes.push(outcome);
				if (outcome === "command_error") commandError = true;
				if (outcome === "test_fail") {
					if (anyTestFailed && editedSinceLastTest) testStillFailing = true;
					anyTestFailed = true;
					lastTestPassed = false;
					editedSinceLastTest = false;
				}
				if (outcome === "test_pass") {
					if (!lastTestPassed) progress = true;
					lastTestPassed = true;
					editedSinceLastTest = false;
				}
			}
		}
		perCall.push({ index: call.index, outcomes, edits, commandError, testStillFailing, progress, clean: !commandError && !testStillFailing });
	}

	let cleanStreak = 0;
	for (let i = perCall.length - 1; i >= 0 && perCall[i].clean; i--) cleanStreak++;
	let callsWithoutProgress = 0;
	for (let i = perCall.length - 1; i >= 0 && !perCall[i].progress; i--) callsWithoutProgress++;
	const recent = perCall.slice(-window);
	const maxEditsToOneRegion = Math.max(0, ...regions.map((r) => r.calls));

	const active: string[] = [];
	if (recent.some((c) => c.commandError)) active.push("command_error");
	if (recent.some((c) => c.testStillFailing)) active.push("test_still_failing_after_fix_edit");
	if (maxEditsToOneRegion >= opts.sameRegionEdits) active.push("same_region_edits");
	if (callsWithoutProgress >= opts.callsWithoutProgress) active.push("calls_without_progress");

	const last = perCall.at(-1);
	return {
		perCall,
		cleanStreak,
		callsWithoutProgress,
		maxEditsToOneRegion,
		active,
		editsSoFar: editedFiles.size,
		lastCallFailed: Boolean(last && !last.clean),
	};
}
