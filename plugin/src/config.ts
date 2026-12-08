/**
 * Loads policy/policy.yaml (validated against policy/policy.schema.json) and prices/prices.yaml.
 * A policy that fails validation does not load: the error names each failing field.
 *
 * Paths default to the repository layout (plugin/src -> ../../policy). ROUTED_HOME points at
 * another root; ROUTED_POLICY and ROUTED_PRICES override single files.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020Module from "ajv/dist/2020.js";
import { parse as parseYaml } from "yaml";

export type Tier = "A" | "B";

export interface ModelSpec {
	model: string;
	effort: string;
	allowed_efforts: string[];
}

export interface FloorRule {
	id: string;
	min: Tier;
	path_globs?: string[];
	path_contains?: string[];
	python_imports?: string[];
}

export interface Policy {
	version: string;
	models: { id: string; A: ModelSpec; B: ModelSpec };
	engine_advice: { id: string; min_confidence: number };
	start: { id: string; model: Tier; routine_start?: { model: Tier; min_confidence: number } };
	floors: { trigger: "edit"; sticky: boolean; hold_edit_on_b: boolean; rules: FloorRule[] };
	cost_ceiling: {
		id: string;
		usd: number | null;
		median_a_task_multiplier: number;
		projection_window_calls: number;
		projection_min_calls: number;
		on_exceed: "step_down_to_B";
	};
	latency_guard: { id: string; min_b_calls: number; max_ratio_to_a_median: number };
	step_down: {
		id: string;
		clean_calls: number;
		requires_payback: boolean;
		expected_remaining_calls: { median_calls_per_task: number | null; default_median: number; minimum: number };
	};
	step_up: {
		id: string;
		signals_required: number;
		signals: {
			command_error: { excludes?: string[] };
			test_still_failing_after_fix_edit: Record<string, never>;
			same_region_edits: number;
			calls_without_progress: number;
		};
	};
	no_switch: { id: string; when: string; calls?: number; unless?: string }[];
	effort: { id: string; change_priced_as_switch: Record<Tier, boolean> };
	subtasks: { id: string; model: Tier; floors_apply: boolean };
	outside_loop: { id: string; model: "last" };
	off_switch: { id: string; pins: Tier };
}

export interface PriceTier {
	up_to_prompt_tokens: number | null;
	input: number;
	cache_read: number;
	cache_write: number;
	output: number;
}

export interface ModelPrices {
	tiers: PriceTier[];
	cache?: { min_prompt_tokens?: number; lifetime_s?: number; writes_billed?: boolean };
	/** Tokens this model counts for one token of model A's count (measured; see prices.yaml). */
	tokens_per_a_token?: number;
}

export interface Prices {
	version: number;
	models: Record<string, ModelPrices>;
}

function moduleDir(): string {
	try {
		return dirname(fileURLToPath(import.meta.url));
	} catch {
		return process.cwd();
	}
}

export const ROOT = process.env.ROUTED_HOME ?? resolve(moduleDir(), "../..");

const Ajv2020 = ((Ajv2020Module as unknown as { default?: unknown }).default ?? Ajv2020Module) as new (
	opts: object,
) => { compile(schema: object): ((data: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null } };

export function loadPolicy(
	path = process.env.ROUTED_POLICY ?? resolve(ROOT, "policy/policy.yaml"),
	schemaPath = resolve(ROOT, "policy/policy.schema.json"),
): Policy {
	const data = parseYaml(readFileSync(path, "utf8"));
	const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync(schemaPath, "utf8")));
	if (!validate(data)) {
		const problems = (validate.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message}`).join("; ");
		throw new Error(`Policy ${path} did not load: ${problems}`);
	}
	return data as Policy;
}

export function loadPrices(path = process.env.ROUTED_PRICES ?? resolve(ROOT, "prices/prices.yaml")): Prices {
	return parseYaml(readFileSync(path, "utf8")) as Prices;
}

/** "openrouter/openai/gpt-6.2-sol" -> provider "openrouter", id "openai/gpt-6.2-sol". */
export function splitModel(key: string): { provider: string; id: string } {
	const slash = key.indexOf("/");
	return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
}
