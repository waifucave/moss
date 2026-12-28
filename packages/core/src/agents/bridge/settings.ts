import { withoutTarget } from "../../tree/attach-first";
// `Settings`: an agent of a coding session finds, reads and changes a setting of MOSS for the person, on any environment of theirs (the owner,
// 2026-12-24). It is the default bot's own three tools (`settings-list/bot-tools.ts`) behind one name, with its cards: what widens what agents
// may do waits for the person's yes, and so does every change in a turn the person's own message didn't start. What a connector's tools may do it
// reads and changes too, every such change on a card (`settings-list/tool-change.ts`). A level goes up by the person's
// hand only, a secret is entered by them, and accounts, devices, deleting and everything else of `SettingsAction` isn't here.
import type { CoreToolDef } from "../../runtime-sdk/turn-loop/servers";
import type { BridgeToolDef } from "./tools";

const DOING = { search: "SettingsSearch", get: "SettingsGet", set: "SettingsSet", tools: "ToolPermissions", set_tools: "SetToolPermissions" } as const;
const CHANGES: ReadonlySet<string> = new Set(["set", "set_tools"]);

export const SETTINGS: BridgeToolDef = {
  name: "Settings",
  description: [
    "MOSS's own settings, on this or another environment of the user's: `search` them by words, `get` one by its id with its choices, `set` one to a listed value.",
    "Change one when the user asked for it, and say what it was and what it is now. MOSS asks them on a card itself where their yes is needed.",
    "`tools` lists the connectors and plugins with tools, or with `server` one's tools and what each may do; `set_tools` sets some of them, one group or all to allow, ask or deny, and always waits for the user's yes on a card.",
    "Raising an approval level, secrets, accounts and devices are the user's own to change: say where, never ask for a secret.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      do: { type: "string", enum: Object.keys(DOING) },
      query: { type: "string", description: "For search: words; all when left out. For get: narrows a long list of choices." },
      id: { type: "string", description: "For get and set: the setting's id, from search." },
      value: { type: ["string", "number", "boolean", "null"], description: "For set: one of its values." },
      environment_id: { type: "string", description: "An environment, by its environment_id or name; this one when left out." },
      server: { type: "string", description: "For tools and set_tools: the connector or plugin, by its server or name." },
      tools: { type: "array", items: { type: "string" }, description: "For set_tools: names of its tools. Leave out for a group or all." },
      group: { type: "string", enum: ["read-only", "can-change"], description: "For set_tools: one group of its tools." },
      permission: { type: "string", enum: ["allow", "ask", "deny"], description: "For set_tools: always allow, ask on a card, or always block." },
      offset: { type: "number", description: "For search and get: the nextOffset of the answer before." },
    },
    required: ["do"],
    additionalProperties: false,
  },
};

export const ATTACHED_SETTINGS: BridgeToolDef = {
  ...SETTINGS,
  description: "Use attach_environment first to work on another environment. " + SETTINGS.description,
  inputSchema: withoutTarget(SETTINGS.inputSchema),
};

export async function settingsCall(raw: unknown, o: { tools: readonly CoreToolDef[]; readOnly: boolean; signal?: AbortSignal }): Promise<{ text: string; isError: boolean }> {
  const { do: doing, ...input } = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const name = typeof doing === "string" && Object.hasOwn(DOING, doing) ? DOING[doing as keyof typeof DOING] : undefined;
  if (name === undefined) return { text: `Settings takes do: ${Object.keys(DOING).join(", ")}.`, isError: true };
  if (CHANGES.has(doing as string) && o.readOnly) return { text: "This session is set to read only, so it changes no setting.", isError: true };
  const tool = o.tools.find((t) => t.name === name);
  if (tool === undefined) return { text: "Settings can't be reached here now.", isError: true };
  const r = await tool.run(input, o.signal === undefined ? undefined : { signal: o.signal } as Parameters<CoreToolDef["run"]>[1]);
  return { text: r.text.replace(/\bSettingsSearch\b/g, "search"), isError: r.isError === true };
}
