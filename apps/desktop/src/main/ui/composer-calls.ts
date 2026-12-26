// What the `composer` spot hands whichever entry the core mounted in it (spec §5.5): the user's send, the models the
// session can switch to, a model switch, and interrupt and stop. Any plugin's composer gets them, the bundled one or a
// third party's that the user picked: the core decides from the mount IT made (which entry sits in which spot, for which
// session) and from the key press or click it saw, never from anything the frame says.
//
//   models      a read.
//   setModel    on a bot's main conversation it changes a user layer: an entry whose plugin holds `bots.edit` (its OK card
//               says it changes your bots' settings) sends it on the app's own connection, any other plugin's goes on its
//               own `layer` connection, where the core turns it into the sealed card it raises for a user-layer change. On
//               any other session it is `session.setModel`, a session's own, with the gesture.
//   setOption   one of the session agent's other options (`models`' `options`): `session.setConfig` on the app's own connection,
//               with the gesture; the engine refuses it for a bot's conversation and for an option MOSS has its own control for.
//   setLevel    the session's own approval level, or none of its own (it follows its environment's again): `session.setLevel` on the app's
//               own connection, with the gesture, from MOSS's own composer alone. Where it ends at Fully automatic the person first says
//               yes in main's own dialog (the one Settings asks with), which alone sends `confirmed`; a page's own word for it is dropped.
//   interrupt   `session.interrupt`, stop: `session.stop`: the spot and the gesture.
//   commands    a read for the slash menu: `command.list` joined with `plugin.list`, only the commands of plugins that
//               are on, OK'd and running, each with its plugin's name and scope, the bot's own plugin's first.
//   runCommand  `command.run` on the app's own connection: the user asking that plugin, so its handler is told the user
//               called and acts with exactly the plugin's own powers (a carded action still raises its card). Only a
//               command `commands` lists now, with the gesture; the args go to that command's plugin alone.
//   `commands` and `runCommand` need the `commands.run` capability (its OK card warns that it runs your plugins' commands as
//   you when you press a key in it; the command runs with the commanded plugin's own powers, never the caller's). No entry
//   gets them by its id (F2).
// Every acting call spends one key press or click the main process saw come to the window (the SendGate).

import { LEVELS, type Level } from "@waifucave/moss-protocol";

export const COMPOSER_OPS = ["models", "setModel", "setOption", "setLevel", "interrupt", "stop", "commands", "runCommand"] as const;
export type ComposerOp = (typeof COMPOSER_OPS)[number];

/** The composer mount the core made: where it is, which session and bot it was handed, whose it is. */
export interface ComposerMount {
  windowId: number;
  pluginId: string;
  /** The session the composer was mounted for (from the props the declaring document gave the core). */
  session: string;
  bot?: string;
  /** The entry's plugin's granted capabilities (the main process's record of the mount). */
  capabilities: ReadonlySet<string>;
  /** MOSS's own composer, as it ships with the app (the main process's record of the mount). */
  own?: boolean;
}

export interface ComposerRoute {
  composer: ComposerMount | undefined;
  op: unknown;
  args: unknown;
  takeGesture(windowId: number): boolean;
  /** On the app's own connection (the `moss` layer's right). */
  asApp(method: string, params: unknown): Promise<unknown>;
  /** On the entry's own plugin connection: the `layer` role's door. */
  asLayer(pluginId: string, method: string, params: unknown): Promise<unknown>;
  /** Main's own question before a step to Fully automatic (`TreeRoute`'s); without it there is no one to ask, and the answer is no. */
  confirmFullyAutomatic?(windowId: number, q: FullyAutomaticQuestion): Promise<boolean>;
  log(line: string): void;
  refuse(why: string): Error;
}

/** What main asks before Fully automatic: for an environment (Settings), or for one session in it (`session`). */
export interface FullyAutomaticQuestion { environment: string; self: boolean; choice: string; session?: true }

/** A command the slash menu lists: its full name (`<namespace>.<name>`), its plugin, what it says it does, its args
 *  schema, and the plugin's name and scope (which sessions it serves). `own`: the bot's own plugin's. */
export interface ComposerCommand {
  name: string;
  pluginId: string;
  pluginName: string;
  description: string;
  args?: Record<string, unknown>;
  scope?: "bots" | "agents" | "both";
  own: boolean;
}

