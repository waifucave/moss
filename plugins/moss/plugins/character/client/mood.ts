// What the figure does as sessions work (spec revision 19, G7: the avatar plugin follows sessions through the activity
// feed, `activity.read.sessions`, and bots only when it asks, `activity.read.bots`). The feed carries states and names,
// never words. The figure plays the expression a state calls for when its model has one by any of the usual names, and
// its pace: calm at rest, lively while something works.
import { cleanFigureName, type FigureCue, type FigureNames } from "./figure-cues";

/** The feed's states (the engine's `ACTIVITY_STATES`). */
export type State = "idle" | "listening" | "thinking" | "working" | "asking" | "stuck" | "done" | "asleep";
/** One subject's activity as the feed gives it (`activity.list`, `activity.watch`). */
export interface ActivityView {
  subject: { kind: "sessions" | "bots"; id: string; bot?: string };
  state: State;
  name?: string;
  tool?: string;
  since: number;
  /** A bot that was removed. */
  gone?: true;
  /** How many turns were seen to end (`merge`): two ends in a row are both `done` where what lay between was too short to be drawn. */
  ends?: number;
}

/** The expression names each state looks for in the model, in order. */
export const STATE_EXPRESSIONS: Readonly<Record<State, readonly string[]>> = {
  idle: ["neutral", "normal", "default", "relaxed", "calm"],
  listening: ["listening", "curious", "neutral"],
  thinking: ["thinking", "think", "curious", "focused"],
  working: ["focused", "working", "serious", "determined"],
  asking: ["asking", "surprised", "curious", "question"],
  stuck: ["sad", "worried", "troubled", "confused"],
  done: ["happy", "joy", "smile", "glad", "smiling", "laughing"],
  asleep: ["sleepy", "sleep", "neutral", "relaxed"],
};

/** The gesture each state plays once when its model has a motion by that name: a pack names it on purpose, so nothing else moves by a state. */
export const STATE_MOTIONS: Readonly<Record<State, readonly string[]>> = {
  idle: [], listening: ["listening"], thinking: ["thinking"], working: ["working"], asking: ["asking"], stuck: ["stuck"], done: ["done"], asleep: ["asleep"],
};

const CALM: ReadonlySet<State> = new Set(["idle", "asleep", "done", "listening"]);

/** What a pack says of a state: the expression it wears then, and the movements that go with it, by its model's own names. */
export type PackStates = Readonly<Partial<Record<State, { readonly expression?: string; readonly motions?: readonly string[] }>>>;

/** A pack's `states` as they may be used: known states, plain names. */
export function cleanPackStates(raw: unknown): PackStates | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Partial<Record<State, { expression?: string; motions?: string[] }>> = {};
  for (const state of Object.keys(STATE_EXPRESSIONS) as State[]) {
    const v = (raw as Record<string, unknown>)[state] as { expression?: unknown; motions?: unknown } | null | undefined;
    if (v === null || v === undefined || typeof v !== "object") continue;
    const expression = cleanFigureName(v.expression), motions = Array.isArray(v.motions) ? v.motions.slice(0, 16).flatMap((m) => cleanFigureName(m) ?? []) : [];
    if (expression !== undefined || motions.length > 0) out[state] = { ...(expression !== undefined ? { expression } : {}), ...(motions.length > 0 ? { motions } : {}) };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const named = (have: readonly string[], want: string): string | undefined => have.find((n) => n.toLowerCase() === want.toLowerCase());
const wordsOf = (name: string): string[] => name.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u);

/** The expression a state wears: the one its pack names, else the first of the usual names it has, whole or among a name's words ("warm-smile"). */
export function expressionOf(state: State, names: FigureNames | undefined, states?: PackStates): string | undefined {
  const have = names?.expressions ?? [], said = states?.[state]?.expression, usual = STATE_EXPRESSIONS[state];
  const first = (find: (want: string) => string | undefined): string | undefined => { for (const want of usual) { const hit = find(want); if (hit !== undefined) return hit; } return undefined; };
  return (said === undefined ? undefined : named(have, said)) ?? first((want) => named(have, want) ?? have.find((n) => wordsOf(n).includes(want)));
}

/** One of the movements that go with a state: those its pack names, one of them by chance; else one named for the state itself. At rest there is none
 *  at once (`restingMotion`). */
function motionOf(state: State, names: FigureNames | undefined, states: PackStates | undefined, chance: () => number): string | undefined {
  if (state === "idle") return undefined;
  const have = names?.motions ?? [], said = (states?.[state]?.motions ?? []).flatMap((m) => named(have, m) ?? []);
  return said.length > 0 ? said[Math.floor(chance() * said.length) % said.length] : STATE_MOTIONS[state].flatMap((want) => named(have, want) ?? [])[0];
}

/** A small movement for a figure at rest, where its pack names some for that. */
export function restingMotion(names: FigureNames | undefined, states: PackStates | undefined, chance: () => number = Math.random): string | undefined {
  const said = (states?.idle?.motions ?? []).flatMap((m) => named(names?.motions ?? [], m) ?? []);
  return said.length === 0 ? undefined : said[Math.floor(chance() * said.length) % said.length];
}
/** How long a figure at rest stays as it is between two of them: the least, and what chance adds. */
export const RESTING_MS = 40_000, RESTING_MORE_MS = 60_000;

/** How long an expression the bot chose stands before the figure goes back to its state's own. */
export const HOLD_MS = 9_000;

/** The cues a state asks of the figure, by what its model has and its pack says: an expression, a movement that goes with the state, and the pace. */
export function cuesFor(state: State, names: FigureNames | undefined, canPace: boolean, states?: PackStates, chance: () => number = Math.random): FigureCue[] {
  const out: FigureCue[] = [];
  const expression = expressionOf(state, names, states), motion = motionOf(state, names, states, chance);
  if (expression !== undefined) out.push({ type: "expression", name: expression });
  if (motion !== undefined) out.push({ type: "motion", name: motion });
  if (canPace) out.push({ type: "pace", calm: CALM.has(state) });
  return out;
}

/** The activity the figure follows now: the one session it is shown beside, else the most recent change among what it
 *  reads (sessions, and bots when it follows them). */
export function followed(all: readonly ActivityView[], session: string | undefined): ActivityView | undefined {
  if (session !== undefined) return all.find((a) => a.subject.kind === "sessions" && a.subject.id === session);
  let best: ActivityView | undefined;
  for (const a of all) if (best === undefined || a.since > best.since) best = a;
  return best;
}

/** The feed as it changes: one view per subject, the newest kept. */
export function merge(all: readonly ActivityView[], next: ActivityView): ActivityView[] {
  const key = (a: ActivityView) => `${a.subject.kind}\u0000${a.subject.id}`;
  if (next.gone === true) return all.filter((a) => key(a) !== key(next));
  const old = all.find((a) => key(a) === key(next));
  const ends = (old?.ends ?? 0) + (next.state === "done" && old?.state !== "done" ? 1 : 0);
  return [...all.filter((a) => key(a) !== key(next)), ends > 0 ? { ...next, ends } : next].slice(-256);
}
