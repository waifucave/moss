// The avatar plugin's host half (moss/character): it serves the plugin's own `figure` MCP server (tools.ts) and hands
// each call to the figures its components draw. A call goes out as `ui.send("figure-tool", { id, cue | status })`,
// which the core stamps with whose call it is (the session, its kind, its bot); a figure that takes it (client/figure.tsx,
// `figureTakesCall`) judges and plays it as it does a controller's cue on `moss.character.figure`, and answers through
// this half's `ui.answered`. The first answer wins; none within ANSWER_MS means no figure took it.
//
// Exports (the SDK's `HostModule`):
//   start(api) / stop(reason)   the host half's lifecycle
//   phoneFigure                 which character a bot has, for the person's phones (the manifest's `figures`)
//   mcp.figure                  serves the `figure` server on one in-process transport
//   ui.answered                 a figure's answer to one call
//   ui.figureChoices            the figures a bot may have on the screen, for its setting
//   ui.importModel, removeModel the person's own models, from a pick in its Settings section (import.ts)
import type { HandlerContext, HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { ImportRefused, importModel, removeModelFiles, type ImportFormat, type OwnModel } from "./import";
import { serveMcp, type McpServerTransport } from "./mcp";
import { FIGURE_TOOLS, runFigureTool } from "./tools";

/** The event the figures listen for (client/figure.tsx `TOOL_EVENT`). */
export const TOOL_EVENT = "figure-tool";
/** How long a call waits for a figure's answer. */
export const ANSWER_MS = 3_000;

type Api = Pick<HostPluginApi, "ui">;
type Kept = Pick<HostPluginApi, "settings" | "activity">;
const waiting = new Map<string, (answer: unknown) => void>();
let n = 0;

/** Whether anything may stand on the screen: the person's figure, or a bot's. The window on the screen is opened only then. */
export async function screenUsed(a: Kept): Promise<boolean> {
  if ((await a.settings.get("onScreen")) === true) return true;
  for (const b of (await a.activity?.list("bots")) ?? []) {
    const of = { bot: b.subject.id };
    if (((await a.settings.get<string>("botFigure", of)) ?? "") !== "" && (await a.settings.get("botOnScreen", of)) !== false) return true;
  }
  return false;
}
let unwatch: (() => void) | undefined;
let reads = Promise.resolve();
function keepScreenUsed(a: Kept): void {
  reads = reads.then(async () => {
    const now = await screenUsed(a);
    if ((await a.settings.get("screenUsed")) !== now) await a.settings.set("screenUsed", now);
  }).catch((e: unknown) => console.error(`the avatar's window on the screen stays as it was: ${e instanceof Error ? e.message : String(e)}`));
}

export async function start(a: Api & Kept): Promise<void> {
  unwatch = a.settings.watch(null, (key) => { if (key === "onScreen" || key === "botFigure" || key === "botOnScreen") keepScreenUsed(a); });
  keepScreenUsed(a);
}

export async function stop(): Promise<void> {
  unwatch?.();
  unwatch = undefined;
  for (const done of waiting.values()) done(undefined);
  waiting.clear();
}

/** Hands one request to the figures, as the session whose call this is, and waits for the first answer. */
export async function ask(a: Api, request: { cue?: unknown; status?: true }, ms = ANSWER_MS): Promise<never | undefined | Record<string, unknown>> {
  const id = `t${++n}-${Date.now().toString(36)}`;
  const answered = new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => { waiting.delete(id); resolve(undefined); }, ms);
    waiting.set(id, (answer) => { clearTimeout(timer); waiting.delete(id); resolve(answer); });
  });
  await a.ui.send(TOOL_EVENT, { id, ...request });
  return (await answered) as Record<string, unknown> | undefined;
}

export const mcp = {
  figure: async (transport: McpServerTransport, a: Api): Promise<void> => {
    await serveMcp(transport, {
      name: "figure", version: "1.0.0", tools: FIGURE_TOOLS,
      // The api handed with this transport: its calls made inside a `tools/call` act as that call's session, so the
      // core stamps the message with whose call it is.
      call: (name, args) => runFigureTool(name, args, (request) => ask(a, request) as never),
    });
  },
};

const FORMATS_POINT = "moss.character.formats";
/** The `ownModels` setting's list (a JSON string, as the setting holds it). */
const ownList = (raw: unknown): OwnModel[] => {
  try {
    const v = JSON.parse(typeof raw === "string" ? raw : "[]") as unknown;
    return Array.isArray(v) ? (v as OwnModel[]) : [];
  } catch {
    return [];
  }
};

const PACKS_POINT = "moss.character.packs";

/** Which character a bot has, for a paired phone: an entry of this plugin's own point of packs, by its name alone (the engine finds its files), or null.
 *  One of the person's own models is named by where this plugin keeps it in what it shares with its pages. */