/** At most this much JSON rides one command's args (the rest of the line, as the composer shaped it). */
export const MAX_COMMAND_ARGS = 100_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The commands of plugins that are on, OK'd and running (a plugin is `running` only after its OK), the bot's own
 *  plugin's first (a bot's id is its plugin's, §6.1), then the rest in the registry's order. */
async function commandsFor(r: ComposerRoute, c: ComposerMount): Promise<ComposerCommand[]> {
  const out: ComposerCommand[] = [];
  for (const { cmd, plugin, top } of await liveCommands(r.asApp)) {
    const scope = plugin.scope === "bots" || plugin.scope === "agents" || plugin.scope === "both" ? plugin.scope : undefined;
    out.push({
      name: cmd.name as string,
      pluginId: cmd.pluginId as string,
      pluginName: typeof plugin.name === "string" ? plugin.name : (cmd.pluginId as string),
      description: typeof cmd.description === "string" ? cmd.description : "",
      ...(isObject(cmd.args) ? { args: cmd.args } : {}),
      ...(scope !== undefined ? { scope } : {}),
      own: c.bot !== undefined && top === c.bot,
    });
  }
  return [...out.filter((x) => x.own), ...out.filter((x) => !x.own)];
}

/** The commands whose plugin is on, OK'd and running (and its top-level plugin too, for a child): the registry's
 *  `command.list` rows with their plugin's `plugin.list` row. The slash menu and a command's key both ask this. */
export async function liveCommands(asApp: (method: string, params: unknown) => Promise<unknown>): Promise<{ cmd: Record<string, unknown>; plugin: Record<string, unknown>; top: string }[]> {
  const [listed, plugins] = await Promise.all([asApp("command.list", {}), asApp("plugin.list", {})]);
  const live = new Map<string, Record<string, unknown>>();
  for (const p of (isObject(plugins) && Array.isArray(plugins.plugins) ? plugins.plugins : []) as unknown[]) {
    if (isObject(p) && typeof p.id === "string" && p.enabled === true && p.state === "running") live.set(p.id, p);
  }
  const out: { cmd: Record<string, unknown>; plugin: Record<string, unknown>; top: string }[] = [];
  for (const cmd of (isObject(listed) && Array.isArray(listed.commands) ? listed.commands : []) as unknown[]) {
    if (!isObject(cmd) || typeof cmd.name !== "string" || typeof cmd.pluginId !== "string") continue;
    const plugin = live.get(cmd.pluginId);
    const top = cmd.pluginId.split("/")[0]!;
    // A child runs only while its top-level plugin does.
    if (plugin === undefined || (top !== cmd.pluginId && !live.has(top))) continue;
    out.push({ cmd, plugin, top });
  }
  return out;
}

const short = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined);

/** Whether `session` is the main conversation of the bot the composer was mounted for: the daemon's own record (`bot.list`'s
 *  `mainSession`), never the id's shape. */
async function isBotMain(r: ComposerRoute, session: string, bot: string | undefined): Promise<boolean> {
  if (bot === undefined) return false;
  const list = (await r.asApp("bot.list", {})) as { bots?: { id?: unknown; mainSession?: unknown }[] } | undefined;
  return list?.bots?.some((b) => b.id === bot && b.mainSession === session) === true;
}

export async function routeComposer(r: ComposerRoute): Promise<unknown> {
  const out = await routeComposerOp(r);
  // One line for each acting call that went through: the method and the outcome, never what it carried or returned.
  if (r.composer !== undefined && r.op !== "models" && r.op !== "commands") r.log(`composer: ${r.composer.pluginId}: ${String(r.op)} went through`);
  return out;
}

