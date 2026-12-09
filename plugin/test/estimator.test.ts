import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelPrices } from "../src/config.ts";
import { loadPrices } from "../src/config.ts";
import { callsOf } from "../src/conversation.ts";
import { cacheByModel, nextCallCost, stayVsSwitch, usageCost } from "../src/estimator.ts";
import { HAIKU, modelCall, SOL } from "./helpers.ts";

const prices = loadPrices();

test("the brief's example: staying costs 3,000, switching costs 15,000 (frontier-price token units)", () => {
	// Frontier input price normalised to 1; cache read 0.05, cache write 1.25; the cheap model is 1/5 the price.
	const frontier: ModelPrices = { tiers: [{ up_to_prompt_tokens: null, input: 1, cache_read: 0.05, cache_write: 1.25, output: 0 }] };
	const cheap: ModelPrices = { tiers: [{ up_to_prompt_tokens: null, input: 0.2, cache_read: 0.01, cache_write: 0.25, output: 0 }] };
	const stay = nextCallCost(frontier, 60_000, 60_000, 0).usd * 1e6;
	const sw = nextCallCost(cheap, 60_000, 0, 0).usd * 1e6;
	assert.equal(Math.round(stay), 3_000);
	assert.equal(Math.round(sw), 15_000);
});

test("usage is priced exactly as OpenRouter billed it (run (b), first call: $0.0033485)", () => {
	const cost = usageCost(prices.models[SOL], { input: 3, cacheRead: 0, cacheWrite: 1137, output: 50 });
	assert.ok(Math.abs(cost - 0.0033485) < 1e-9);
});

test("Haiku's prices jump for prompts over 100,000 tokens", () => {
	const low = usageCost(prices.models[HAIKU], { cacheRead: 100_000, output: 0 });
	const high = usageCost(prices.models[HAIKU], { cacheRead: 100_001, output: 0 });
	assert.ok(high / low > 4.9);
});

test("each model keeps its own cache across a switch, until it expires or Pi compacts", () => {
	const t0 = 1_000_000;
	const calls = callsOf([
		...modelCall(SOL, { input: 3, cacheWrite: 1095, output: 25 }, [], t0),
		...modelCall(HAIKU, { input: 2, cacheWrite: 2445, output: 73 }, [], t0 + 5_000),
	]);
	const soon = cacheByModel(calls, prices, t0 + 60_000, null);
	assert.equal(soon[SOL].warm, true); // Sol keeps its cache for at least 30 minutes
	assert.equal(soon[SOL].cachedTokens, 1095);
	const later = cacheByModel(calls, prices, t0 + 10 * 60_000, null);
	assert.equal(later[HAIKU].warm, false); // Haiku's 5-minute cache has expired
	assert.equal(later[SOL].warm, true);
	const compacted = cacheByModel(calls, prices, t0 + 60_000, t0 + 30_000);
	assert.equal(compacted[SOL].warm, false);
	assert.equal(compacted[HAIKU].warm, false);
});

test("stepping down from Sol to Haiku pays back on cheaper output and cache writes", () => {
	const t0 = Date.now() - 10_000;
	const calls = callsOf([
		...modelCall(SOL, { input: 3, cacheWrite: 1200, output: 300 }, [], t0),
		...modelCall(SOL, { input: 3, cacheRead: 1200, cacheWrite: 400, output: 300 }, [], t0 + 4_000),
	]);
	const e = stayVsSwitch({ calls, prices, current: SOL, target: HAIKU, newTextTokens: 200, remainingCalls: 15, now: t0 + 8_000, compactedAt: null });
	assert.ok(e.savingPerCall > 0);
	assert.equal(e.pays, true);
	assert.ok(e.promptTokens.target > e.promptTokens.current); // Haiku counts more tokens
});

test("saved cache warming extends freshness; a cold effort change still prices a rewrite", () => {
	const now = Date.now();
	const calls = callsOf(modelCall(SOL, { cacheWrite: 5_000, output: 100 }, [], now - 1_900_000));
	const cacheWarming = [{ modelKey: SOL, timestamp: now - 100, usage: { cacheRead: 5_000 } }];
	const args = {
		calls, prices, current: SOL, target: SOL, newTextTokens: 200, remainingCalls: 1,
		now, compactedAt: null, cacheWarming,
	};
	assert.equal(stayVsSwitch(args).cachedTokens.target, 5_000);
	const change = stayVsSwitch({ ...args, targetCacheReset: true });
	assert.equal(change.cachedTokens.target, 0);
	assert.ok(change.switch.usd > change.stay.usd);
	assert.equal(stayVsSwitch({ ...args, compactedAt: now - 50 }).cachedTokens.current, 0);
});
