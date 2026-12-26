// What a routine's run that knows the conversation costs against one that doesn't, for the line its bot reads when it makes or changes one (2026-12-26).
//
// With a report the two cost the same: the conversation is read once, by the run or by the turn that takes its report, and the second reads it out of the cache.
// A run that brings nothing is where they part: as a copy it read the whole conversation for nothing, which costs next to nothing while the cache lives and
// several times a fresh run once it is gone. So it is said only of one that recurs more seldom than that, in a conversation long enough to matter.
import type { WhenSpec } from "./once";

/** Prices for a million tokens, as the catalog has them. */
export interface TokenPrices { input: number; output: number; cacheRead: number; cacheWrite?: number }
/** What a run without the conversation begins with: the bot's instructions, its tools and its memory. */
export const FRESH_TOKENS = 15_000;
/** An ordinary run: its steps, each of which reads everything before it again out of the cache, and what one adds and writes. */
const STEPS = 4, ADDS = 1_500, WRITES = 400;
/** From how many times the cost of a fresh run it is worth a word. */
export const WORTH_SAYING = 2;

/** From how much of its model's window on a conversation is shortened before it is copied: the runtime shortens by itself at 0.92, and a run needs room. */
export const COPY_FULL = 0.8;

/** How many times a fresh run a copy costs that finds the cache gone and brings nothing. */
export function quietCopyCost(chat: number, p: TokenPrices): number {
  const write = p.cacheWrite ?? p.input;
  const run = (tokens: number): number => {
    let cost = tokens * write + STEPS * WRITES * p.output;
    for (let n = 0; n < STEPS - 1; n++) cost += (tokens + n * ADDS) * p.cacheRead + ADDS * write;
    return cost;
  };
  return run(Math.max(chat, FRESH_TOKENS)) / run(FRESH_TOKENS);
}

/** How far apart a schedule's runs are at most often; undefined for one that runs once. */
export function everyMs(spec: WhenSpec): number | undefined {
  if (spec.kind === "once") return undefined;
  if (spec.kind === "interval") return spec.ms;
  // (By the hour or closer when it names no hour; else a day, which is seldom for every cache.)
  if (!spec.h.any) return 24 * 3_600_000 / Math.max(1, spec.h.values.size);
  return spec.m.any ? 60_000 : 3_600_000 / Math.max(1, spec.m.values.size);
}

export function copyCostLine(o: { chat: number; prices?: TokenPrices; lifeMs: number; spec: WhenSpec; ownModel: boolean }): string | undefined {
  const every = everyMs(o.spec);
  if (every === undefined || o.prices === undefined) return undefined;
  if (o.ownModel && every < o.lifeMs) return undefined;
  // (Kept for an hour, a write costs twice the input where writes have a price of their own.)
  const { input, cacheWrite = input } = o.prices, hour = o.lifeMs >= 3_600_000 && cacheWrite > input;
  const times = quietCopyCost(o.chat, hour ? { ...o.prices, cacheWrite: 2 * input } : o.prices);
  if (times < WORTH_SAYING) return undefined;
  return `Each run reads this conversation anew (about ${Math.round(o.chat / 1_000)},000 tokens now): a run that brings nothing costs about ${times.toFixed(times < 10 ? 1 : 0)} times one without it, one with a report about the same. If most will bring nothing, or it needs nothing said here, change \`chat\` to false.`;
}