async function routeComposerOp(r: ComposerRoute): Promise<unknown> {
  const c = r.composer;
  if (c === undefined) {
    r.log(`composer: ${String(r.op)} refused (not the entry the core mounted in the composer spot, for a session of the moss tree's)`);
    throw r.refuse("this isn't the entry the core mounted in the composer spot");
  }
  const op = COMPOSER_OPS.find((o) => o === r.op);
  if (op === undefined) throw r.refuse("not something the composer spot offers");
  const refuse = (why: string): never => {
    r.log(`composer: ${c.pluginId}: ${op} refused (${why})`);
    throw r.refuse(why);
  };
  if (op === "models") return r.asApp("models.list", { session: c.session });
  if (op === "commands" || op === "runCommand") {
    if (!c.capabilities.has("commands.run")) return refuse("running plugins' commands as you takes the commands.run capability");
    if (op === "commands") return { commands: await commandsFor(r, c) };
    const a = isObject(r.args) ? r.args : {};
    const name = short(a.name, 128);
    if (name === undefined) return refuse("not a command");
    let size = 0;
    try {
      size = a.args === undefined ? 0 : JSON.stringify(a.args).length;
    } catch {
      return refuse("a command's args are data");
    }
    if (size > MAX_COMMAND_ARGS) return refuse("too much for one command");
    // Only a command the menu would list now: on, OK'd and running.
    if (!(await commandsFor(r, c)).some((x) => x.name === name)) return refuse(`no command ${name} is running here`);
    if (!r.takeGesture(c.windowId)) return refuse("a command runs only right after your own key press or click");
    return r.asApp("command.run", { name, ...(a.args === undefined ? {} : { args: a.args }) });
  }
  if (op === "setOption") {
    const o = (r.args ?? {}) as { option?: unknown; value?: unknown };
    const option = short(o.option, 128);
    const value = short(o.value, 200);
    if (option === undefined || value === undefined) return refuse("not an option");
    if (!r.takeGesture(c.windowId)) return refuse("setOption goes only right after the user's own key press or click");
    return r.asApp("session.setConfig", { id: c.session, option, value });
  }
  if (op === "setLevel") {
    if (c.own !== true) return refuse("only MOSS's own composer sets a session's level");
    const wanted = (r.args ?? {}) as { level?: unknown; planning?: unknown };
    if (wanted.level !== null && !(LEVELS as readonly unknown[]).includes(wanted.level)) return refuse("not an approval level");
    const level = wanted.level as Level | null;
    if (wanted.planning === true && level !== "read-only") return refuse("a session plans at read-only");
    if (!r.takeGesture(c.windowId)) return refuse("setLevel goes only right after the user's own key press or click");
    // Plan: the session goes on afterwards with the level it has now, so nothing is raised.
    if (wanted.planning === true) return r.asApp("session.setLevel", { id: c.session, level, planning: {} });
    const session = ((await r.asApp("session.get", { id: c.session })) as { session?: { computer?: unknown; level?: unknown } } | undefined)?.session;
    const listed = (await r.asApp("computer.list", {})) as { computers?: { name?: unknown; level?: unknown; link?: unknown }[] } | undefined;
    const at = listed?.computers?.find((x) => x.name === session?.computer);
    // An environment whose level isn't known here is asked about as the highest one, as the engine asks.
    const ends = level ?? at?.level ?? "automatic";
    if (ends !== "automatic") return r.asApp("session.setLevel", { id: c.session, level });
    const yes = r.confirmFullyAutomatic === undefined ? false
      : await r.confirmFullyAutomatic(c.windowId, { environment: typeof at?.name === "string" ? at.name : "this environment", self: at?.link === "self", choice: "Fully automatic", session: true });
    if (!yes) return refuse("Fully automatic wasn't confirmed: nothing changed");
    return r.asApp("session.setLevel", { id: c.session, level, confirmed: true });
  }
  const a = (r.args ?? {}) as { model?: unknown; effort?: unknown };
  const model = op === "setModel" ? short(a.model, 200) : undefined;
  const effort = a.effort === undefined ? undefined : short(a.effort, 32);
  // A call that is refused for what it says spends nobody's gesture: validate first, take the gesture last.
  if (op === "setModel" && (model === undefined || (a.effort !== undefined && effort === undefined))) return refuse("not a model");
  const main = op === "setModel" ? await isBotMain(r, c.session, c.bot) : false;
  if (!r.takeGesture(c.windowId)) return refuse(`${op} goes only right after the user's own key press or click`);
  if (op === "interrupt") return r.asApp("session.interrupt", { id: c.session });
  if (op === "stop") return r.asApp("session.stop", { id: c.session });
  if (main) {
    const params = { id: c.bot, patch: { model, ...(effort !== undefined ? { effort } : {}) } };
    return c.capabilities.has("bots.edit") ? r.asApp("bot.setUserLayer", params) : r.asLayer(c.pluginId, "bot.setUserLayer", params);
  }
  return r.asApp("session.setModel", { id: c.session, model, ...(effort !== undefined ? { effort } : {}) });
}