export async function phoneFigure(args: unknown, ctx: HandlerContext): Promise<Record<string, unknown> | null> {
  const bot = (args as { bot?: unknown } | null)?.bot;
  if (typeof bot !== "string") return null;
  const pick = (await ctx.api.settings.get<string>("botFigure", { bot })) ?? "";
  const own = pick.startsWith("own:") ? ownList(await ctx.api.settings.get("ownModels")).find((m) => pick === `own:${m.format}:${m.file}`) : undefined;
  if (own !== undefined) return { shared: own.file, name: own.name, about: { format: own.format } };
  const [, plugin, entry] = /^pack:([^#]+)#(.+)$/.exec(pick) ?? [];
  if (plugin === undefined || entry === undefined) return null;
  const pack = (await ctx.api.points.entries<{ name?: unknown; format?: unknown }>(PACKS_POINT)).find((e) => e.pluginId === plugin && e.entryId === entry);
  if (typeof pack?.value?.format !== "string") return null;
  const name = pack.value.name;
  return { point: PACKS_POINT, plugin, entry, field: "file", name: typeof name === "string" ? name : ((name as { en?: string } | null)?.en ?? entry), about: { format: pack.value.format } };
}

export const ui = {
  /** The choices of a bot's `botFigure`: none, each pack's figure, each model of the person's own, each with the licence it names. */
  figureChoices: async (_args: unknown, ctx: HandlerContext): Promise<{ value: string; title: string; help?: string }[]> => {
    const packs = await ctx.api.points.entries<{ name?: unknown; file?: unknown; license?: unknown }>(PACKS_POINT);
    const nameOf = (n: unknown): string | undefined => (typeof n === "string" ? n : typeof (n as { en?: unknown } | null)?.en === "string" ? (n as { en: string }).en : undefined);
    const licence = (l: unknown) => (typeof l === "string" && l !== "" ? { help: l.slice(0, 300) } : {});
    const own = ownList(await ctx.api.settings.get("ownModels"));
    return [
      { value: "", title: "None" },
      ...packs.flatMap((e) => (typeof e.value?.file === "string" ? [{ value: `pack:${e.pluginId}#${e.entryId}`, title: nameOf(e.value.name) ?? e.entryId, ...licence(e.value.license) }] : [])),
      ...own.map((m) => ({ value: `own:${m.format}:${m.file}`, title: m.name, ...licence(m.credit) })),
    ].slice(0, 200);
  },
  /** The person's pick (a token of the app's picker) copied in as one of their own models: its line, or why not. */
  importModel: async (args: unknown, ctx: HandlerContext): Promise<{ model: OwnModel } | { refused: string }> => {
    const { token, name } = (args ?? {}) as { token?: unknown; name?: unknown };
    if (typeof token !== "string" || !token.startsWith("grant:")) return { refused: "pick a folder or a file first" };
    const api = ctx.api;
    const files = api.files;
    const folder = api.storage?.dataFolder;
    if (files === undefined || folder === undefined) return { refused: "this plugin can't read a pick here" };
    const formats: ImportFormat[] = (await api.points.entries<{ format?: unknown; name?: unknown; entry?: unknown }>(FORMATS_POINT)).flatMap((e) => {
      const v = e.value;
      return typeof v?.format === "string" && Array.isArray(v.entry) ? [{ format: v.format, name: typeof v.name === "string" ? v.name : v.format, entry: (v.entry as unknown[]).filter((x): x is string => typeof x === "string"), on: true }] : [];
    });
    try {
      const id = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const model = await importModel(files as never, token, formats, folder, id, typeof name === "string" ? name : undefined);
      const list = ownList(await api.settings.get("ownModels"));
      await api.settings.set("ownModels", JSON.stringify([...list.filter((m) => m.file !== model.file), model]));
      return { model };
    } catch (e) {
      return { refused: e instanceof ImportRefused ? e.message : `it couldn't be copied: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}` };
    }
  },
  /** One of the person's own models removed: its copy and its line; the figure goes back to the default if it was this one. */
  removeModel: async (args: unknown, ctx: HandlerContext): Promise<{ removed: true } | { refused: string }> => {
    const file = (args as { file?: unknown } | null)?.file;
    const api = ctx.api;
    const folder = api.storage?.dataFolder;
    const list = ownList(await api.settings.get("ownModels"));
    const model = list.find((m) => m.file === file);
    if (model === undefined || folder === undefined) return { refused: "that isn't one of your own models" };
    try {
      removeModelFiles(folder, model.file);
    } catch (e) {
      return { refused: e instanceof Error ? e.message : String(e) };
    }
    await api.settings.set("ownModels", JSON.stringify(list.filter((m) => m.file !== model.file)));
    if ((await api.settings.get("figure")) === `own:${model.format}:${model.file}`) await api.settings.set("figure", null);
    return { removed: true };
  },
  /** A figure's answer to a call it took; one for a call no longer waiting is nothing. */
  answered: (args: unknown): boolean => {
    const v = args as { id?: unknown; result?: unknown } | null;
    if (typeof v?.id !== "string") return false;
    const done = waiting.get(v.id);
    if (done === undefined) return false;
    done(v.result);
    return true;
  },
};
