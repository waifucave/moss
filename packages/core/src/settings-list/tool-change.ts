// What a connector's or a plugin's tools may do, changed by an agent for the person: the default bot (`SettingsAction`'s `tool.setPermission`) and a
// coding session's agent (its `Settings`). Every change waits for the person's yes, Ask and Always block too (the owner, 2026-12-25): one card names
// the connector, the tools or the group, and from what to what. The card is the person's alone to answer, as every card is.
import { z } from "zod";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import type { ToolPermission } from "../contracts/tool-settings";
import { confirmChange, failureOf, refusalOf, type SettingsTools } from "./bot-tools";
import { TOOLS_ASK } from "./change-words";

export const TOOL_GROUPS = ["read-only", "can-change"] as const;
type Group = (typeof TOOL_GROUPS)[number];
const GROUP_NAME: Record<Group, string> = { "read-only": "Read only", "can-change": "Can change things" };
const VALUE_NAME: Record<ToolPermission, string> = { allow: "Always allow", ask: "Ask", deny: "Always block" };
const VALUES = ["allow", "ask", "deny"] as const;

interface Row { pluginId: string; name: string; server: string; connector?: boolean; tools: { name: string; title?: string; permission: ToolPermission; readOnly?: boolean }[] }
type Door = Pick<SettingsTools, "dispatch">;

const name = z.string().min(1).max(256);
export const ToolChange = z.strictObject({ server: name, permission: z.enum(VALUES), tool: name.optional(), tools: z.array(name).min(1).max(1024).optional(), group: z.enum(TOOL_GROUPS).optional() })
  .refine((p) => [p.tool, p.tools, p.group].filter((x) => x !== undefined).length <= 1);
const ToolsOf = z.strictObject({ server: name.optional() });

const no = (why: string) => ({ text: `No change made. ${why}`, isError: true });
const rowsOf = async (d: Door): Promise<Row[]> => (await d.dispatch("tool.permissions", {}) as { plugins?: Row[] }).plugins ?? [];
/** By its server, or by the name the person knows it by. */
const rowOf = (rows: readonly Row[], of: string): Row | undefined => rows.find((r) => r.server === of) ?? ((named) => (named.length === 1 ? named[0] : undefined))(rows.filter((r) => r.name.toLowerCase() === of.toLowerCase()));

/** Which of its tools a card names: the whole, a group, or each by its title, a long list cut with its count said. */
function which(row: Row, chosen: Row["tools"], group: Group | undefined): string {
  if (group !== undefined) return `${GROUP_NAME[group]} (${chosen.length})`;
  if (chosen.length === row.tools.length && chosen.length > 1) return `All ${chosen.length} tools`;
  const said = chosen.map((t) => t.title ?? t.name), shown = said.slice(0, 60);
  return shown.join(", ") + (said.length > shown.length ? ` and ${said.length - shown.length} more` : "");
}
/** What they are now: one word where they agree, else how many of each. */
function now(chosen: Row["tools"]): string {
  const of = VALUES.map((v) => [v, chosen.filter((t) => t.permission === v).length] as const).filter(([, n]) => n > 0);
  return of.length === 1 ? VALUE_NAME[of[0]![0]] : of.map(([v, n]) => `${VALUE_NAME[v]} (${n})`).join(", ");
}

export async function setToolPermissions(d: SettingsTools, raw: unknown, signal?: AbortSignal): Promise<{ text: string; isError: boolean }> {
  const read = ToolChange.safeParse(raw);
  if (!read.success) return no("Give server, permission (allow, ask or deny), and at most one of tool, tools and group (read-only or can-change). MOSS asks the person itself.");
  const p = read.data;
  const row = rowOf(await rowsOf(d), p.server);
  if (row === undefined) return no(`No connector or plugin ${JSON.stringify(p.server.slice(0, 80))} lists tools here. One that isn't connected yet lists them once it is.`);
  const asked = p.tool === undefined ? p.tools : [p.tool];
  const unknown = asked?.filter((n) => !row.tools.some((t) => t.name === n)) ?? [];
  if (unknown.length > 0) return no(`${row.name} has no tool ${unknown.slice(0, 5).join(", ").slice(0, 300)}: read its list first.`);
  const chosen = row.tools.filter((t) => (asked !== undefined ? asked.includes(t.name) : p.group === undefined || (t.readOnly === true) === (p.group === "read-only")));
  if (chosen.length === 0) return no(`${row.name} has no such tools.`);
  if (chosen.every((t) => t.permission === p.permission)) return { text: `Already set to ${VALUE_NAME[p.permission]}.`, isError: false };
  if (!await confirmChange(d, TOOLS_ASK[p.permission], { [row.connector === true ? "Connector" : "Plugin"]: row.name, Tools: which(row, chosen, p.group), Now: now(chosen), To: VALUE_NAME[p.permission] }, signal)) return no("The person didn't allow it.");
  await d.dispatch("tool.setPermission", { server: row.server, tools: chosen.map((t) => t.name), permission: p.permission });
  const before = Object.fromEntries(VALUES.flatMap((v) => { const of = chosen.filter((t) => t.permission === v).map((t) => t.name); return of.length === 0 ? [] : [[v, of]]; }));
  return { text: JSON.stringify({ changed: row.name, tools: chosen.length, permission: p.permission, before }), isError: false };
}

/** What a coding session's agent gets of it, beside the settings list: reading the tools, and that one change (`agents/bridge/settings.ts`). */
export function toolPermissionTools(d: SettingsTools): CoreToolDef[] {
  const run = (f: (raw: unknown, signal?: AbortSignal) => Promise<{ text: string; isError: boolean }>, reading = false): CoreToolDef["run"] => async (raw, extra) => {
    try { return await f(raw, extra?.signal); } catch (err) {
      const why = refusalOf(err), said = failureOf(err, undefined, reading);
      if (said?.startsWith("It may") === true) return { text: said, isError: true };
      return why === undefined ? { text: "That couldn't be done here now: read the tools again before you try once more.", isError: true } : no(why);
    }
  };
  return [
    { name: "ToolPermissions", description: "", readOnly: true, inputSchema: {}, run: run(async (raw) => {
      const p = ToolsOf.parse(raw), rows = await rowsOf(d);
      if (p.server === undefined) return { text: JSON.stringify(rows.map((r) => ({ server: r.server, name: r.name, ...(r.connector === true ? { connector: true } : {}), tools: r.tools.length }))), isError: false };
      const row = rowOf(rows, p.server);
      if (row === undefined) return no(`No connector or plugin ${JSON.stringify(p.server.slice(0, 80))} lists tools here.`);
      const of = (readOnly: boolean) => Object.fromEntries(row.tools.filter((t) => (t.readOnly === true) === readOnly).map((t) => [t.name, t.permission]));
      return { text: JSON.stringify({ server: row.server, name: row.name, "read-only": of(true), "can-change": of(false) }), isError: false };
    }, true) },
    { name: "SetToolPermissions", description: "", inputSchema: {}, run: run((raw, signal) => setToolPermissions(d, raw, signal)) },
  ];
}
