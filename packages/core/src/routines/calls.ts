// What was said to a routine while its last run was still going (2026-12-26: a webhook isn't sent again). Each call that carries something waits, with
// its time; as the run ends one more begins with all of them, in order. A call of the clock carries nothing: a time that comes during a run is passed over.
import { timeWords } from "../clock/time-words";
import type { Came } from "./not-run";

/** The most calls that wait for one routine, and how much text they may hold together; past it the earliest go, and are counted. */
export const CALLS_MOST = 20;
export const CALLS_CHARS = 128 * 1024;

export interface WaitingCalls {
  calls: { at: number; from: string; text: string; /** A plugin's: it counts toward the hour's cap. */ plugin?: string; /** The new messages it has. */ came?: Came }[];
  left?: number;
}

/** One more waits. */
export function withCall(had: WaitingCalls | undefined, call: WaitingCalls["calls"][number]): WaitingCalls {
  const calls = [...(had?.calls ?? []), call];
  let left = had?.left ?? 0, size = calls.reduce((n, c) => n + c.text.length, 0);
  while (calls.length > 1 && (calls.length > CALLS_MOST || size > CALLS_CHARS)) { size -= calls.shift()!.text.length; left++; }
  return { calls, ...(left === 0 ? {} : { left }) };
}

/** All of `more` wait too, after what waits. */
export const withCalls = (had: WaitingCalls | undefined, more: WaitingCalls): WaitingCalls => {
  const all = more.calls.reduce(withCall, had ?? { calls: [] }), left = (all.left ?? 0) + (more.left ?? 0);
  return { calls: all.calls, ...(left === 0 ? {} : { left }) };
};

/** How many came together, the ones left out too. */
export const howMany = (w: WaitingCalls): number => w.calls.length + (w.left ?? 0);

const leftOut = (w: WaitingCalls): string => (w.left === undefined ? "" : ` ${w.left} earlier ${w.left === 1 ? "one was" : "ones were"} left out: only the latest ${w.calls.length} are kept.`);
const nth = (w: WaitingCalls, i: number): string => `[${i + 1} of ${w.calls.length}, at ${timeWords(w.calls[i]!.at)}]\n`;

/** What the one run is told. */
export function callsText(w: WaitingCalls): string {
  if (w.calls.length === 1 && w.left === undefined) return `[This came at ${timeWords(w.calls[0]!.at)}, while your last run was still going.]\n\n${w.calls[0]!.text}`;
  return [`[${howMany(w)} calls came while your last run was still going. Here they are in order, for this one run.${leftOut(w)}]`,
    ...w.calls.map((c, i) => `${nth(w, i)}${c.text}`)].join("\n\n");
}

/** Where what started a routine stands in its entry in the bot's conversation (`TurnInput`'s `brought`). */
export interface Brought { calls: { at: number; start: number; end: number }[]; left?: number }

/** The one entry of a routine that runs in its bot's conversation: what it is to do, then all that came for it while it waited. */
export function entryText(head: string, w: WaitingCalls): { text: string; brought: Brought } {
  const one = w.calls.length === 1 && w.left === undefined, calls: Brought["calls"] = [];
  let text = one ? head : `${head}\n\n[This came ${howMany(w)} times while it waited for you. Here is all of it in order, to be looked at together.${leftOut(w)}]`;
  w.calls.forEach((c, i) => {
    text += `\n\n${one ? "" : nth(w, i)}`;
    calls.push({ at: c.at, start: text.length, end: text.length + c.text.length });
    text += c.text;
  });
  return { text, brought: { calls, ...(w.left === undefined ? {} : { left: w.left }) } };
}
/** What an entry that waits holds already; undefined for one the clock began. */
export const heldIn = (e: { text: string; brought?: Brought }): WaitingCalls | undefined =>
  e.brought === undefined ? undefined : { calls: e.brought.calls.map((c) => ({ at: c.at, from: "", text: e.text.slice(c.start, c.end) })), ...(e.brought.left === undefined ? {} : { left: e.brought.left }) };
