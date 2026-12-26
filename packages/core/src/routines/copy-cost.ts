// What a routine's run that knows the conversation costs against one that doesn't, for the line its bot reads when it makes or changes one (2026-12-26).
//
// With a report the two cost the same: the conversation is read once, by the run or by the turn that takes its report, and the second reads it out of the cache.
// A run that brings nothing is where they part: as a copy it read the whole conversation for nothing, which costs next to nothing while the cache lives and
// several times a fresh run once it is gone. So it is said of one that recurs more seldom than that, in a conversation long enough to matter.
// In a very long one (`LONG_CHAT`) every step of a run costs, cache or not: that is said of any that recurs.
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

/** From how many tokens on a copy is dearer than a run without the conversation even with a report and the cache still there: its every step reads it all again. */
export const LONG_CHAT = 150_000;

/** A run that begins with so many tokens, written into the cache at `write` or (undefined) read out of it. */
function runCost(tokens: number, p: TokenPrices, write: number | undefined): number {
  const add = write ?? p.cacheWrite ?? p.input;
  let cost = tokens * (write ?? p.cacheRead) + STEPS * WRITES * p.output;
  for (let n = 0; n < STEPS - 1; n++) cost += (tokens + n * ADDS) * p.cacheRead + ADDS * add;
  return cost;
}
/** A run without the conversation is a session of its own, which asks for no longer life than the provider's default. */
const freshCost = (p: TokenPrices): number => runCost(FRESH_TOKENS, p, p.cacheWrite ?? p.input);

/** How many times a fresh run a copy costs that finds the cache gone and brings nothing. Where the conversation is kept for an hour, writing it costs twice the
 *  input (where writes have a price of their own at all). */
export function quietCopyCost(chat: number, p: TokenPrices, hour = false): number {
  const write = p.cacheWrite ?? p.input;
  return runCost(Math.max(chat, FRESH_TOKENS), p, hour && write > p.input ? 2 * p.input : write) / freshCost(p);
}
/** The same for one that finds the cache there and brings a report, with what the conversation's own turn on the report reads. */
export function warmReportCost(chat: number, p: TokenPrices): number {
  const turn = chat * p.cacheRead;
  return (runCost(chat, p, undefined) + turn) / (freshCost(p) + turn);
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
  const size = `about ${Math.round(o.chat / 1_000)},000 tokens now`, times = (n: number): string => n.toFixed(n < 10 ? 1 : 0);
  if (o.ownModel && every < o.lifeMs) {
    return o.chat < LONG_CHAT ? undefined
      : `This conversation is long (${size}), and every step of a run reads it again: even with a report a run costs about ${times(warmReportCost(o.chat, o.prices))} times one without it. If it needs nothing said here, change \`chat\` to false.`;
  }
  const quiet = quietCopyCost(o.chat, o.prices, o.lifeMs >= 3_600_000);
  if (quiet < WORTH_SAYING) return undefined;
  // (A report makes up for the reading only where the conversation's own turn then finds it read: on its own model.)
  return `Each run reads this conversation anew (${size}): a run that brings nothing costs about ${times(quiet)} times one without it, ${o.ownModel ? "one with a report about the same" : "and one with a report is dearer too, since your own model reads the conversation again for it"}. If most will bring nothing, or it needs nothing said here, change \`chat\` to false.`;
}
