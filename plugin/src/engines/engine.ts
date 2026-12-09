/**
 * The engine interface (R2). An engine only advises: it suggests a model tier, an effort and a
 * confidence. The policy (src/policy.ts) decides, and its floors are applied last.
 * Engines are chosen by configuration only (ROUTED_ENGINE); swapping one changes no policy code.
 */
import type { Tier } from "../config.ts";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";

export interface Features {
	callsSoFar: number;
	current: Tier | null;
	cleanStreak: number;
	lastCallFailed: boolean;
	editsSoFar: number;
	activeSignals: string[];
	promptTokens: number;
}

export interface Advice {
	tier: Tier;
	effort?: string;
	confidence: number; // 0..1
	reason: string;
}

export interface Engine {
	name: string;
	suggest(features: Features, probe?: (input: ClassifierContext) => Promise<ClassifierResult>): Advice | Promise<Advice>;
}
