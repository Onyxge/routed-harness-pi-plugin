/**
 * Switch economics (R3): what the next call costs if we stay on the current model or switch,
 * and whether a switch pays back over the calls expected to remain.
 *
 * Each model keeps its own cache (measured 7 Dec: back on Sol after a Haiku call, Sol read its
 * cached prefix and wrote only the new tokens), so the cache state is tracked per model.
 * Sizes are counted in each model's own tokens: the same conversation is ~2.2x the tokens on
 * Haiku as on Sol (prices.yaml tokens_per_a_token).
 */
import type { ModelPrices, PriceTier, Prices } from "./config.ts";
import { type Call, promptTokens, type Usage } from "./conversation.ts";

export function tierFor(mp: ModelPrices, prompt: number): PriceTier {
	return mp.tiers.find((t) => t.up_to_prompt_tokens === null || prompt <= t.up_to_prompt_tokens) ?? mp.tiers[mp.tiers.length - 1];
}

/** Cost in USD of a reported usage, at the price-table tier its prompt size falls in. */
export function usageCost(mp: ModelPrices, u: Usage): number {
	const t = tierFor(mp, promptTokens(u));
	return ((u.input ?? 0) * t.input + (u.cacheRead ?? 0) * t.cache_read + (u.cacheWrite ?? 0) * t.cache_write + (u.output ?? 0) * t.output) / 1e6;
}

export function ratio(prices: Prices, modelKey: string): number {
	return prices.models[modelKey]?.tokens_per_a_token ?? 1;
}

export interface CacheState {
	cachedTokens: number; // this model's tokens, from its latest call
	at: number; // ms timestamp of that call
	warm: boolean;
}

type CacheObservation = Pick<Call, "modelKey" | "usage" | "timestamp">;

export function cacheByModel(calls: CacheObservation[], prices: Prices, now: number, compactedAt: number | null): Record<string, CacheState> {
	const out: Record<string, CacheState> = {};
	for (const call of calls) {
		if (out[call.modelKey]?.at > call.timestamp) continue;
		const mp = prices.models[call.modelKey];
		const cached = (call.usage.cacheRead ?? 0) + (call.usage.cacheWrite ?? 0);
		const lifetime = (mp?.cache?.lifetime_s ?? 300) * 1000;
		const warm = now - call.timestamp < lifetime && (compactedAt === null || call.timestamp > compactedAt) && cached > 0;
		out[call.modelKey] = { cachedTokens: cached, at: call.timestamp, warm };
	}
	return out;
}

/** Size of the next prompt in `modelKey`'s tokens: the last prompt, its reply, and new text since. */
export function nextPromptTokens(calls: Call[], prices: Prices, modelKey: string, newTextTokens: number): number {
	const last = calls.at(-1);
	if (!last) return Math.round(newTextTokens * ratio(prices, modelKey));
	const lastInA = (promptTokens(last.usage) + (last.usage.output ?? 0)) / ratio(prices, last.modelKey);
	return Math.round((lastInA + newTextTokens) * ratio(prices, modelKey));
}

export interface CallCost {
	usd: number;
	read: number;
	write: number;
	output: number;
}

/** Cost of one call on a model, given the prompt size and how much of it that model has cached. */
export function nextCallCost(mp: ModelPrices, prompt: number, cached: number, outTokens: number): CallCost {
	const t = tierFor(mp, prompt);
	const minimum = mp.cache?.min_prompt_tokens ?? 0;
	if (prompt < minimum) {
		return { usd: (prompt * t.input + outTokens * t.output) / 1e6, read: 0, write: 0, output: outTokens };
	}
	const read = Math.min(cached, prompt);
	const write = prompt - read;
	const writePrice = mp.cache?.writes_billed === false ? t.input : t.cache_write;
	return { usd: (read * t.cache_read + write * writePrice + outTokens * t.output) / 1e6, read, write, output: outTokens };
}

export interface SwitchEstimate {
	current: string;
	target: string;
	promptTokens: { current: number; target: number };
	cachedTokens: { current: number; target: number };
	stay: CallCost;
	switch: CallCost;
	premium: number; // extra cost of the first call after switching (USD; negative = cheaper)
	savingPerCall: number; // later calls: current minus target (USD)
	remainingCalls: number;
	stayTotal: number;
	switchTotal: number;
	pays: boolean;
}

export function stayVsSwitch(args: {
	calls: Call[];
	prices: Prices;
	current: string;
	target: string;
	newTextTokens: number;
	remainingCalls: number;
	now: number;
	compactedAt: number | null;
	targetCacheReset?: boolean;
	cacheWarming?: CacheObservation[];
}): SwitchEstimate {
	const { calls, prices, current, target, newTextTokens, remainingCalls, now, compactedAt } = args;
	const cache = cacheByModel([...calls, ...(args.cacheWarming ?? [])], prices, now, compactedAt);
	const recent = calls.slice(-5);
	const avgOut = recent.length ? recent.reduce((s, c) => s + (c.usage.output ?? 0), 0) / recent.length : 300;
	const growthInA = recent.length > 1
		? Math.max(0, (promptTokens(recent.at(-1)!.usage) / ratio(prices, recent.at(-1)!.modelKey)
			- promptTokens(recent[0].usage) / ratio(prices, recent[0].modelKey)) / (recent.length - 1))
		: newTextTokens;

	const sizeCur = nextPromptTokens(calls, prices, current, newTextTokens);
	const sizeTgt = nextPromptTokens(calls, prices, target, newTextTokens);
	const cachedCur = cache[current]?.warm ? cache[current].cachedTokens : 0;
	const cachedTgt = !args.targetCacheReset && cache[target]?.warm ? cache[target].cachedTokens : 0;
	const mpCur = prices.models[current];
	const mpTgt = prices.models[target];
	const stay = nextCallCost(mpCur, sizeCur, cachedCur, avgOut);
	const sw = nextCallCost(mpTgt, sizeTgt, cachedTgt, avgOut);
	// After the first call, each model reads the conversation from its cache and writes only what is new.
	const steadyCur = nextCallCost(mpCur, sizeCur, sizeCur - growthInA * ratio(prices, current), avgOut).usd;
	const steadyTgt = nextCallCost(mpTgt, sizeTgt, sizeTgt - growthInA * ratio(prices, target), avgOut).usd;
	const r = Math.max(1, remainingCalls);
	const stayTotal = stay.usd + (r - 1) * steadyCur;
	const switchTotal = sw.usd + (r - 1) * steadyTgt;
	return {
		current,
		target,
		promptTokens: { current: sizeCur, target: sizeTgt },
		cachedTokens: { current: cachedCur, target: cachedTgt },
		stay,
		switch: sw,
		premium: sw.usd - stay.usd,
		savingPerCall: steadyCur - steadyTgt,
		remainingCalls: r,
		stayTotal,
		switchTotal,
		pays: switchTotal < stayTotal,
	};
}
