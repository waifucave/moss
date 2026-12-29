// The avatar plugin's own tools (its `figure` MCP server, served by its host half): any bot or session may call them,
// under the ordinary tool setting (on demand by default; from the start for a bot that has a character, `preloadWith`) and
// permission: their only effect is this plugin's own display, so they are listed as `contained` (`figure_status` as
// `readOnly`), and a smile raises no card where harmless calls run at once. Each moves only the figure this plugin shows. The host half hands each call to
// the figures its components draw (`ui.send`, which says whose call it is) and gives back the first answer:
//   * a name the loaded model lacks is refused with some names it has ("the model has no expression X; it has: …");
//   * no figure takes the call (none is shown for that session, or a bot calls while the figure doesn't follow bots):
//     the caller is told so, plainly, and nothing moved.

import type { Abilities } from "../shared/none";

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: false; openWorldHint: false };
}

const tool = (name: string, title: string, description: string, inputSchema: Record<string, unknown>, readOnly = false): ToolDef => ({
  name, title, description, inputSchema, annotations: { title, readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
});
const str = (description: string, max = 64) => ({ type: "string", minLength: 1, maxLength: max, description });
const NAMES = "Its names are in what you were told of your character, or from figure_status.";

export const FIGURE_TOOLS: readonly ToolDef[] = [
  tool("set_expression", "Change the avatar's expression", `Show an expression on the avatar: your own face, when you have a character. Use it when what you say has a feeling in it. ${NAMES}`,
    { type: "object", properties: { name: str("The expression's name.") }, required: ["name"], additionalProperties: false }),
  tool("play_motion", "Play an avatar motion", `Play a motion of the avatar: a gesture of your own, when you have a character. ${NAMES}`,
    { type: "object", properties: { name: str("The motion's name.") }, required: ["name"], additionalProperties: false }),
  tool("toggle_outfit", "Change the avatar's outfit", `Turn an avatar outfit part on or off. ${NAMES}`,
    { type: "object", properties: { part: str("The part's name."), on: { type: "boolean" } }, required: ["part", "on"], additionalProperties: false }),
  tool("figure_status", "Check the avatar", "List the avatar’s expressions, motions and outfit parts with their on/off states.",
    { type: "object", properties: {}, additionalProperties: false }, true),
];


/** What no figure taking the call means, said to the caller. */
export const NO_FIGURE = "Nothing moved: no avatar that is yours to move is on show right now. A bot's own character is seen in its chat in MOSS and, where \"On the screen\" is on, on the screen. The avatar in MOSS Code is seen beside a coding session and on the screen.";

/** What a bot that has a character is told of it. */
export function bodyNote(can: Abilities | undefined): string {
  return [
    "MOSS shows you to the person as a character, in this chat and, where that is on, on their screen. It is your own body. By itself it follows what you do: listening, thinking, working, asking, done.",
    "Its face is yours to use: when a message has a feeling in it, warm, amused, proud, sorry, surprised, call set_expression with the one that fits just before you write it, and play_motion for a gesture. The person sees it, so there is no need to describe it.",
    can === undefined ? "figure_status lists what it can do." : [`Expressions: ${list(can.expressions)}.`, `Motions: ${list(can.motions)}.`, ...(can.parts.length > 0 ? [`Parts you can take off or put on with toggle_outfit: ${list(can.parts)}.`] : [])].join("\n"),
  ].join("\n");
}

/** A figure's answer (`FigureCueResult`, or the status with the catalogue). */
type Answer = { ok: true; catalogue?: { renderer?: string; expressions?: string[]; motions?: string[]; outfits?: { name: string; on: boolean }[] } | null } | { ok: false; reason?: string; message?: string };

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const field = (args: unknown, k: string): unknown => (args !== null && typeof args === "object" ? (args as Record<string, unknown>)[k] : undefined);
const list = (xs: readonly string[] | undefined) => (xs === undefined || xs.length === 0 ? "none" : xs.join(", "));

/** Runs one tool: `ask` hands the request to the figures and resolves with the first answer, or undefined if none took it. */
export async function runFigureTool(name: string, args: unknown, ask: (request: { cue?: unknown; status?: true }) => Promise<Answer | undefined>): Promise<ToolResult> {
  const s = (k: string) => (typeof field(args, k) === "string" ? (field(args, k) as string) : "");
  let request: { cue?: unknown; status?: true };
  switch (name) {
    case "set_expression": request = { cue: { type: "expression", name: s("name") } }; break;
    case "play_motion": request = { cue: { type: "motion", name: s("name") } }; break;
    case "toggle_outfit": {
      const on = field(args, "on");
      if (!s("part").trim() || typeof on !== "boolean") return text("Give an outfit part and set on to true or false.", true);
      request = { cue: { type: "outfit", part: s("part"), on } };
      break;
    }
    case "figure_status": request = { status: true }; break;
    default: return text(`unknown tool ${name.slice(0, 64)}`, true);
  }
  const answer = await ask(request);
  if (answer === undefined) return text(NO_FIGURE, true);
  if (!answer.ok) return text(answer.message ?? "the avatar couldn't do that", true);
  if (name === "figure_status") {
    const c = "catalogue" in answer ? answer.catalogue : undefined;
    if (c === undefined || c === null) return text("An avatar is shown, but its model hasn't said what it has yet.");
    return text(`The avatar (drawn by ${c.renderer ?? "its renderer"}) has expressions: ${list(c.expressions)}; motions: ${list(c.motions)}; outfit parts: ${list(c.outfits?.map((o) => `${o.name} (${o.on ? "on" : "off"})`))}.`);
  }
  return text(name === "set_expression" ? `The avatar shows ${s("name")}.` : name === "play_motion" ? `The avatar plays ${s("name")}.` : `The avatar's ${s("part")} is ${field(args, "on") === true ? "on" : "off"}.`);
}
