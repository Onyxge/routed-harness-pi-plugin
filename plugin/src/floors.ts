/**
 * Floors F1-F5 (POLICY.md): a minimum model for edits to sensitive files.
 * Path globs use the same rules as eval/routed_eval/tuning.py's glob_match:
 * `**\/` matches any number of leading folders, a trailing `/**` anything below,
 * and `*` and `?` stay within one path segment.
 */
import { readFileSync } from "node:fs";
import type { FloorRule } from "./config.ts";

function escape(ch: string): string {
	return /[\\^$.|?*+()[\]{}]/.test(ch) ? `\\${ch}` : ch;
}

export function globMatch(path: string, pattern: string): boolean {
	let regex = "";
	let i = 0;
	while (i < pattern.length) {
		if (pattern.startsWith("**/", i)) {
			regex += "(?:.*/)?";
			i += 3;
		} else if (pattern.startsWith("/**", i) && i + 3 === pattern.length) {
			regex += "(?:/.*)?";
			i += 3;
		} else if (pattern[i] === "*") {
			regex += "[^/]*";
			i += 1;
		} else if (pattern[i] === "?") {
			regex += "[^/]";
			i += 1;
		} else {
			regex += escape(pattern[i]);
			i += 1;
		}
	}
	return new RegExp(`^${regex}$`).test(path);
}

function normalise(path: string, cwd: string): string {
	let p = path.replace(/\\/g, "/");
	const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
	if (base && p.startsWith(`${base}/`)) p = p.slice(base.length + 1);
	return p.replace(/^\.\//, "").toLowerCase();
}

function importsAny(file: string, modules: string[]): boolean {
	if (!file.endsWith(".py")) return false;
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return false;
	}
	const names = modules.map((m) => m.replace(/[.]/g, "\\.")).join("|");
	return new RegExp(`^\\s*(?:import|from)\\s+(?:${names})\\b`, "m").test(text);
}

/** Ids of the floors an edit to `path` triggers. */
export function floorsFor(path: string, rules: FloorRule[], cwd = process.cwd()): string[] {
	const p = normalise(path, cwd);
	const hits: string[] = [];
	for (const rule of rules) {
		const byGlob = (rule.path_globs ?? []).some((g) => globMatch(p, g));
		const byName = (rule.path_contains ?? []).some((w) => p.includes(w.toLowerCase()));
		const byImport = rule.python_imports ? importsAny(path.startsWith("/") ? path : `${cwd}/${path}`, rule.python_imports) : false;
		if (byGlob || byName || byImport) hits.push(rule.id);
	}
	return hits;
}
