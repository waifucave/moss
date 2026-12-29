// What the panel (a component) and the host half say to each other. The host half serves the `mochi_*` tools of a session
// and has no editor of its own: it hands each call to the panel open for that session, which runs it on `window.mochi`.

/** The host half's message to its panels while it serves a tool call (`ui.send`): `{ id, tool, args }`. */
export const REQUEST_EVENT = "mochi.request";

/** The longest side of an image a tool returns. */
export const MAX_IMAGE_SIDE = 1024;

export const TOOL_NAMES = [
  "mochi_status", "mochi_describe", "mochi_query", "mochi_run", "mochi_undo", "mochi_redo", "mochi_history", "mochi_diff",
  "mochi_render", "mochi_sweep", "mochi_evaluate", "mochi_validate", "mochi_export", "mochi_export_movie",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
export const isToolName = (v: unknown): v is ToolName => typeof v === "string" && (TOOL_NAMES as readonly string[]).includes(v);

export interface PanelRequest { id: string; tool: ToolName; args: unknown }

/** A picture a tool returns: base64 with no prefix. The panel has scaled it to fit `MAX_IMAGE_SIDE`. */
export interface ImagePart { data: string; mimeType: "image/png" | "image/jpeg"; width: number; height: number }

/** An error in the agent API's shape (`window.mochi.errorJson`): a `category` and a stable `code` beside the message. */
export interface ToolError { message: string; category?: string; code?: string; [key: string]: unknown }

export type PanelReply =
  | { ok: true; value: unknown; images?: ImagePart[] }
  | { ok: false; error: ToolError };

/** Said when no panel answers for the call's session. */
export const NO_PANEL = "Open the Mochi Maker panel in MOSS Code to work on a model.";

/** What the host half says first when this MOSS has no build of the editor. */
export const NO_BUILD = "This copy of MOSS has no build of Mochi Maker's editor";

/** The name the panel opens its channel by (the host half accepts it). */
export const CHANNEL_NAME = "mochi";
