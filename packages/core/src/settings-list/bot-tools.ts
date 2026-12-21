import { changePolicy } from "./change-policy";
import { SettingValue, SESSIONS_METHODS, type BotRecordView, type SettingsEntry, type TurnOrigin } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { ApprovalRequest } from "../contracts/approval-broker";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import type { SettingsList } from "./service";
import type { RoutineEngine } from "../routines/engine";
import { liveSdkSettings, updateSdkSettings } from "../sdk-files";

export function managesSettings(record: Pick<BotRecordView, "madeBy" | "manageSettings"> | undefined) {
  return record?.madeBy.kind === "default" || (record?.madeBy.kind === "move" && record.madeBy.plugin === "alpha") || record?.manageSettings === true;
}

export interface SettingsTools {
  list: Pick<SettingsList, "list" | "choices" | "set">;
  bot: string;
  session: string;
  home: string;
  origin(): TurnOrigin;
  granted(): boolean;
  request(req: ApprovalRequest, signal?: AbortSignal): Promise<boolean>;
  dispatch(method: string, params: unknown): Promise<unknown>;
  step(params: { bot: string; provider?: string; index?: number }): Promise<unknown>;
  routines(): Pick<RoutineEngine, "edit" | "read"> | undefined;
}

const actions = {
  "bot.records": "List bots and their session IDs",
  "bot.create": "name, optional instructions, model, effort and face. Undo with bot.remove",
  "bot.edit": "id, patch with name, model, effort, face or visualAnswers. Restore previous fields with bot.edit",
  "bot.remove": "id. Archive, undo with bot.restore",
  "bot.restore": "id. Undo with bot.remove",
  "bot.delete": "id. Permanently delete, no undo",
  "session.delete": "id. Permanently delete conversation, no undo",
  "home.erase": "Erase everything here, no undo",
  "account.signOut": "Sign out here. Sign in again to reconnect",
  "routine.list": "Optional bot. Create with the Routine tool",
  "routine.get": "bot, id",
  "routine.edit": "bot, id, patch with schedule, name, instructions, paused, model or effort. Restore previous fields with routine.edit",
  "plugin.field": "Change a plugin field marked as requiring its own card. id is the plugin ID, field the setting key, value the new value. Undo with the prior value",
  "plugin.list": "List installed plugins including providers",
  "plugin.index.search": "query to find a plugin",
  "plugin.install": "source {from:index, id} or {from:npm, name}, optional version. Undo with plugin.remove",
  "plugin.setEnabled": "id, enabled boolean. Reverse to undo",
  "plugin.remove": "id. Reinstall to restore the plugin, sign in again",
  "plugin.auth.list": "id to discover provider sign-in methods and indexes",
  "plugin.auth.signIn": "id, index for browser sign-in. For API keys use Secrets. Switch via model.default. Undo with plugin.auth.signOut",
  "plugin.auth.signOut": "id, index. Sign in again to restore",
  "device.list": "List device IDs",
  "device.pair.begin": "Show code in chat. Compare words on the pairing card. Undo with device.revoke",
  "device.rename": "id, name. Rename again to undo",
  "device.revoke": "id. Pair again to restore",
  "main.set": "device ID in device. Select the previous environment to undo",
  "tool.permissions": "List servers, tools and permissions",
  "tool.setPermission": "server, optional tool, permission allow/ask/deny. Reset with ask",
  "tool.setAvailability": "server, optional tool, availability always/on-demand/off. Restore prior availability to undo",
  "tool.takeBackRule": "server, tool, bot. Allow again on its next card",
  "notify.mutes": "List muted plugins",
  "notify.setMuted": "pluginId, muted boolean. Reverse to undo",
  "reads.list": "List denied reads here",
  "reads.deny": "rule such as Read(~/Private/**). Undo with reads.remove",
  "reads.remove": "exact rule. Restore with reads.deny",
} as const;
type Action = keyof typeof actions;
type Params = Record<string, unknown>;

export async function confirmChange(d: SettingsTools, title: string, details: Record<string, string>, signal?: AbortSignal) {
  const ok = await d.request({
    kind: "change", change: "core-setting", origin: d.origin(), session: d.session, bot: d.bot, computers: [], effect: "other",
    fields: { title: { type: "text", text: title }, detail: { type: "rows", rows: Object.entries(details).map(([label, value]) => ({ label, value, name: true })) } },
  }, signal);
  return ok && !signal?.aborted && d.granted();
}

