// A plugin tool's description by approval level (spec §5.2). A server's `tools/list` may give a tool
// `_meta: { "moss/descriptionByLevel": { "<level>": "<text>", …, "*": "<text>" } }`: the keys are level names
// (`LEVELS`) and `*` for every other level. The core serves a session the text for its level, else `*`, else the tool's
// own `description`; a tool without the field is served exactly as before. The same level rides each `tools/call` as
// `_meta["moss/level"]`, so the server can follow the choice in its replies.
import { createHash } from "node:crypto";
import { LEVELS, type Level } from "@waifucave/moss-protocol";
import { MCP_LIST_DESCRIPTION_MAX } from "../../computers/mcp-listing";

/** The tool's `_meta` key that carries the texts. */
export const DESCRIPTION_BY_LEVEL_META = "moss/descriptionByLevel";
/** The `tools/call` `_meta` key that carries the session's level. */
export const LEVEL_META = "moss/level";
/** The `tools/call` `_meta` key that carries the calling session's id, so a server one process serves to
 *  every session at once (OpenSky) can keep each session's work its own. */
export const SESSION_META = "moss/session";
/** The exact level and description already listed to this runtime. A server may leave out a
 *  duplicate introduction only when its own current text gives the same digest. */
export const DESCRIPTION_SHOWN_META = "moss/descriptionShown";
export function descriptionDigest(level: Level, description: string): string {
  return createHash("sha256").update(JSON.stringify([level, description])).digest("hex");
}
/** The default key: every level with no text of its own. */
export const ANY_LEVEL = "*";

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const cut = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

/** What a listed tool's `_meta` says: the texts when the field is whole, a plain reason when it is refused (the field is
 *  then ignored for that tool), nothing when the tool has none. Each text is held to a description's size
 *  (`MCP_LIST_DESCRIPTION_MAX`); a text over it refuses the field, never cut. */
export function readDescriptionByLevel(meta: unknown): { texts?: Readonly<Record<string, string>>; refused?: string } {
  if (!isPlain(meta) || !(DESCRIPTION_BY_LEVEL_META in meta)) return {};
  const field = meta[DESCRIPTION_BY_LEVEL_META];
  if (!isPlain(field)) return { refused: `${DESCRIPTION_BY_LEVEL_META} isn't an object` };
  const texts: Record<string, string> = Object.create(null);
  for (const [key, text] of Object.entries(field)) {
    if (key !== ANY_LEVEL && !(LEVELS as readonly string[]).includes(key)) return { refused: `${DESCRIPTION_BY_LEVEL_META} has the unknown level "${cut(key)}" (levels: ${LEVELS.join(", ")}, or ${ANY_LEVEL})` };
    if (typeof text !== "string" || text.length === 0) return { refused: `${DESCRIPTION_BY_LEVEL_META}["${key}"] isn't a non-empty string` };
    if (text.length > MCP_LIST_DESCRIPTION_MAX) return { refused: `${DESCRIPTION_BY_LEVEL_META}["${key}"] is longer than ${MCP_LIST_DESCRIPTION_MAX} characters` };
    texts[key] = text;
  }
  return Object.keys(texts).length === 0 ? {} : { texts };
}

/** The description a session at `level` is offered: its exact key, else `*`, else the tool's own. With no level known
 *  (a caller that has none) the text is `*`'s, never a level's own. */
export function descriptionAt(plain: string | undefined, texts: Readonly<Record<string, string>> | undefined, level: Level | undefined): string | undefined {
  if (texts === undefined) return plain;
  return (level === undefined ? undefined : texts[level]) ?? texts[ANY_LEVEL] ?? plain;
}
