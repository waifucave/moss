// What a card says of a change MOSS would make in a turn the person's own message didn't start: a question in plain words and what it would
// set, row by row, with the name the person knows a thing by. And for every action, whose card asks: none (it reads), the engine's own, or ours.
import type { SETTINGS_ACTIONS, SettingsTools } from "./bot-tools";
import type { ToolPermission } from "../contracts/tool-settings";

type Action = keyof typeof SETTINGS_ACTIONS;
type Params = Record<string, unknown>;
type Dispatch = Pick<SettingsTools, "dispatch">;

/** The question of a card that changes what tools may do, by what they would be. */
export const TOOLS_ASK: Readonly<Record<ToolPermission, string>> = { allow: "Always allow these tools?", ask: "Ask before these tools?", deny: "Never allow these tools?" };

/** `engine`: the engine asks on every path of it. A question: ours asks it. */
type Asks = "reads" | "engine" | string | ((p: Params) => string);

export const ACTION_ASKS: Readonly<Record<Action, Asks>> = {
  "bot.records": "reads", "bot.order": "reads", "routine.list": "reads", "routine.get": "reads", "plugin.list": "reads", "plugin.index.search": "reads", "plugin.connector.list": "reads", "plugin.index.list": "reads", "plugin.grant.list": "reads",
  "plugin.dev.list": "reads", "point.active.list": "reads", "plugin.auth.list": "reads", "device.list": "reads", "device.relay.get": "reads", "tool.permissions": "reads", "notify.mutes": "reads",
  "reads.list": "reads", "cli.path.get": "reads", "coding.list": "reads", "coding.get": "reads",
  "bot.delete": "engine", "session.delete": "engine", "home.erase": "engine", "account.delete": "engine", "device.revoke": "engine", "device.leave": "engine", "device.addBack": "engine", "plugin.install": "engine", "plugin.remove": "engine",
  "plugin.update": "engine", "plugin.confirmAdult": "engine", "plugin.dev.renew": "engine", "plugin.auth.signOut": "engine",
  "bot.create": "Make a new bot?",
  "bot.edit": "Change this bot?",
  "bot.remove": "Archive this bot?",
  "bot.restore": "Bring this bot back?",
  "bot.setOrder": (p) => (p.order === undefined && p.at === undefined && p.before === undefined && p.after === undefined ? (p.pinned === true ? "Pin this bot?" : "Unpin this bot?") : "Change the order of your bots?"),
  "account.signOut": "Sign out of your account here?",
  "routine.edit": "Change this routine?",
  "routine.runNow": "Run this routine now?",
  "routine.remove": "Delete this routine and its run history?",
  "coding.set": (p) => (p.text === null ? "Delete this note?" : p.note === undefined ? "Change what your coding agent is told?" : "Change this note?"),
  "plugin.field": "Change this plugin's setting?",
  "plugin.setEnabled": (p) => (p.enabled === true ? "Turn this plugin on?" : "Turn this plugin off?"),
  "plugin.pin": (p) => (p.pinned === true ? "Stop updating this plugin?" : "Let this plugin update again?"),
  "plugin.restart": "Start this plugin again?",
  "plugin.index.add": "Add this plugin index?",
  "plugin.index.remove": "Remove this plugin index?",
  "plugin.grant.remove": "Take back a file or folder you gave this plugin?",
  "plugin.dev.remove": "Remove this folder of a plugin you are developing?",
  "point.active.set": "Let this plugin fill this place?",
  "plugin.auth.signIn": "Start this sign-in?",
  "signins.renewHere": "Renew this sign-in on this environment?",
  "device.pair.begin": "Show a code to pair a device?",
  "device.rename": "Rename this device?",
  "device.relay.set": "Change the relay your devices use?",
  "main.set": "Change the main environment?",
  "tool.setPermission": (p) => TOOLS_ASK[p.permission as ToolPermission] ?? "Change these tools?",
  "tool.setAvailability": "Change when bots have these tools?",
  "tool.takeBackRule": "Take back what you always allowed this bot?",
  "notify.setMuted": (p) => (p.muted === true ? "Mute this plugin's notifications?" : "Let this plugin notify you again?"),
  "reads.deny": "Keep bots from reading this?",
  "reads.remove": "Remove this read restriction?",
  "cli.path.set": (p) => (p.on === true ? "Let moss work in your terminal?" : "Take moss out of your terminal?"),
};

/** Whether the engine asks for this one itself. Three do on some paths only, by what they are about: the same tests as the engine's, and
 *  when in doubt ours asks. */