const app = { kind: "app" } as const;
const env = z.string().min(1).optional().describe("Environment name. Defaults to this one.");
const key = z.string().min(1).max(300);
const search = z.strictObject({ query: z.string().default(""), environment: env, offset: z.number().int().nonnegative().default(0) });
const get = search.extend({ id: key });
const set = z.strictObject({ id: key, environment: env, value: SettingValue });
const action = z.strictObject({ action: z.enum(Object.keys(actions) as Action[]), params: z.record(z.string(), z.unknown()).default({}) });
const page = (rows: unknown[], offset: number) => ({ rows: rows.slice(offset, offset + 40), ...(rows.length > offset + 40 ? { nextOffset: offset + 40 } : {}) });
const matches = (text: string, query: string) => query.toLowerCase().split(/\s+/).every(word => text.toLowerCase().includes(word));
const denied = { text: "No change made.", isError: true };
const ok = (text: string) => ({ text, isError: false });
const show = (v: unknown) => ok(JSON.stringify(v));
const readRule = z.string().max(2048).regex(/^Read(?:\(.+\))?$/);

async function runAction(d: SettingsTools, a: Action, p: Params, signal?: AbortSignal) {
  // Do not accept RPC control fields, card answers, grants, or credential material from the model.
  if (["key", "card", "confirm", "confirmed", "deleteData"].some(k => k in p)) return denied;
  if (a === "bot.edit") z.strictObject({ name: z.string().optional(), model: z.string().nullable().optional(), effort: z.string().nullable().optional(),
    face: z.record(z.string(), z.unknown()).optional(), visualAnswers: z.boolean().optional() }).parse(p.patch);
  if (a === "plugin.field") {
    const { id, field, value } = z.strictObject({ id: key, field: key, value: SettingValue }).parse(p);
    const r = await d.dispatch("plugin.settings.set", { id, key: field, value, noSecret: true }) as { applied: boolean };
    return ok(r.applied ? "Field changed. Restore the previous value to undo." : "Waiting for the person's plugin card.");
  }
  if (a === "plugin.install") z.object({ from: z.enum(["index", "npm"]) }).parse(p.source);
  if (a === "reads.remove" && changePolicy[a] === "ask") {
    if (!await confirmChange(d, "Remove this read restriction?", { Rule: readRule.parse(p.rule) }, signal)) return denied;
  }
  if (a === "tool.setPermission" && changePolicy[a](p)) {
    const server = key.parse(p.server);
    const tool = p.tool === undefined ? undefined : key.parse(p.tool);
    const current = await d.dispatch("tool.permissions", {}) as { plugins?: { server: string; tools: { name: string; permission: string }[] }[] };
    const tools = current.plugins?.find(row => row.server === server)?.tools.filter(t => tool === undefined || t.name === tool);
    if (tools?.length && tools.every(t => t.permission === "allow")) return ok("Already set to Always allow. Set permission to ask to reset.");
    if (!await confirmChange(d, "Always allow these tools?", { Server: server, Tool: tool ?? "All tools" }, signal)) return denied;
  }
  if (a === "device.pair.begin" || a === "plugin.auth.signIn") {
    const step = await d.step({ bot: d.bot, ...(a === "device.pair.begin" ? {} : { provider: key.parse(p.id), index: z.number().int().min(0).max(31).parse(p.index) }) });
    if (!(step as { ok?: boolean })?.ok) return denied;
    return ok(a === "device.pair.begin" ? "Pairing code shown in chat. Compare all four words before approving. Revoke the device to undo." :
      "Sign-in started. Finish in the browser, then check plugin.auth.list. Sign out to undo.");
  }
  if (a === "routine.get" || a === "routine.edit") {
    const routines = d.routines();
    if (!routines) return denied;
    if (a === "routine.get") {
      const q = SESSIONS_METHODS.routineGet.params.parse(p);
      return show(routines.read(q.id, q.bot));
    }
    const q = SESSIONS_METHODS.routineEdit.params.parse(p);
    return show({ changed: await routines.edit(q.id, q.bot, q.patch), undo: actions[a] });
  }
  if (a === "reads.list") return show((liveSdkSettings(d.home).permissions?.deny ?? []).filter(r => readRule.safeParse(r).success));
  if (a === "reads.deny" || a === "reads.remove") {
    const rule = readRule.parse(p.rule);
    updateSdkSettings(d.home, s => {
      const before = s.permissions?.deny ?? [];
      if (!Array.isArray(before) || before.some(x => typeof x !== "string")) throw Error();
      const deny = a === "reads.deny" ? before.includes(rule) ? before : [...before, rule] : before.filter(x => x !== rule);
      return { ...s, permissions: { ...s.permissions, deny } };
    });
    return ok((a === "reads.deny" ? "Denied " : "Removed ") + rule + ". " + actions[a]);
  }
  const r = await d.dispatch(a, a === "plugin.auth.signOut" || a === "plugin.remove" ? { ...p, card: true } : p) as Params;
  if (r.card || r.applied === false) return ok("Waiting for the person's card. Check the result after they answer.");
  if (a === "account.signOut") return ok("Signed out on this environment. Sign in again to reconnect.");
  if (a === "bot.remove") return ok("Archived " + p.id + ". Use bot.restore with the same id to bring it back.");
  if (a === "bot.restore") return ok("Restored " + p.id + ". Use bot.remove with the same id to archive it again.");
  if (a === "plugin.list") return show((r.plugins as Params[]).map(({ id, name, enabled, state, labels }) => ({ id, name, enabled, state, labels })));
  if (a.endsWith(".list") || a === "bot.records" || a === "plugin.index.search" || a === "tool.permissions" || a === "notify.mutes") return show(r);
  return show({ applied: a, result: r, undo: actions[a] });
}

