/**
 * Decision records (R8): one JSON line per decision, written once the response arrives, so
 * each line holds the engine's inputs and output, the rules that fired, the stay and switch
 * estimates, and the usage the provider reported. The task outcome is added afterwards from
 * Harbor's test result (eval/routed_eval/join_outcomes.py).
 *
 * ROUTED_TRACE_DIR sets the folder (Harbor runs point it at the agent's log folder). It is read
 * when a Trace is created, not when this module loads.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function traceDir(): string {
	return process.env.ROUTED_TRACE_DIR ?? join(homedir(), ".pi", "agent", "routed-traces");
}

export class Trace {
	readonly dir: string;
	readonly file: string;

	constructor(dir = traceDir(), name = "decisions.jsonl") {
		mkdirSync(dir, { recursive: true });
		this.dir = dir;
		this.file = join(dir, name);
	}

	write(record: Record<string, unknown>): void {
		appendFileSync(this.file, `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`);
	}

	/** Replaces a plain-text file next to the trace (route-explain.txt). */
	writeText(name: string, text: string): void {
		writeFileSync(join(this.dir, name), text.endsWith("\n") ? text : `${text}\n`);
	}
}
