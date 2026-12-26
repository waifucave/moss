// What was said to a routine while its last run was still going (2026-12-26: a webhook isn't sent again). Each call that carries something waits, with
// its time; as the run ends one more begins with all of them, in order. A call of the clock carries nothing: a time that comes during a run is passed over.
import { timeWords } from "../clock/time-words";

/** The most calls that wait for one routine, and how much text they may hold together; past it the earliest go, and are counted. */
export const CALLS_MOST = 20;
export const CALLS_CHARS = 128 * 1024;

export interface WaitingCalls {
  calls: { at: number; from: string; text: string; /** A plugin's: it counts toward the hour's cap. */ plugin?: string }[];
  left?: number;
}

/** One more waits. */
export function withCall(had: WaitingCalls | undefined, call: WaitingCalls["calls"][number]): WaitingCalls {
  const calls = [...(had?.calls ?? []), call];
  let left = had?.left ?? 0, size = calls.reduce((n, c) => n + c.text.length, 0);
  while (calls.length > 1 && (calls.length > CALLS_MOST || size > CALLS_CHARS)) { size -= calls.shift()!.text.length; left++; }
  return { calls, ...(left === 0 ? {} : { left }) };
}

/** How many came together, the ones left out too. */
export const howMany = (w: WaitingCalls): number => w.calls.length + (w.left ?? 0);

/** What the one run is told. */
export function callsText(w: WaitingCalls): string {
  const left = w.left === undefined ? "" : ` ${w.left} earlier ${w.left === 1 ? "one was" : "ones were"} left out: only the latest ${w.calls.length} are kept.`;
  if (w.calls.length === 1 && w.left === undefined) return `[This came at ${timeWords(w.calls[0]!.at)}, while your last run was still going.]\n\n${w.calls[0]!.text}`;
  return [`[${howMany(w)} calls came while your last run was still going. Here they are in order, for this one run.${left}]`,
    ...w.calls.map((c, i) => `[${i + 1} of ${w.calls.length}, at ${timeWords(c.at)}]\n${c.text}`)].join("\n\n");
}