const schemas = new Map<string, Record<string, unknown>>();
function inputSchema(name: string, schema: z.ZodType) {
  if (!schemas.has(name)) schemas.set(name, z.toJSONSchema(schema, { io: "input" }));
  return schemas.get(name)!;
}

export function settingsTools(d: SettingsTools): CoreToolDef[] {
  const tool = <T>(name: string, description: string, schema: z.ZodType<T>, run: (input: T, signal?: AbortSignal) => Promise<{text:string; isError:boolean}>, readOnly = false): CoreToolDef => ({
    name, description, readOnly, inputSchema: inputSchema(name, schema),
    async run(raw, extra) {
      if (!d.granted() || extra?.signal?.aborted) return denied;
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return { text: "Check the tool fields. Never include secret values.", isError: true };
      try { return await run(parsed.data, extra?.signal); }
      catch { return { text: "Could not complete the request. Check the ID, fields and environment, then read the current state.", isError: true }; }
    },
  });
  const here = async (environment?: string) => (await d.list.list(app, environment)).find(c => environment !== undefined || c.self)!;
  return [
    tool("SettingsSearch", "Find settings by words in the title, section, help or options. Empty query lists all. Use nextOffset as offset.", search, async p => {
      const c = await here(p.environment);
      return show({ environment: c.computer, online: c.online, ...page(c.entries.filter(e => matches([e.section, e.title, e.help, e.id, ...e.choices?.map(x => x.title) ?? []].join(" "), p.query))
        .map(({ id, title, value, kind, change }) => ({ id, title, value, kind, change })), p.offset) });
    }, true),
    tool("SettingsGet", "Read by ID. For long lists such as models, filter choices with query and page with offset.", get, async p => {
      const c = await here(p.environment);
      const e = c.entries.find(x => x.id === p.id);
      if (!e) return { text: "No matching setting. Use SettingsSearch.", isError: true };
      return show({ ...e, ...(e.choicesFrom ? page((await d.list.choices({ computer: c.computer, list: e.choicesFrom })).filter(x => matches(x.title + " " + x.value, p.query)), p.offset) : {}) });
    }, true),
    tool("SettingsSet", "Set an ID to a listed value. Use Secrets for secret values. Null removes a key. Tell the person what changed.", set, async (p, signal) => {
      const c = await here(p.environment);
      const e = c.entries.find(x => x.id === p.id);
      if (!e || !c.online || e.change === "no" || e.change === "here" || (e.kind === "secret" && p.value !== null)) return denied;
      const policy = e.kind === "secret" ? changePolicy.secret : e.id === "computer.level" ? changePolicy["computer.level"] : e.id.startsWith("tools:") ? changePolicy["tools:"] : undefined;
      const ask = policy?.(e, p.value) ?? false;
      if (ask && !await confirmChange(d, e.kind === "secret" ? "Remove this key?" : e.id === "computer.level" ? "Raise the approval level?" : "Always allow these tools?",
        { Environment: c.computer, Setting: e.title, ID: e.id, To: String(p.value) }, signal)) return denied;
      if (!d.granted() || signal?.aborted) return denied;
      const { entry } = await d.list.set(app, { computer: c.computer, id: e.id, value: p.value, confirmed: ask, byBot: true });
      return ok(e.kind === "secret" ? "Key removed. Supply it again through Secrets to restore." :
        entry.title + " is now " + JSON.stringify(entry.value) + ". Undo by setting " + e.id + " to " + JSON.stringify(e.value) + ".");
    }),
    tool("SettingsAction", "Use a named action and its params object. Never send a secret. The person answers cards.\n" +
      Object.entries(actions).map(([a, hint]) => a + " " + hint).join("\n"), action, (p, signal) => runAction(d, p.action, p.params, signal)),
  ];
}
