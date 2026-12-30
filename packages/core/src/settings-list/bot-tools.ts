import { attachFirst, withoutTarget } from "../tree/attach-first";
import { arrangeBots, pinBot, placeBot, type OrderedBot, type OrderOfBots } from "@waifucave/moss-protocol/bot-order";
import { PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../tree/environment-names";
import { isReviewSetting, changePolicy, isBotLan, isProxy, PERSONS_TURN_ONLY } from "./change-policy";
import { proxyAddressRefused } from "./entries";
import { underWish, wantedBy } from "../approvals/wanted-by";
import { ACTION_ASKS, changeWords, engineAsks, said, TOOLS_ASK } from "./change-words";
import { setToolPermissions } from "./tool-change";
import type { ToolPermission } from "../contracts/tool-settings";
import type { TurnInput } from "../contracts/session-host";
import { BotOrder, CODING_METHODS, ERR, SettingValue, SESSIONS_METHODS, type BotRecordView, type SettingsEntry, type TurnOrigin, type WindowSetting } from "@waifucave/moss-protocol";
import { BY_HAND, type ByHand } from "./by-hand";
import { z } from "zod";
import type { ApprovalRequest } from "../contracts/approval-broker";
import { isContractError } from "../contracts/common";
import { MethodError } from "../rpc/handler";
import { MossRpcError } from "../ipc/moss";
import { homedir } from "node:os";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import type { SettingsList } from "./service";
import type { RoutineEngine } from "../routines/engine";
import type { ProjectTexts } from "../agents/moss-code/project-texts";
import { ReadRule as readRule, readRules, setReadRule } from "./reads";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";
import type { CardWords } from "../approvals/card-words";

/** MOSS itself, and no other bot: nothing gives these tools to another one. */
export function managesSettings(record: Pick<BotRecordView, "madeBy"> | undefined) {
  return record?.madeBy.kind === "default" || (record?.madeBy.kind === "move" && record.madeBy.plugin === "alpha");
}

/** The environment a call names isn't one. */
class NoEnvironment extends Error {}

export interface SettingsTools {
  list: Pick<SettingsList, "list" | "choiceList" | "set">;
  /** None: a coding session's agent (`agents/bridge/settings.ts`), which searches, reads and sets, and is given neither `SettingsAction` nor
   *  `Secrets`; a level goes up by the person's own hand only. */
  bot?: string;
  session: string;
  home: string;
  origin(): TurnOrigin;
  /** What started the turn, for the card of a change nobody but another bot, an agent, a plugin or a routine asked for. */
  started?(): TurnInput | undefined;
  /** The name the person knows a bot, an agent, a session or a plugin by. */
  nameOf?(kind: "bot" | "session" | "plugin", id: string): string | undefined;
  granted(): boolean;
  environments?: EnvironmentNames;
  /** Absent in by-folder sessions. Read the name at the time of each call. */
  attachment?: { self: string; current(): string };
  request(req: ApprovalRequest, signal?: AbortSignal): Promise<boolean>;
  dispatch(method: string, params: unknown): Promise<unknown>;
  step(params: { bot: string; provider?: string; index?: number }): Promise<unknown>;
  routines(): Pick<RoutineEngine, "edit" | "read" | "remove"> | undefined;
  /** Something Settings shows beside the list changed here: an open Settings reads it again. */
  changed?(what: "reads" | "secrets" | "neighbours"): void;
  /** "Use moss in the terminal": the switch of the person's window, which takes no call but a window's. */
  terminal?: { get(): Promise<unknown>; set(on: boolean): Promise<unknown> };
  /** What a plugin that is on still waits for before its tools can be had, in words (`registry/waits.ts`). */
  waiting?(pluginId: string): string | undefined;
  /** A plugin was added from this conversation: should it then ask for a sign-in, it is asked for here. */
  added?(pluginId: string): void;
  /** What MOSS's coding agent is told, and what it noted. */
  texts?: ProjectTexts;
  /** What MOSS's window keeps itself (`app.windowSettings`), one of them set first; none while MOSS is closed. */
  window?(set?: { id: string; value: string | boolean }): Promise<WindowSetting[] | undefined>;
}

export const SETTINGS_ACTIONS = {
  "bot.records": "List bots and their session IDs",
  "bot.create": "name, optional instructions, model, effort and face. Undo with bot.remove",
  "bot.edit": "id, patch with name, model, effort, face, visualAnswers or ownWork. EditBot does it all in one call, instructions too. Restore previous fields with bot.edit",
  "bot.remove": "id. Archive, undo with bot.restore",
  "bot.restore": "id. Undo with bot.remove",
  "bot.delete": "id. Permanently delete, no undo",
  "bot.order": "The bots as the person's list shows them, the pinned ones on top. byLastMessage: they moved none yet",
  "bot.setOrder": "id with at first or last (of its own group), before or after another bot's id, pinned boolean, or pinned with a place. Or order as undo gave it, whole; without others the rest stand by their last message again",
  "session.delete": "id. Permanently delete conversation, no undo",
  "home.erase": "Erase everything here, no undo",
  "account.signOut": "Sign out here. Sign in again to reconnect",
  "account.delete": "Permanently delete the waifucave account, no undo",
  "routine.list": "Optional bot. Create with CreateRoutine",
  "routine.get": "bot, id",
  "routine.edit": "bot, id, patch with schedule, name, instructions, thread (main, fork or new) or paused. Restore previous fields with routine.edit",
  "routine.runNow": "id. Runs it once now",
  "routine.remove": "bot, id. Takes it away for good; routine.edit with paused is what can be undone",
  "coding.list": "MOSS's coding agent: the projects here, each with its instruction file and the names of its notes",
  "coding.get": "Read project's instruction file, or note of project. Without project, the person's own instructions for every project",
  "coding.set": "text for the same, whole. text null removes a note. Undo with the text coding.get gave before",
  "plugin.field": "Change a plugin field marked as requiring its own card. id is the plugin ID, field the setting key, value the new value. Undo with the prior value",
  "plugin.list": "List installed plugins including providers",
  "plugin.index.search": "query to find a plugin",
  "plugin.connector.list": "List the makers' own connectors MOSS knows, with their addresses for plugin.install",
  "plugin.install": "source {from:index, id}, {from:npm, name} or {from:wrap, kind:mcp-url, value} for an MCP server's https address with no secret in it, optional version. Undo with plugin.remove",
  "plugin.setEnabled": "id, enabled boolean, optional part app for only what it shows in the apps. Reverse to undo",
  "plugin.remove": "id, optional deleteData true to delete its data too. Reinstall to restore the plugin, sign in again",
  "plugin.confirmAdult": "Ask the person to confirm on a card that they are 18 or older, for adult plugins",
  "plugin.update": "No params lists what is newer, id updates that plugin",
  "plugin.pin": "id, pinned boolean. Pinned gets no updates. Reverse to undo",
  "plugin.restart": "id. Starts a plugin that stopped after an error",
  "plugin.index.list": "List the plugin indexes the person added",
  "plugin.index.add": "https url. Undo with plugin.index.remove",
  "plugin.index.remove": "url. Undo with plugin.index.add",
  "plugin.grant.list": "pluginId. Files and folders the person picked for a plugin",
  "plugin.grant.remove": "pluginId, token. The person picks it again to restore",
  "plugin.dev.list": "List folders of plugins being developed",
  "plugin.dev.renew": "path. Another 24 hours",
  "plugin.dev.remove": "path. The person adds it again to restore",
  "point.active.list": "List what only one plugin at a time can fill, and which does",
  "point.active.set": "point, entry {pluginId, entryId}. Set the previous entry to undo",
  "plugin.auth.list": "id to discover provider sign-in methods and indexes",
  "plugin.auth.signIn": "id, index for browser sign-in. For API keys use Secrets. Switch via model.default. Undo with plugin.auth.signOut",
  "plugin.auth.signOut": "id, index. Sign in again to restore",
  "signins.renewHere": "id from renewsOn in plugin.auth.list. Renews a sign-in here when the environment that renews it is off",
  "device.list": "List device IDs",
  "device.pair.begin": "Show code in chat. Compare words on the pairing card. Undo with device.revoke",
  "device.rename": "id, name. Rename again to undo",
  "device.revoke": "id. Removes it on every environment. Pair again to restore",
  "device.leave": "This environment leaves the person's devices. Pair again to restore",
  "device.addBack": "id from removedHere in device.list. Undo with device.revoke",
  "device.relay.get": "Which relay the devices use, with your own server's address",
  "device.relay.set": "mode n0, off or custom, with url for custom. Set the previous one to undo",
  "main.set": "device ID in device. Select the previous environment to undo",
  "tool.permissions": "List connectors and plugins by server, with tools, readOnly and permissions",
  "tool.setPermission": "server, permission allow/ask/deny, and tools (names), or group read-only/can-change, else all of them. The person always confirms on a card. Undo with the permissions it answers",
  "tool.setAvailability": "server, optional tool, availability always/on-demand/off. Restore prior availability to undo",
  "tool.takeBackRule": "server, tool, bot. Allow again on its next card",
  "notify.mutes": "List muted plugins",
  "notify.setMuted": "pluginId, muted boolean. Reverse to undo",
  "reads.list": "List denied reads here",
  "reads.deny": "rule such as Read(~/Private/**). Undo with reads.remove",
  "reads.remove": "exact rule. Restore with reads.deny",
  "cli.path.get": "Whether moss works in the person's terminal",
  "cli.path.set": "on boolean. Reverse to undo",
} as const;
const actions = SETTINGS_ACTIONS;
const PARAMS_CHECK = /^(?:invalid params for |[a-z][A-Za-z]*(?:\.[A-Za-z]+)+: )/;
type Action = keyof typeof actions;
/** The way back, in the words of the action's own line; none where the line names none. */
const undoOf = (a: Action) => actions[a].split(/(?<=\.)\s+/).find((s) => /undo|restore|reverse/i.test(s))?.replace(/\.$/, "");
/** The kinds of error whose sentence the engine wrote. `failed` is the code that carries what a plugin's handler or another
 *  environment threw, so it stays unsaid, and so does an error of any other kind (a connector's, a library's): that text may hold
 *  anything. A new kind of the engine's own is added here. */
const ENGINE_SENTENCES: readonly ((err: unknown) => boolean)[] = [
  (err) => isContractError(err) && err.code !== "failed",
  (err) => {
    if (!(err instanceof MethodError || err instanceof MossRpcError)) return false;
    const code = (err.data as { code?: unknown } | undefined)?.code;
    return code !== "failed" && (err.code !== ERR.INTERNAL || code !== undefined);
  },
];
/** A failure in the engine's own words, the home folder written `~`; undefined where it has none. `said`, where the error
 *  carries it, is the part that is the engine's ("": none of it is). `hide` masks before the text is cut. */
export function refusalOf(err: unknown, hide: (text: string) => string = (text) => text): string | undefined {
  if (!ENGINE_SENTENCES.some((kind) => kind(err))) return undefined;
  const { data, detail } = err as { data?: { said?: unknown }; detail?: { said?: unknown } }, own = data?.said ?? detail?.said;
  if (own === "") return undefined;
  const message = typeof own === "string" ? own : (err as Error).message, home = homedir();
  return hide(home.length > 1 ? message.replaceAll(`${home}/`, "~/").replaceAll(`${home}\\`, "~\\") : message).slice(0, 600);
}
/** A failure after the call had gone out (the link lost while it was in flight, no answer from it in time), as whoever failed it
 *  marked it: what it asked for may be done. */
function mayHaveRun(err: unknown): boolean {
  const { data, detail } = (err ?? {}) as { data?: { lostInFlight?: unknown }; detail?: { lostInFlight?: unknown } };
  return detail?.lostInFlight === true || data?.lostInFlight === true;
}
/** What a tool says of a failure, undefined where there is nothing to say of it: "Not done" only where that is so. `reading`:
 *  the call only read, so there is nothing it may have done. */
export function failureOf(err: unknown, hide?: (text: string) => string, reading = false): string | undefined {
  const why = refusalOf(err, hide);
  if (!reading && mayHaveRun(err)) return `It may have been done: ${why ?? "the current state shows whether it was."}`;
  return why === undefined ? undefined : `Not done: ${why}`;
}
/** The fields' names alone: what stood in them may be a secret. */
const wrongFields = (error: z.ZodError) => ({ text: `Check ${[...new Set(error.issues.map((i) => i.path.join(".") || "the fields"))].join(", ").slice(0, 200)}. Never include secret values.`, isError: true });
type Params = Record<string, unknown>;

/** Who wanted a change in a turn the person's own message didn't start; undefined in the person's. A routine counts among them: its file is
 *  one a bot can write too, so its words can't be told from the person's. */
export function wisher(d: Pick<SettingsTools, "origin" | "started" | "nameOf">): string | undefined {
  if (d.origin() === "user") return undefined;
  const from = d.started?.();
  const name = (kind: "bot" | "session" | "plugin", id: string) => d.nameOf?.(kind, id) ?? id;
  switch (from?.from) {
    case "bot": return `The bot ${name("bot", from.bot)}`;
    case "agent": return `The agent ${name("session", from.agent)}`;
    case "session": return `The session ${name("session", from.session)}`;
    case "task-notification": return `The report of ${from.backend}`;
    case "routine": return `The routine ${from.name}`;
    case "plugin": return `The plugin ${name("plugin", from.pluginId)}`;
    case "task": return "A background command";
    case "user": return "A message from another environment";
    default: return "MOSS, not a message of yours";
  }
}

/** What our card's question reads as in a few words, where it is longer than that, and what its yes says, where that isn't its first word. */
const SHORT: Readonly<Record<string, string>> = {
  "Change the order of your bots?": "Change the order?", "Sign out of your account here?": "Sign out here?", "Change what your coding agent is told?": "Change its instructions?",
  "Take back a file or folder you gave this plugin?": "Take back its access?", "Remove this folder of a plugin you are developing?": "Remove a plugin's folder?", "Let this plugin fill this place?": "Let a plugin in?",
  "Renew this sign-in on this environment?": "Renew a sign-in?", "Show a code to pair a device?": "Pair a device?", "Change the relay your devices use?": "Change the relay?", "Change when bots have these tools?": "Change these tools?",
  "Take back what you always allowed this bot?": "Take back its permissions?", "Let this plugin notify you again?": "Let a plugin notify?", "Let moss work in your terminal?": "Add moss to your terminal?", "Let this bot reach your local network?": "Allow your local network?", "Change the proxy of the built-in browser?": "Change the browser's proxy?", "Take moss out of your terminal?": "Remove moss from your terminal?",
};
const YES: readonly (readonly [RegExp, string])[] = [
  [/^Turn this plugin on/, "Turn on"], [/^Turn this plugin off/, "Turn off"], [/^Bring .* back/, "Bring back"], [/^Take back/, "Take back"], [/^Take moss out/, "Remove"], [/^Let moss/, "Add"], [/^(Let|Always allow)/, "Allow"],
  [/^Never allow/, "Never allow"], [/^Ask before/, "Ask first"], [/^Keep bots from/, "Keep them out"], [/^Sign out/, "Sign out"],
];
/** The two lines and the yes of our card for a change: "Change Appearance to Dark" where both read as words, else what the question says, with
 *  its rows in view (exported for the cards' own tests). */
export function changeSaid(title: string, details: Record<string, string> = {}): { words: CardWords; yes: string } {
  const setting = nameInLine(details.Setting), to = nameInLine(details.To);
  const yes = YES.find(([re]) => re.test(title))?.[1] ?? title.split(" ")[0]!;
  if (setting !== undefined && to !== undefined && title === "Change this setting?") return { words: { title: "Change a setting?", does: `change ${setting} to ${to}` }, yes };
  const does = title.replace(/\?$/, "").replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase()).replace(/^always allow/, "have you always allow").replace(/^ask before/, "have MOSS ask before");
  // "Archive this bot?" reads "Archive a bot?": the bot is in the rows.
  const short = SHORT[title] ?? title.replace(/\bthis (?=[aeiou])/, "an ").replace(/\bthis (?!plugin's notifications)/, "a ");
  return { words: { title: short, does, acts: ["detail"] }, yes };
}

export async function confirmChange(d: SettingsTools, title: string, details: Record<string, string>, signal?: AbortSignal) {
  const who = wisher(d);
  const { words, yes } = changeSaid(title, details);
  const card: ApprovalRequest = {
    kind: "change", change: "core-setting", origin: d.origin(), session: d.session, ...(d.bot === undefined ? {} : { bot: d.bot }), computers: [], effect: "other",
    fields: { title: { type: "text", text: title }, detail: { type: "rows", rows: Object.entries(details).map(([label, value]) => ({ label, value, name: true })) } },
    words, options: verbs(yes),
  };
  const ok = await d.request(who === undefined ? card : wantedBy(card, who), signal);
  return ok && !signal?.aborted && d.granted();
}

const app = { kind: "app" } as const;
const env = z.string().min(1).optional().describe("An environment, by its environment_id or name. Defaults to this one.");
const key = z.string().min(1).max(300);
const search = z.strictObject({ query: z.string().default(""), environment_id: env, offset: z.number().int().nonnegative().default(0) });
const get = search.extend({ id: key });
const set = z.strictObject({ id: key, environment_id: env, value: SettingValue });
const action = z.strictObject({ action: z.enum(Object.keys(actions) as Action[]), params: z.record(z.string(), z.unknown()).default({}) });
const page = (rows: unknown[], offset: number) => ({ rows: rows.slice(offset, offset + 40), ...(rows.length > offset + 40 ? { nextOffset: offset + 40 } : {}) });
const matches = (text: string, query: string) => query.toLowerCase().split(/\s+/).every(word => text.toLowerCase().includes(word));
/** A setting's choices where they are few, with a search already: it is then set without being read first. */
const few = <T>(choices: readonly T[] | undefined) => (choices === undefined || choices.length > 8 ? {} : { choices });
const NOT_HERE = "That can't be done on this environment now.";
/** Why nothing changed, each cause in its own words: a no of the person's is never taken for a wrong id. */
const unchanged = (why: string) => ({ text: `No change made. ${why}`, isError: true });
const NOT_ALLOWED = unchanged("The person didn't allow it."), NOT_GRANTED = unchanged("This session may not change settings now.");
const byHand = (h: ByHand) => `The person does this by hand: ${h.title}. Where: ${h.where}. ${h.why}`;
export const ONLY_MOSS = "Among bots, only MOSS changes settings and uses saved secrets. No other bot can be given that access. Coding sessions can change some settings.";
/** The list's rows that stand for a step of the person's own. */
const HAND_ROWS: Readonly<Record<string, ByHand>> = { "sandbox.bash": BY_HAND.sandboxSetup, "screen.permissions": BY_HAND.screenPermission, "push.setup": BY_HAND.phoneAlerts };
const url = z.string().url().max(2048).startsWith("https://");
/** The newer actions' params: no other field reaches the engine as the person's. */
const STRICT: Partial<Record<Action, z.ZodType<Params>>> = {
  "account.delete": z.strictObject({}),
  "routine.runNow": z.strictObject({ id: key }), "routine.remove": z.strictObject({ bot: key, id: key }),
  "coding.list": CODING_METHODS.projects.params.strict(),
  "coding.get": CODING_METHODS.text.params,
  "coding.set": CODING_METHODS.setText.params,
  "bot.order": z.strictObject({}),
  "bot.setOrder": z.union([z.strictObject({ order: BotOrder }),
    z.strictObject({ id: key, pinned: z.boolean().optional(), at: z.enum(["first", "last"]).optional(), before: key.optional(), after: key.optional() })
      .refine((p) => { const places = [p.at, p.before, p.after].filter((x) => x !== undefined).length; return places === 1 || (places === 0 && p.pinned !== undefined); })]),
  "plugin.setEnabled": z.strictObject({ id: key, enabled: z.boolean(), part: z.literal("app").optional() }),
  "plugin.remove": z.strictObject({ id: key, deleteData: z.literal(true).optional() }),
  "plugin.confirmAdult": z.strictObject({}),
  "plugin.update": z.strictObject({ id: key.optional() }),
  "plugin.pin": z.strictObject({ id: key, pinned: z.boolean() }),
  "plugin.restart": z.strictObject({ id: key }),
  "plugin.index.list": z.strictObject({}),
  "plugin.index.add": z.strictObject({ url }),
  "plugin.index.remove": z.strictObject({ url }),
  "plugin.grant.list": z.strictObject({ pluginId: key }),
  "plugin.grant.remove": z.strictObject({ pluginId: key, token: key }),
  "plugin.dev.list": z.strictObject({}),
  "plugin.dev.renew": z.strictObject({ path: z.string().min(1).max(4096) }),
  "plugin.dev.remove": z.strictObject({ path: z.string().min(1).max(4096) }),
  "point.active.list": z.strictObject({}),
  "point.active.set": z.strictObject({ point: key, entry: z.strictObject({ pluginId: key, entryId: key }) }),
  "signins.renewHere": z.strictObject({ id: z.string().min(1).max(600) }),
  "device.relay.get": z.strictObject({}),
  "device.relay.set": z.union([z.strictObject({ mode: z.enum(["n0", "off"]) }), z.strictObject({ mode: z.literal("custom"), url })]),
  "cli.path.get": z.strictObject({}),
  "cli.path.set": z.strictObject({ on: z.boolean() }),
};
/** The engine asks on its own card for these when `card` is set, as it does from the pages. */
const CARDED: ReadonlySet<Action> = new Set(["plugin.auth.signOut", "plugin.remove", "plugin.index.remove", "plugin.dev.renew", "plugin.confirmAdult"]);
/** What Settings draws beside the list and no event of the change's own tells it of. */
const NEIGHBOURS: ReadonlySet<Action> = new Set(["cli.path.set", "device.relay.set", "point.active.set", "plugin.index.add", "plugin.index.remove", "plugin.pin", "plugin.grant.remove", "plugin.dev.renew", "plugin.dev.remove", "signins.renewHere"]);
const ok = (text: string) => ({ text, isError: false });
/** An answer the model reads. A bot's picture is for the eye alone: up to 16 KB of letters for each. */
const show = (v: unknown) => ok(JSON.stringify(v, (k, x: unknown) => (k === "portrait" && typeof x === "string" ? undefined : x)));
/** The plugin a setting is of, the person's or one bot's own of it: a card names it, so its value isn't taken for one of MOSS's words. (A plugin's id has no
 *  dot; the name of its setting can have one.) */
const pluginOf = (id: string): { Plugin?: string } => { const m = /(?:^|\.)plugin:([^.]+)\./.exec(id); return m === null ? {} : { Plugin: m[1]! }; };
/** What a setting is and would be, in the words its control shows. */
const fromTo = (e: { value?: SettingValue; choices?: readonly { value: unknown; title: string }[] }, to: SettingValue) => {
  const words = (v: unknown) => e.choices?.find((c) => c.value === v)?.title ?? said(v);
  // (A plugin's tools set one by one share no value.)
  return { Now: e.value === null && e.choices?.some((c) => c.value === "deny") ? "Set one by one" : words(e.value ?? null), To: words(to) };
};

/** An action that changes nothing: those marked so, and looking for updates (`plugin.update` with no plugin named). */
const readsOnly = (a: Action, p: Params): boolean => ACTION_ASKS[a] === "reads" || (a === "plugin.update" && p.id === undefined);
/** One named action. In a turn the person's own message didn't start, a change waits for the person's yes: on the engine's own card where it
 *  has one, which then says who wanted it, else on ours. */
async function runAction(d: SettingsTools, a: Action, p: Params, signal?: AbortSignal) {
  // Its own card, in any turn: which tools, and from what to what.
  if (a === "tool.setPermission") return setToolPermissions(d, p, signal);
  const who = wisher(d);
  const reads = readsOnly(a, p);
  // The person told it to: the plugin's record says who added it for them.
  if (who === undefined && a === "plugin.install" && d.bot !== undefined) return underWish({ by: `The bot ${d.nameOf?.("bot", d.bot) ?? d.bot}`, asked: true }, () => act(d, a, p, signal));
  if (who === undefined || reads) return act(d, a, p, signal);
  if (await engineAsks(d, a, p)) return underWish({ by: who, wantedByOther: true }, () => act(d, a, p, signal));
  // One card: a change that has one of ours in any turn (`act`) gets this one instead of it.
  return act(d, a, p, signal, async () => {
    const { title, rows } = await changeWords(d, a, p);
    return confirmChange(d, title, rows, signal);
  });
}

/** The person's own order of their bots: the one they drag in their list, by the same rules (protocol `bot-order.ts`). */
async function orderBots(d: SettingsTools, p?: Params) {
  const [{ order }, { bots }, { summaries }] = await Promise.all([d.dispatch("bot.order", {}), d.dispatch("bot.records", {}), d.dispatch("bot.summaries", {})]) as
    [{ order: BotOrder }, { bots: { id: string; name: string | { en: string } }[] }, { summaries: { id: string; last?: { at: number } }[] }];
  const at = new Map(summaries.map((s) => [s.id, s.last?.at] as const));
  const rows = bots.map((b): OrderedBot => { const lastAt = at.get(b.id); return { id: b.id, name: typeof b.name === "string" ? b.name : b.name.en, ...(lastAt === undefined ? {} : { lastAt }) }; });
  const seen = (o: OrderOfBots) => { const now = arrangeBots(rows, o), line = ({ id, name }: OrderedBot) => ({ id, name }); return { pinned: now.pinned.map(line), others: now.others.map(line), ...(o.others === undefined ? { byLastMessage: true } : {}) }; };
  if (p === undefined) return show(seen(order));
  let next: OrderOfBots;
  if (p.order !== undefined) next = p.order as OrderOfBots;
  else {
    const q = p as { id: string; pinned?: boolean; at?: "first" | "last"; before?: string; after?: string };
    const beside = q.before ?? q.after, now = arrangeBots(rows, order);
    if (![q.id, ...(beside === undefined ? [] : [beside])].every((id) => rows.some((b) => b.id === id)) || beside === q.id) return { text: "No change made. No such bot: read bot.order.", isError: true };
    if (q.at === undefined && beside === undefined) next = pinBot(rows, order, q.id, q.pinned!);
    else {
      const stands = (id: string) => now.pinned.some((b) => b.id === id);
      const pinned = beside === undefined ? q.pinned ?? stands(q.id) : stands(beside);
      if (q.pinned !== undefined && q.pinned !== pinned) return { text: `No change made. ${beside} is ${pinned ? "pinned" : "not pinned"}, and so is a bot beside it.`, isError: true };
      const group = (pinned ? now.pinned : now.others).filter((b) => b.id !== q.id);
      const index = beside === undefined ? (q.at === "first" ? 0 : group.length) : group.findIndex((b) => b.id === beside) + (q.after === undefined ? 0 : 1);
      next = placeBot(rows, order, q.id, { pinned, index });
    }
  }
  const kept = (await d.dispatch("bot.setOrder", { order: next }) as { order: BotOrder }).order;
  return show({ ...seen(kept), undo: { action: "bot.setOrder", params: { order } } });
}

async function act(d: SettingsTools, a: Action, p: Params, signal?: AbortSignal, mayI?: () => Promise<boolean>) {
  // Do not accept RPC control fields, card answers, grants, or credential material from the model.
  if (["key", "card", "confirm", "confirmed", ...(a === "plugin.remove" ? [] : ["deleteData"])].some(k => k in p)) return unchanged("Leave out key, card, confirm, confirmed and deleteData: MOSS asks the person itself.");
  p = STRICT[a]?.parse(p) ?? p;
  if (a === "bot.edit" && (p.patch as Params | undefined)?.manageSettings !== undefined) return { text: "No change made. " + ONLY_MOSS, isError: true };
  if (a === "bot.edit") z.strictObject({ name: z.string().optional(), model: z.string().nullable().optional(), effort: z.string().nullable().optional(),
    face: z.record(z.string(), z.unknown()).optional(), visualAnswers: z.boolean().optional(), ownWork: z.boolean().optional() }).parse(p.patch);
  if (a === "plugin.field") {
    const { id, field, value } = z.strictObject({ id: key, field: key, value: SettingValue }).parse(p);
    if (mayI !== undefined && !await mayI()) return NOT_ALLOWED;
    const r = await d.dispatch("plugin.settings.set", { id, key: field, value, noSecret: true }) as { applied: boolean };
    return ok(r.applied ? "Field changed. Restore the previous value to undo." : "Waiting for the person's plugin card.");
  }
  if (a === "plugin.install") {
    const from = (p.source as Params | undefined)?.from;
    if (from === "folder" || (from === "wrap" && (p.source as Params).kind !== "mcp-url")) return { text: byHand(BY_HAND.pluginFromFile), isError: true };
    z.union([z.object({ from: z.enum(["index", "npm"]) }), z.strictObject({ from: z.literal("wrap"), kind: z.literal("mcp-url"), value: url })]).parse(p.source);
  }
  if (mayI !== undefined && !await mayI()) return NOT_ALLOWED;
  if (a === "bot.order" || a === "bot.setOrder") return orderBots(d, a === "bot.order" ? undefined : p);
  if (a === "cli.path.get" || a === "cli.path.set") {
    if (d.terminal === undefined) return unchanged(NOT_HERE);
    const r = await (a === "cli.path.get" ? d.terminal.get() : d.terminal.set(p.on as boolean));
    if (a === "cli.path.set") d.changed?.("neighbours");
    return show({ result: r, ...(a === "cli.path.set" ? { undo: undoOf(a) } : {}) });
  }
  if (a === "plugin.update") {
    const r = await d.dispatch(a, p.id === undefined ? { list: true } : { id: p.id, card: true }) as { offered?: unknown[] };
    return show({ ...r, ...(p.id !== undefined && r.offered?.length ? { waiting: "The person's card. Check the result after they answer." } : {}) });
  }
  if (a === "reads.remove" && changePolicy[a] === "ask" && mayI === undefined) {
    if (!await confirmChange(d, "Remove this read restriction?", { Rule: readRule.parse(p.rule) }, signal)) return NOT_ALLOWED;
  }
  if (a === "device.pair.begin" || a === "plugin.auth.signIn") {
    if (d.bot === undefined) return unchanged("The person does this in Settings.");
    const step = await d.step({ bot: d.bot, ...(a === "device.pair.begin" ? {} : { provider: key.parse(p.id), index: z.number().int().min(0).max(31).parse(p.index) }) });
    if (!(step as { ok?: boolean })?.ok) return unchanged("MOSS's window isn't open on this environment, so the step wasn't shown: ask the person to open it.");
    return ok(a === "device.pair.begin" ? "Pairing code shown in chat. Compare all four words before approving. Revoke the device to undo." :
      "Sign-in started. Finish in the browser, then check plugin.auth.list. Sign out to undo.");
  }
  if (a === "routine.get" || a === "routine.edit" || a === "routine.remove") {
    const routines = d.routines();
    if (!routines) return unchanged(NOT_HERE);
    if (a === "routine.get") {
      const q = SESSIONS_METHODS.routineGet.params.parse(p);
      return show(routines.read(q.id, q.bot));
    }
    if (a === "routine.remove") {
      const q = SESSIONS_METHODS.routineRemove.params.parse(p);
      const { routine } = routines.read(q.id, q.bot);
      await routines.remove(q.id);
      return ok(`Removed the routine ${JSON.stringify(routine.name)}.`);
    }
    const q = SESSIONS_METHODS.routineEdit.params.parse(p);
    return show({ changed: await routines.edit(q.id, q.bot, q.patch), undo: undoOf(a) });
  }
  if (a === "coding.list" || a === "coding.get" || a === "coding.set") {
    if (d.texts === undefined) return unchanged(NOT_HERE);
    if (a === "coding.list") return show(await d.texts.list());
    const { text, ...of } = p as { project?: string; note?: string; text?: string | null };
    if (a === "coding.get") return show({ text: await d.texts.read(of) });
    await d.texts.set(of, text as string | null);
    return ok(`Changed. ${undoOf(a)}.`);
  }
  if (a === "reads.list") return show(readRules(d.home));
  if (a === "reads.deny" || a === "reads.remove") {
    const rule = readRule.parse(p.rule);
    setReadRule(d.home, rule, a === "reads.deny");
    d.changed?.("reads");
    return ok((a === "reads.deny" ? "Denied " : "Removed ") + rule + ". " + undoOf(a) + ".");
  }
  const r = await d.dispatch(a, CARDED.has(a) ? { ...p, card: true } : p) as Params;
  if (NEIGHBOURS.has(a)) d.changed?.("neighbours");
  if (a === "plugin.install" && typeof r.id === "string") {
    d.added?.(r.id);
    if (r.card) return ok(`Waiting for the person's card, so ${r.id} isn't added yet. Should it then need a sign-in, they are asked for it here; plugin.list shows what still waits.`);
  }
  if (r.card || r.applied === false) return ok("Waiting for the person's card. Check the result after they answer.");
  if (a === "routine.runNow") return ok(`A run of it has started (session ${String(r.session)}). It isn't finished: how it goes isn't known yet.`);
  if (a === "account.signOut") return ok("Signed out on this environment. Sign in again to reconnect.");
  if (a === "bot.remove") return ok("Archived " + p.id + ". Use bot.restore with the same id to bring it back.");
  if (a === "bot.restore") return ok("Restored " + p.id + ". Use bot.remove with the same id to archive it again.");
  if (a === "plugin.list") return show((r.plugins as Params[]).map(({ id, name, enabled, state, labels }) => {
    const waits = enabled === true ? d.waiting?.(String(id)) : undefined;
    return { id, name, enabled, state, labels, ...(waits === undefined ? {} : { waits }) };
  }));
  if (a.endsWith(".list") || a === "bot.records" || a === "plugin.index.search" || a === "tool.permissions" || a === "notify.mutes" || a === "device.relay.get") return show(r);
  return show({ applied: a, result: r, undo: undoOf(a) });
}

const schemas = new Map<string, Record<string, unknown>>();
function inputSchema(name: string, schema: z.ZodType) {
  if (!schemas.has(name)) schemas.set(name, z.toJSONSchema(schema, { io: "input" }));
  return schemas.get(name)!;
}

/** Only settings hosted by the selected environment accept a destination. Other actions run here. */
export function settingsAtAttachment(d: SettingsTools, def: CoreToolDef): CoreToolDef {
  const place = d.attachment;
  if (!place) return def;
  const targets = ["SettingsSearch", "SettingsGet", "SettingsSet"].includes(def.name);
  return {
    ...def,
    inputSchema: targets || def.name === "Secrets" ? withoutTarget(def.inputSchema) : def.inputSchema,
    async run(raw, extra) {
      const current = place.current();
      const input = (raw ?? {}) as Record<string, unknown>;
      if (def.name === "SettingsAction" && typeof input.action === "string" && input.action.startsWith("routine.")) return def.run(raw, extra);
      if (!targets && !(def.name === "Secrets" && input.action === "setting")) {
        if (current !== place.self) return { text: attachFirst(place.self), isError: true };
        return def.run(raw, extra);
      }
      const given = input.environment_id ?? input.environment;
      if (typeof given === "string") {
        const at = (d.environments ?? PLAIN_ENVIRONMENTS).nameOf(given);
        if ("refused" in at) return { text: at.refused, isError: true };
        if (at.name !== current) return { text: attachFirst(at.name), isError: true };
      }
      const { environment: _old, ...rest } = input;
      return def.run({ ...rest, environment_id: current }, extra);
    },
  };
}

export function settingsTools(d: SettingsTools): CoreToolDef[] {
  const tool = <T>(name: string, description: string, schema: z.ZodType<T>, run: (input: T, signal?: AbortSignal) => Promise<{text:string; isError:boolean}>, readOnly = false): CoreToolDef => ({
    name, description, readOnly, inputSchema: inputSchema(name, schema),
    async run(raw, extra) {
      if (!d.granted()) return NOT_GRANTED;
      if (extra?.signal?.aborted) return unchanged("The turn was stopped.");
      // (`environment` is what the field was called before.)
      const { environment, ...rest } = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      const parsed = schema.safeParse(environment === undefined || name === "SettingsAction" ? raw : { environment_id: environment, ...rest });
      if (!parsed.success) return wrongFields(parsed.error);
      try { return await run(parsed.data, extra?.signal); }
      catch (err) {
        if (err instanceof NoEnvironment) return unchanged(err.message);
        if (err instanceof z.ZodError) return wrongFields(err);
        const action = (parsed.data as { action?: string }).action as Action | undefined;
        const reading = readOnly || (name === "SettingsAction" && action !== undefined && readsOnly(action, (parsed.data as { params?: Params }).params ?? {}));
        return { text: failureOf(err, undefined, reading) ?? "Could not complete the request. Check the ID, fields and environment, then read the current state.", isError: true };
      }
    },
  });
  const here = async (given?: string) => {
    const at = given === undefined ? undefined : (d.environments ?? PLAIN_ENVIRONMENTS).nameOf(given);
    if (at !== undefined && "refused" in at) throw new NoEnvironment(at.refused);
    const c = (await d.list.list(app, at?.name).catch((err: unknown) => { if (isContractError(err, "not_found")) return []; throw err; })).find(x => at !== undefined || x.self);
    if (c === undefined) throw new NoEnvironment(`There is no environment ${(given ?? "").slice(0, 80)}.`);
    return c;
  };
  // MOSS's window keeps a few settings itself: they are read and set there, on this environment alone.
  const inWindow = async (c: { self: boolean }, set?: { id: string; value: string | boolean }) => c.self ? (await d.window?.(set)) ?? [] : [];
  const windowRow = (w: WindowSetting) => ({ ...w, change: "yes" });
  return [
    tool("SettingsSearch", "Find settings by words in the title, section, help or options. Empty query lists all. Use nextOffset as offset. byHand names what only the person can do and where: say that place in plain words.", search, async p => {
      const c = await here(p.environment_id);
      const own = (await inWindow(c)).filter(w => matches(["menu bar window appearance", w.title, w.id, ...w.choices?.map(x => x.title) ?? []].join(" "), p.query))
        .map(({ id, title, value, kind, choices }) => ({ id, title, value, kind, change: "yes", ...few(choices) }));
      const hand = p.offset === 0 && c.self ? Object.values(BY_HAND).filter(h => matches([h.title, h.where].join(" "), p.query)) : [];
      return show({ environment: (d.environments ?? PLAIN_ENVIRONMENTS).said(c.computer), online: c.online, ...page([...c.entries.filter(e => matches([e.section, e.title, e.help, e.id, ...e.choices?.map(x => x.title) ?? []].join(" "), p.query))
        .map(({ id, title, value, kind, change, choices }) => ({ id, title, value, kind, change, ...few(choices) })), ...own], p.offset), ...(hand.length ? { byHand: hand } : {}), ...(p.offset === 0 && matches("let give another bot change manage settings secrets access", p.query) && p.query !== "" ? { note: ONLY_MOSS } : {}) });
    }, true),
    tool("SettingsGet", "Read by ID. For long lists such as models, filter choices with query and page with offset.", get, async p => {
      const c = await here(p.environment_id);
      const e = c.entries.find(x => x.id === p.id);
      const w = e === undefined && p.id.startsWith("window.") ? (await inWindow(c)).find(x => x.id === p.id) : undefined;
      if (w) return show(windowRow(w));
      if (!e) return { text: "No matching setting. Use SettingsSearch.", isError: true };
      const list = e.choicesFrom && e.section !== "telemetry" ? await d.list.choiceList({ computer: c.computer, list: e.choicesFrom }) : undefined;
      return show({ ...e, ...(list ? page(list.choices.filter(x => matches(x.title + " " + x.value, p.query)), p.offset) : {}), ...(list?.reset ? { reset: "Set value to null to use the default." } : {}), ...(list?.more ? { others: "It takes a value that isn't listed too." } : {}) });
    }, true),
    tool("SettingsSet", "Set an ID to a listed value. Use Secrets for secret values. Null removes a key. Tell the person what changed.", set, async (p, signal) => {
      const c = await here(p.environment_id);
      const e = c.entries.find(x => x.id === p.id);
      if (!e && p.id.startsWith("window.")) {
        const before = (await inWindow(c)).find(x => x.id === p.id);
        if (before === undefined) return { text: "No change made. MOSS keeps this in its own window: open MOSS on this environment first.", isError: true };
        if (typeof p.value !== typeof before.value || (before.choices && !before.choices.some(x => x.value === p.value))) return { text: "No change made. Choose one of its values.", isError: true };
        if (wisher(d) !== undefined && !await confirmChange(d, "Change this setting?", { Environment: c.computer, Setting: before.title, ...fromTo(before, p.value) }, signal)) return NOT_ALLOWED;
        if (!d.granted() || signal?.aborted) return NOT_GRANTED;
        let after: WindowSetting | undefined;
        try { after = (await inWindow(c, { id: p.id, value: p.value as string | boolean })).find(x => x.id === p.id); }
        catch (err) {
          if (!mayHaveRun(err)) throw err;
          return { text: "It may have been done: MOSS's window didn't answer, so the setting may or may not be changed.", isError: true };
        }
        if (after?.value !== p.value) return unchanged("MOSS's window didn't take the value.");
        d.changed?.("neighbours");
        return ok(after.title + " is now " + JSON.stringify(after.value) + ". Undo by setting " + p.id + " to " + JSON.stringify(before.value) + ".");
      }
      if (!e) return unchanged(`No setting has the id ${JSON.stringify(p.id.slice(0, 120))}: find it with SettingsSearch.`);
      if (!c.online) return { text: `No change made. ${c.computer} is offline.`, isError: true };
      if (e.kind === "secret" && p.value !== null) return { text: d.bot === undefined ? "No change made. The person enters a secret in Settings themselves." : "No change made. A secret goes through Secrets, never the chat.", isError: true };
      if (e.section === "telemetry" && p.value === true) return unchanged("Only the person can turn this on by hand in Settings, Telemetry.");
      const hand = HAND_ROWS[e.id];
      if (hand !== undefined && e.change !== "yes" && e.change !== "confirm") return { text: `No change made. On ${c.computer}: ${byHand(hand)}`, isError: true };
      if (e.change === "here") return { text: "No change made. " + (e.hereLine ?? `The person changes this on ${c.computer}, in Settings.`), isError: true };
      if (e.change === "no") return { text: "No change made. " + (d.bot === undefined && (e.id === "devices.main" || (e.id.startsWith("plugin:") && e.kind !== "state")) ? "The person changes this in Settings." : e.id.startsWith("plugin:") && e.kind !== "state" ? "This field has its own card: use plugin.field." : e.id === "devices.main" ? "Use main.set." : "It only shows a state: " + JSON.stringify(e.value) + "."), isError: true };
      if (PERSONS_TURN_ONLY.has(e.id) && d.origin() !== "user") return { text: `No change made. ${e.title} changes only when the person asks for it in a message of their own.`, isError: true };
      if (e.id === "computer.level" && p.value !== "ask-risky" && p.value !== "automatic") return unchanged("Choose Ask if risky or Fully automatic.");
      const isLevel = e.id === "computer.level" || e.id === "coding.startLevel";
      if (isLevel && !e.choices?.some(c => c.value === p.value)) return unchanged("Choose one of its listed levels.");
      const policy = isReviewSetting(e.id) ? changePolicy["model.reviewer"] : e.kind === "secret" ? changePolicy.secret : isLevel ? changePolicy["computer.level"] : e.id.startsWith("tools:") ? changePolicy["tools:"] : e.id.startsWith("opensky:") ? changePolicy["opensky:"] : isBotLan(e.id) ? changePolicy["bot.lan"] : isProxy(e.id) ? changePolicy["browser.proxy"] : undefined;
      // Said before a card: there is nothing to say yes to, and no card shows a password.
      const refused = e.id === "browser.proxyAddress" && typeof p.value === "string" ? proxyAddressRefused(p.value) : undefined;
      if (refused !== undefined) return unchanged(refused);
      // The owner marks a raise against the saved level, even when the displayed choice is already Ask if risky.
      const ask = (isLevel && e.choices?.some(c => c.value === p.value && c.confirm) === true) || (policy?.(e, p.value) ?? false);
      if (ask && d.bot === undefined && isLevel) return { text: `No change made. Only the person raises a level: in Settings, Approval level, on ${c.computer}.`, isError: true };
      if ((ask || wisher(d) !== undefined) && !await confirmChange(d, !ask || isReviewSetting(e.id) ? "Change this setting?" : e.kind === "secret" ? "Remove this key?" : isLevel ? "Raise the approval level?" : e.id === "opensky:connect" ? "Connect this browser?" : e.id === "opensky:locked" ? "Let apps be seen while this Mac is locked?" : e.id.startsWith("opensky:") ? "Always allow this app?" : isBotLan(e.id) ? "Let this bot reach your local network?" : isProxy(e.id) ? "Change the proxy of the built-in browser?" : TOOLS_ASK[p.value as ToolPermission] ?? "Change these tools?",
        { Environment: c.computer, ...pluginOf(e.id), Setting: e.title, ...(ask && (isProxy(e.id) || isBotLan(e.id)) ? { ...fromTo(e, p.value), ...(p.value === "explicit" ? { Address: said(c.entries.find((x) => x.id === "browser.proxyAddress")?.value ?? null) } : {}) } : ask && !e.id.startsWith("tools:") ? { ID: e.id, To: String(p.value) } : fromTo(e, p.value)) }, signal)) return NOT_ALLOWED;
      if (!d.granted() || signal?.aborted) return NOT_GRANTED;
      const { entry } = await d.list.set(app, { computer: c.computer, id: e.id, value: p.value, confirmed: ask, byBot: true });
      return ok(e.kind === "secret" ? "Key removed. The person can enter it again in Settings." :
        entry.title + " is now " + JSON.stringify(entry.value) + ". Undo by setting " + e.id + " to " + JSON.stringify(e.value) + ".");
    }),
    tool("SettingsAction", "Use a named action and its params object. Never send a secret. The person answers cards. Only you have these tools: no other bot can be given them, and say so when asked.\n" +
      Object.entries(actions).map(([a, hint]) => a + " " + hint).join("\n"), action, (p, signal) => runAction(d, p.action, p.params, signal).catch((err: unknown) => {
      // Params the engine's own check turned away (`ipc/moss.ts`, `rpc/handler.ts`): the action's line says what it takes. Any other
      // refusal under that code has its own cause, said below.
      if ((err as { code?: unknown } | null)?.code !== ERR.INVALID_PARAMS || (err as { data?: unknown }).data !== undefined || !PARAMS_CHECK.test((err as Error).message)) throw err;
      return unchanged(`Check params. ${p.action} takes: ${actions[p.action]}.`);
    })),
  ];
}
