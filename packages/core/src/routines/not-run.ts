// Runs that didn't happen (spec §7; the owner, 2026-12-27: "missed gets skipped and when online bot gets a notification with routines that were skipped for whatever
// reasons and decides what to do himself"). A bot's routine whose run couldn't happen is skipped, never made up for, and its bot is told once it can work again: one
// notification in its conversation, with each routine once.
//
// * **Every reason stands in `WHY_NOT`,** and the engine's one door for a run that doesn't happen takes only those (`RoutineEngine.#notRun`): a new reason has its
//   words and is told like the rest by being written there.
// * **What is owed stands on disk** with the engine's state before anything else of the run is settled, and until the conversation has it, with what each was to do:
//   the bot can do it late without looking anything up. A one-time routine stays in the list as one that didn't run until then, and goes with it.
// * Nothing is owed for a routine that is paused or gone when the bot could be told, but for one MOSS paused itself, which is told with why.
import { timeWords } from "../clock/time-words";

/** Why a run didn't happen, as its bot reads it. */
export const WHY_NOT = {
  off: "MOSS wasn't running, or its environment was off",
  asleep: "its environment was asleep",
  internet: "there was no internet",
  bots: "all bots were paused",
  plan: "what your model runs on was used up",
  going: "its run before was still going",
  began: "it couldn't begin",
  often: "MOSS paused it",
  switch: "the person had turned off that you set routines on your own",
} as const;
export type WhyNot = keyof typeof WHY_NOT;

/** New messages a run was to have, counted, and where they stand: never what they say. */
export interface Came { messages: number; in: string }
const PLACES_MOST = 5;
/** One as a plugin or another environment gives it; undefined where it doesn't read. */
export function cameFrom(v: unknown): Came | undefined {
  const c = v as Partial<Came> | null | undefined;
  if (typeof c !== "object" || c === null || !Number.isInteger(c.messages) || c.messages! < 1 || typeof c.in !== "string" || c.in.trim() === "") return undefined;
  return { messages: Math.min(c.messages!, 100_000), in: c.in.replace(/\s+/g, " ").trim().slice(0, 100).toWellFormed() };
}
/** Added up by place; past the most places the latest stay. */
const together = (all: Came[]): Came[] => { const by = new Map<string, number>(); for (const c of all) by.set(c.in, (by.get(c.in) ?? 0) + c.messages); return [...by].slice(-PLACES_MOST).map(([place, messages]) => ({ messages, in: place })); };

export interface Owed {
  name: string;
  /** How many runs, the last one's time, and why, in the order they came. */
  runs: number;
  last: number;
  why: WhyNot[];
  /** The engine's own words with it: why it couldn't begin, or was paused. */
  said?: string;
  /** The new messages those runs were to have. */
  came?: Came[];
  /** What it was to do: its instructions, cut where they are long. */
  does: string;
  /** It was to run once: it is over when the bot was told. */
  once?: true;
}
/** By bot and routine. `telling`: on its way to the conversation, under an id of its own, so a stop in between tells it once. */
export interface OwedRuns {
  due: Record<string, Record<string, Owed>>;
  telling?: Record<string, { id: string; runs: Record<string, Owed> }>;
}

export const MOST_COUNTED = 1_000;
const SAID_MOST = 300, DOES_MOST = 600, ONCE_DOES_MOST = 2_000, TOLD_MOST = 30;

const cut = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most).toWellFormed()} [cut: ListRoutines shows the whole]`);

export function owe(to: OwedRuns, bot: string, id: string, o: { name: string; runs: number; last: number; why: WhyNot; does: string; said?: string; once?: true; came?: Came[] }): void {
  const of = (to.due[bot] ??= {}), had = of[id], came = together([...(had?.came ?? []), ...(o.came ?? [])]);
  of[id] = {
    name: o.name, runs: Math.min((had?.runs ?? 0) + o.runs, MOST_COUNTED), last: Math.max(had?.last ?? 0, o.last), why: [...new Set([...(had?.why ?? []), o.why])],
    ...(o.said === undefined ? had?.said === undefined ? {} : { said: had.said } : { said: o.said.slice(0, SAID_MOST) }), does: cut(o.does, o.once === true ? ONCE_DOES_MOST : DOES_MOST), ...(o.once === undefined ? {} : { once: o.once }), ...(came.length === 0 ? {} : { came }),
  };
}

/** What another environment says is owed for a routine it hands over; undefined where it doesn't read. */
export function owedFrom(v: unknown): Owed | undefined {
  const o = v as Partial<Owed> | null | undefined;
  if (typeof o !== "object" || o === null || typeof o.name !== "string" || typeof o.does !== "string" || !Number.isFinite(o.last) || !Number.isInteger(o.runs) || !Array.isArray(o.why)) return undefined;
  const why = o.why.filter((w): w is WhyNot => typeof w === "string" && Object.hasOwn(WHY_NOT, w));
  if (why.length === 0) return undefined;
  const came = Array.isArray(o.came) ? together(o.came.map(cameFrom).filter((c) => c !== undefined)) : [];
  return { name: o.name.slice(0, 200), runs: Math.max(0, Math.min(o.runs!, MOST_COUNTED)), last: o.last!, why, does: cut(o.does, ONCE_DOES_MOST), ...(typeof o.said === "string" ? { said: o.said.slice(0, SAID_MOST) } : {}), ...(o.once === true ? { once: true } : {}), ...(came.length === 0 ? {} : { came }) };
}

const runsOf = (o: Owed): string => (o.runs >= MOST_COUNTED ? `${MOST_COUNTED} runs or more` : o.runs === 1 ? "1 run" : `${o.runs} runs`);
const line = (id: string, o: Owed, zone?: string): string => [
  `- ${JSON.stringify(o.name)} (${id})`, ...(o.runs === 0 ? [] : [`${runsOf(o)}, ${o.runs === 1 ? "" : "the last "}at ${timeWords(o.last, zone)}`]),
  o.why.map((w) => WHY_NOT[w]).join("; ") + (o.said === undefined ? "" : ` (${o.said})`),
  ...(o.came === undefined ? [] : [`what came for it: ${o.came.map((c) => `${c.messages} new ${c.messages === 1 ? "message" : "messages"} in ${JSON.stringify(c.in)}`).join(", ")}; look there yourself if it matters`]),
  ...(o.why.includes("often") ? ["it runs again once you or the person start it (EditRoutine)"] : []), ...(o.once === undefined ? [] : ["it was to run once, and leaves your list now"]),
].join(" · ") + (o.why.includes("often") ? "" : `\n  It was to do this: ${JSON.stringify(o.does)}`);

/** Only the routines named in the notice can be retired when it reaches the conversation. */
export function notRunBatch(runs: Readonly<Record<string, Owed>>, zone?: string) {
  const all = Object.entries(runs).sort((a, b) => a[1].last - b[1].last);
  const sent = all.slice(-TOLD_MOST), rest = all.slice(0, -TOLD_MOST);
  const text = [
    "[Routines of yours didn't run when it was time. None of it is made up for by itself. Look at each and decide: do now what still matters, leave the rest, and write to the person only when there is something they should know.]",
    ...sent.map(([id, o]) => line(id, o, zone)), ...(rest.length ? [`(${rest.length} more will follow.)`] : []),
  ].join("\n");
  return { text, sent, rest };
}

export function notRunText(runs: Readonly<Record<string, Owed>>): string {
  return notRunBatch(runs).text;
}
