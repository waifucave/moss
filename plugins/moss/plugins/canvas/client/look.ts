// How a session reads on the canvas: how it moves (the protocol's `sessionMotion`, mirrored here so the client bundle
// carries no protocol code; test/look.test.ts holds the two equal for every status), its agent's colour, a model's label
// and the one status line. Pure.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { END_LABEL, turnRunning } from "@waifucave/moss-plugin-sdk/session-words";
import { S } from "./strings";

/** How a block moves (spec §9.5: running wins over waiting). */
export type Motion = "running" | "waiting" | "still" | "ended";

/** `sessionMotion` (protocol `session-graph.ts`): running while a turn runs, else waiting while something will wake it,
 *  else still; stopped and failed are ended. */
export function motionOf(view: { status: string; waiting?: { tasks: number; children: number; app?: string } | undefined }): Motion {
  if (view.status === "stopped" || view.status === "failed") return "ended";
  if (view.status === "starting" || view.status === "prompting" || view.status === "cancelling") return "running";
  const w = view.waiting;
  return w !== undefined && (w.tasks + w.children > 0 || w.app !== undefined) ? "waiting" : "still";
}

/** The stronger of two motions, for a bot whose sessions move apart: running, then waiting, then still. */
export function strongest(a: Motion, b: Motion): Motion {
  const rank: Record<Motion, number> = { running: 3, waiting: 2, still: 1, ended: 0 };
  return rank[a] >= rank[b] ? a : b;
}

/** MOSS's own coral: a bot's colour (its face's, when its record names none) and the lines that leave a bot. Data, like
 *  each agent's colour, never a theme colour: it reaches the page as the block's `--brand`. */
export const MOSS_CORAL = "#F0694C";
/** MOSS's own coding agent's colour when its record names none: the gold of MOSS Code's Shards mark (the owner,
 *  2026-11-21: "moss coding agent give it the coding icon"; coral is for bots only). */
export const MOSS_CODE_GOLD = "#E5A72E";
/** MOSS's own coding agent's backend id. */
export const MOSS_CODE = "moss-code";

/** A backend's look as `agent.backends` serves it. */
export interface BackendLook {
  id: string;
  name: string;
  color?: string;
  color2?: string;
  icon?: { mediaType: "image/png" | "image/svg+xml"; data: string; at: number };
  /** The same mark for a dark theme, where the backend has one (MOSS's own agent's Shards mark). */
  iconDark?: { mediaType: "image/png" | "image/svg+xml"; data: string; at: number };
}

/** An agent's colour(s): its icon's real colour from its backend (`color`, and `color2` for a two-colour mark), at full
 *  hue; MOSS's coral for MOSS's own agent when its record names none. None for a black-and-white brand: the canvas then
 *  draws its mark and everything that moves in the theme's text colour (never a grey of our own). */
export function brandOf(backend: string | undefined, look: BackendLook | undefined): { brand?: string; brand2?: string } {
  if (look?.color !== undefined) return { brand: look.color, ...(look.color2 !== undefined ? { brand2: look.color2 } : {}) };
  return backend === MOSS_CODE ? { brand: MOSS_CODE_GOLD } : {};
}

/** Whether a shipped icon is a one-colour glyph drawn in `currentColor` (an SVG that says so): the canvas then fills its
 *  shape with the agent's colour, or the theme's text colour, as an image mask (never markup in the page). */
export function isGlyph(icon: BackendLook["icon"]): boolean {
  if (icon === undefined || icon.mediaType !== "image/svg+xml") return false;
  try {
    return atob(icon.data).includes("currentColor");
  } catch {
    return false;
  }
}

/** A bot's state as its face shows it (the activity feed's `ActivityState`). */
export type BotState = "idle" | "listening" | "thinking" | "working" | "asking" | "stuck" | "done" | "asleep";

/** A model id as a person reads it: `anthropic/claude-opus-5-5` → `Claude Opus 5.5`. The provider goes, words are
 *  capitalised and a run of single digits joins with dots. A name the catalog gives wins over this (`agent.options`). */
export function modelLabel(model: string | undefined): string | undefined {
  if (model === undefined || model === "") return undefined;
  const bare = model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
  const words = bare.split(/[-_\s]+/).filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    if (/^\d$/.test(w) && prev !== undefined && /\d$/.test(prev)) out[out.length - 1] = `${prev}.${w}`;
    else out.push(UPPER.has(w.toLowerCase()) ? w.toUpperCase() : /^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w);
  }
  return out.join(" ");
}

/** Words a model's name spells in capitals. */
const UPPER = new Set(["gpt", "glm", "ai"]);

/** `agent · model · effort`, each part only when known. */
export function metaLine(parts: readonly (string | undefined)[]): string {
  return parts.filter((p): p is string => p !== undefined && p !== "").join(" · ");
}

/** How a session that ended reads: the same words the conversation's agent report and the sidebar use. Only the engine's
 *  own failure kinds name a cause; a stop is "Stopped"; anything else ended reads "Ended". */
const END_WORDS = { stopped: END_LABEL.stopped, stalled: END_LABEL.stalled, "sign-in": END_LABEL["sign-in"], crashed: END_LABEL.crashed, failed: END_LABEL.failed } as const;
function endLabel(view: Pick<SessionView, "status" | "failure">): string {
  if (view.failure === "sign-in" || view.failure === "crashed" || view.failure === "stalled") return END_WORDS[view.failure];
  if (view.failure === "error" || view.status === "failed") return END_WORDS.failed;
  return view.status === "stopped" ? END_WORDS.stopped : S.ended;
}

/** Whether a session waits for the person: a card or a question of its is open. Its turn still counts as running then, and this comes before it. */
export const waitsForPerson = (view: Pick<SessionView, "needsYou">): boolean => view.needsYou !== undefined && view.needsYou.cards + view.needsYou.questions > 0;

/** The one status line a block shows: its motion, what it waits on, its running subagents, a card waiting. */
export function statusLine(view: Pick<SessionView, "status" | "waiting" | "needsYou" | "failure" | "subagents">): string {
  if (waitsForPerson(view)) return S.needsYou;
  // The engine keeps a coding or agent session `idle` after a failed turn, the cause in `failure`: the sidebar names it
  // before anything else (`agentStatus`), so the canvas does too, unless a turn runs (the engine keeps the failure until one
  // ends well, so it is no news while the next turn runs).
  if (!turnRunning(view.status) && (view.failure === "sign-in" || view.failure === "crashed" || view.failure === "stalled")) return END_WORDS[view.failure];
  const motion = motionOf(view);
  if (motion === "ended") return endLabel(view);
  if (motion === "running") {
    const subs = (view.subagents ?? []).filter((s) => s.state === "running").length;
    return subs > 0 ? `${S.running} · ${S.subagents(subs)}` : view.status === "starting" ? S.starting : S.running;
  }
  if (motion === "waiting") {
    const w = view.waiting!;
    const parts = [w.tasks > 0 ? S.jobs(w.tasks) : undefined, w.children > 0 ? S.children(w.children) : undefined, w.app !== undefined ? S.untilYouStop(w.app) : undefined];
    return `${S.waiting} · ${parts.filter(Boolean).join(", ")}`;
  }
  return view.failure !== undefined ? S.lastTurnFailed : S.idle;
}