export async function engineAsks(d: Dispatch, a: Action, p: Params): Promise<boolean> {
  if (a === "plugin.field") {
    const r = await d.dispatch("plugin.settings.get", { id: p.id }) as { settings?: { key: string; asks?: boolean }[] };
    return r.settings?.some((s) => s.key === p.field && s.asks === true) === true;
  }
  // A plugin nobody has said yes to yet: switching it on is its own OK card.
  if (a === "plugin.setEnabled" && p.enabled === true) {
    const r = await d.dispatch("plugin.list", {}) as { plugins?: { id: string; state?: string }[] };
    return r.plugins?.some((x) => x.id === p.id && x.state === "found") === true;
  }
  if (a === "plugin.index.remove") {
    const { plugins = [] } = await d.dispatch("plugin.list", {}) as { plugins?: { id: string; source?: string }[] };
    for (const { id } of plugins.filter((x) => x.source !== "bundled")) {
      const r = await d.dispatch("plugin.get", { id }) as { plugin?: { provenance?: { index?: { url?: string } } } };
      if (r.plugin?.provenance?.index?.url === p.url) return true;
    }
    return false;
  }
  return ACTION_ASKS[a] === "engine";
}

const LABELS: Readonly<Record<string, string>> = {
  id: "ID", pluginId: "Plugin", entryId: "What fills it", point: "Place", url: "Address", mode: "Relay", device: "Environment", server: "Tools of", tool: "Tool", bot: "Bot", rule: "Rule", path: "Folder",
  token: "What you gave", visualAnswers: "Visual answers", ownWork: "Starts things by itself", field: "Setting", value: "New value", availability: "When", index: "Sign-in", effort: "Effort",
};
/** Said by the question already. */
const SAID = new Set(["enabled", "pinned", "muted", "on", "permission"]);
const NAMED: Readonly<Record<string, string>> = { always: "Always", "on-demand": "When needed", off: "Off", n0: "The usual one", custom: "Your own server" };
const VALUE_MAX = 3_900;

export const said = (v: unknown): string => {
  const t = v === true ? "On" : v === false ? "Off" : v === null || v === "" ? "None" : typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v);
  return t.length > VALUE_MAX ? `${t.slice(0, VALUE_MAX).toWellFormed()} (and ${t.length - VALUE_MAX} more characters)` : t.toWellFormed();
};
const label = (k: string): string => (LABELS[k] ?? k.replace(/([A-Z])/g, " $1").toLowerCase().replace(/^./, (c) => c.toUpperCase())).slice(0, 200);

function* leaves(p: Params, changed: boolean): Generator<[string, string]> {
  for (const [k, v] of Object.entries(p)) {
    if (SAID.has(k)) continue;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) yield* leaves(v as Params, k === "patch");
    else yield [k === "name" && changed ? "New name" : label(k), typeof v === "string" ? NAMED[v] ?? said(v) : said(v)];
  }
}

const KINDS = { bot: ["bot.records", "bots", "Bot"], plugin: ["plugin.list", "plugins", "Plugin"], device: ["device.list", "devices", "Device"], routine: ["routine.list", "routines", "Routine"] } as const;
/** The name the person knows the thing by, beside its ID. */
async function thing(d: Dispatch, a: Action, p: Params): Promise<[string, string] | undefined> {
  const kind = a.startsWith("routine.") ? "routine" : a.startsWith("bot.") && a !== "bot.create" ? "bot" : a.startsWith("device.") && p.id !== undefined ? "device" : a.startsWith("plugin.") || p.pluginId !== undefined ? "plugin" : undefined;
  const id = kind === undefined ? undefined : p.id ?? p.pluginId;
  if (kind === undefined || typeof id !== "string") return undefined;
  const [method, rows, what] = KINDS[kind];
  try {
    const all = (await d.dispatch(method, {}) as Record<string, { id: string; name?: string | { en?: string } }[] | undefined>)[rows];
    const name = all?.find((x) => x.id === id)?.name;
    const text = typeof name === "string" ? name : name?.en;
    return text ? [what, text] : undefined;
  } catch { return undefined; }
}

/** The question and the rows of our card for this action. */
export async function changeWords(d: Dispatch, a: Action, p: Params): Promise<{ title: string; rows: Record<string, string> }> {
  const asks = ACTION_ASKS[a];
  const named = await thing(d, a, p);
  return { title: typeof asks === "function" ? asks(p) : asks, rows: Object.fromEntries([...(named ? [named] : []), ...[...leaves(p, false)].map(([k, v]): [string, string] => [named?.[0] === k ? "ID" : k, v])].slice(0, 90)) };
}
