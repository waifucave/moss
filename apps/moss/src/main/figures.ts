// The documents a bot's character is drawn in (shared/figures.ts). Each is a frame of its own origin with the plugins' own connections:
// the page around it never gets one, and the frame gets no other. Its parts are the plugins' own built clients, as in a MOSS Code layer.
import type { BrowserWindow, IpcMain, WebContents, WebFrameMain } from "electron";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { UiPluginView } from "@waifucave/moss-protocol";
import { LayerLinks } from "../../../desktop/src/main/layer-links";
import { dial } from "../../../desktop/src/main/protocol/client";
import { IMPORT_MAP } from "../../../desktop/src/main/ui/documents";
import { builtClientFile, builtClientUrl, dataFile, mediaType, modelResponse, ownDataFile, ownDataPlugin, pluginFile } from "../../../desktop/src/main/ui/files";
import { readUiPlugins } from "../../../desktop/src/main/ui/model";
import { StringStore, stringTable } from "../../../desktop/src/main/ui/strings";
import { HEAD_SPOT, type FigureInfo, type FigurePart } from "../shared/figures";
import type { FigureSize } from "../shared/view";
import { daemonEndpoint, type DaemonClient } from "./client";

export const FIGURE_SCHEME = "moss-figure";
// A plugin's client and the frame share one React and one SDK, by the import map of a MOSS Code layer. (The frame's own words import the
// bridge subpath, which the SDK exports too.)
const imports = JSON.stringify({ imports: { ...IMPORT_MAP.imports, "@waifucave/moss-plugin-sdk/ui/bridge": IMPORT_MAP.imports["@waifucave/moss-plugin-sdk/ui"] } });
const page = `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><link rel="stylesheet" href="/frame.css"><div id="moss-root"></div><script type="importmap">${imports}</script><script type="module" src="/frame.js"></script>`;
const policy = [
  "default-src 'none'", `script-src 'self' 'wasm-unsafe-eval' 'sha256-${createHash("sha256").update(imports).digest("base64")}'`, "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' blob: data:", "img-src 'self' data: blob:", "frame-ancestors moss-app://app", "base-uri 'none'", "form-action 'none'",
].join("; ");
/** What the frame's parts may ask the core, each on its own plugin's connection. */
const CALLS = new Set(["plugin.layer.call", "plugin.layer.watch", "plugin.layer.unwatch", "events.subscribe", "events.unsubscribe"]);

interface Open { said?: number; info: FigureInfo; key: string; stale?: true; plugins: UiPluginView[]; links: LayerLinks; frame?: WebFrameMain }
interface Deps {
  client(): DaemonClient | undefined;
  token(): string | undefined;
  home: string;
  assets: string;
  version: string;
  window(): BrowserWindow | undefined;
  log?(line: string): void;
}

type Settings = readonly { pluginId: string; settings: readonly { key: string; value?: unknown; idle?: true }[] }[];
const words = new StringStore();

function partOf(p: UiPluginView, e: Record<string, unknown>, language: string): FigurePart | undefined {
  if (e["hide"] === true || typeof e["component"] !== "string" || typeof e["spot"] !== "string" || !(p.clientBuild || p.clientEntry)) return undefined;
  const [own] = readUiPlugins([p]);
  if (own === undefined) return undefined;
  const file = (path: string) => `/_p/${encodeURIComponent(p.pluginId)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  return {
    plugin: p.pluginId, spot: e["spot"], ...(typeof e["key"] === "string" ? { key: e["key"] } : {}), entry: typeof e["id"] === "string" ? e["id"] : e["spot"], component: e["component"],
    module: p.clientBuild ? builtClientUrl(p.pluginId, p.clientBuild) : file(p.clientEntry!), css: (p.css ?? []).map(file),
    strings: stringTable(words, { plugins: [own], lang: language, builtIn: {} }, own.topId),
  };
}

/** What stands at the top of this bot's chat, and how large: the first part whose plugin has something for the bot, with what fills the
 *  spots that part declares. None: its face does. */
export function headOf(plugins: readonly UiPluginView[], settings: Settings, language: string): { head: FigurePart; parts: FigurePart[]; size: FigureSize } | undefined {
  for (const p of plugins) for (const e of p.ui) {
    if (e["spot"] !== HEAD_SPOT) continue;
    const of = typeof e["size"] === "string" ? settings.find((s) => s.pluginId === p.pluginId)?.settings.find((s) => s.key === e["size"]) : undefined;
    if (typeof e["size"] === "string" && (of === undefined || of.idle === true)) continue;
    const head = partOf(p, e, language), own = Object.keys((e["declares"] as Record<string, unknown> | undefined) ?? {});
    if (head === undefined) continue;
    const parts = plugins.flatMap((q) => q.ui.flatMap((x) => { const part = typeof x["spot"] === "string" && own.includes(x["spot"]) ? partOf(q, x, language) : undefined; return part === undefined ? [] : [part]; }));
    return { head, parts, size: of?.value === "medium" || of?.value === "large" ? of.value : "small" };
  }
  return undefined;
}

/** The calls of one plugin's documents go on in the order they came, at most `most` in `per` ms: under the 20 a second the engine takes from all of a
 *  plugin's pages, so one that starts (some twenty calls at once) waits a moment and is never turned away. */
export class Pace {
  private readonly went = new Map<string, number[]>();
  private readonly last = new Map<string, Promise<void>>();
  constructor(private readonly most = 16, private readonly per = 1_200) {}
  turn(plugin: string): Promise<void> {
    const mine = (this.last.get(plugin) ?? Promise.resolve()).then(async () => {
      const went = this.went.get(plugin) ?? [], first = went.length < this.most ? undefined : went.shift()!;
      const wait = first === undefined ? 0 : first + this.per - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      went.push(performance.now());
      this.went.set(plugin, went);
    });
    this.last.set(plugin, mine);
    return mine;
  }
}
/** What the engine counts, but for the two calls it doesn't. */
const counted = (method: string, params: unknown): boolean =>
  method === "plugin.layer.watch" || (method === "plugin.layer.call" && !["streams.write", "streams.ack"].includes(String((params as { call?: unknown } | null)?.call)));

export class Figures {
  private readonly frames = new Map<string, Open>();
  private readonly pace = new Pace();
  constructor(private readonly deps: Deps) {}

  private url(id: string): string { return `${FIGURE_SCHEME}://${id}/`; }
  /** What a document's page said went wrong, a few lines of each. (A file that a character may do without isn't one of them.) */
  trouble(src: string, why: string): void {
    const doc = this.frames.get(src);
    if (doc === undefined || /^Failed to load resource/.test(why) || (doc.said = (doc.said ?? 0) + 1) > 5) return;
    this.deps.log?.(`character: ${doc.info.head.plugin}${doc.info.still === true ? " (a portrait)" : ""}: ${why.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  has(src: string): boolean { return this.frames.has(src); }
  drop(src: string): void { this.frames.get(src)?.links.closeAll(); this.frames.delete(src); }
  /** The engine is gone: what a document followed there is over, so the next asking gives another one. */
  disconnect(): void { for (const f of this.frames.values()) { f.stale = true; f.links.closeAll(); } }
  clear(): void { this.disconnect(); this.frames.clear(); }

  /** The document of a bot's character, or undefined where the bot has none (its face stays). `have`: the one the page shows already,
   *  answered again while it still is what it would be. `still`: one that isn't shown and only makes the bot's portrait. `small`: the sidebar's, drawn at a low rate. */
  async open(bot: unknown, have: unknown, language: string, still = false, small = false): Promise<{ src: string; size: FigureSize } | undefined> {
    const client = this.deps.client();
    if (client === undefined || typeof bot !== "string") return;
    const settings = (await client.request<{ plugins: Settings }>("bot.pluginSettings", { id: bot })).plugins;
    const plugins = (await client.request<{ plugins: UiPluginView[] }>("plugin.ui", {})).plugins;
    const found = headOf(plugins, settings, language);
    if (found === undefined) return;
    const { head, parts, size } = found, key = JSON.stringify([bot, still, small, language, [head, ...parts].map((x) => [x.plugin, x.spot, x.key, x.module])]);
    const was = typeof have === "string" ? this.frames.get(have) : undefined;
    if (was !== undefined && was.stale !== true && was.key === key) {
      was.plugins = plugins;
      return { src: have as string, size };
    }
    const id = randomUUID(), src = this.url(id);
    const links = new LayerLinks({
      appClient: this.deps.client, dial: () => dial(daemonEndpoint(this.deps.home)), appToken: this.deps.token, pid: process.pid, appVersion: this.deps.version, log: () => {},
      onEvent: (plugin, method, params) => {
        const frame = this.frames.get(src)?.frame;
        if (frame !== undefined && !frame.detached && frame.url === src) frame.send("moss:figure-event", plugin, method, params);
      },
    });
    links.closeGone(new Set([head.plugin, ...parts.map((p) => p.plugin)]));
    this.deps.log?.(`character: ${head.plugin} draws for a bot, with ${parts.map((p) => p.plugin).join(", ") || "nothing that draws a model"}`);
    this.frames.set(src, { info: { id, bot, ...(still ? { still: true as const } : {}), ...(small ? { small: true as const } : {}), head, parts }, key, plugins, links });
    return { src, size };
  }

  /** The frame's own files, the parts' built modules and styles, the files that come with a plugin's character (by the kinds its point declares), and the person's own models. */
  serve(request: Request, headers: Record<string, string>): Response {
    const url = new URL(request.url), doc = this.frames.get(this.url(url.host));
    const miss = () => new Response(null, { status: 404, headers });
    if (doc === undefined) return miss();
    if (url.pathname === "/") return new Response(page, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy } });
    try {
      if (url.pathname === "/frame.js") return modelResponse(join(this.deps.assets, "frame.js"), "text/javascript; charset=utf-8", headers, 64 * 1024 * 1024);
      if (url.pathname === "/frame.css") return modelResponse(join(this.deps.assets, "frame.css"), "text/css; charset=utf-8", headers, 1024 * 1024);
      if (/^\/_moss\/(?:sdk-ui|vendor\/react(?:-all|-jsx-runtime|-dom|-dom-client)?)\.js$/.test(url.pathname)) return modelResponse(join(this.deps.assets, url.pathname.slice(1)), "text/javascript; charset=utf-8", headers, 64 * 1024 * 1024);
      const drawing = doc.plugins.filter((p) => [doc.info.head, ...doc.info.parts].some((x) => x.plugin === p.pluginId));
      if (url.pathname.startsWith("/_b/")) {
        const p = drawing.find((x) => x.clientBuild && builtClientUrl(x.pluginId, x.clientBuild) === url.pathname), build = p?.clientBuild;
        const bytes = p !== undefined && build ? builtClientFile(p, build.sha256.slice(0, 16), build.file) : undefined;
        return bytes === undefined ? miss() : new Response(bytes, { headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" } });
      }
      if (url.pathname.startsWith("/_p/")) {
        const [, , id, ...rest] = url.pathname.split("/").map((p) => decodeURIComponent(p));
        const p = drawing.find((x) => x.pluginId === id), path = rest.join("/"), type = mediaType(path);
        return p === undefined || type === undefined || !(path === p.clientEntry || (p.css ?? []).includes(path)) ? miss() : modelResponse(pluginFile(p, path), type, headers, 64 * 1024 * 1024);
      }
      if (url.pathname.startsWith("/_d/")) {
        const plugin = doc.info.head.plugin;
        if (ownDataPlugin(url.pathname) !== plugin) return miss();
        const own = ownDataFile(join(this.deps.home, "plugin-data"), plugin, url.pathname);
        return typeof own === "string" ? miss() : modelResponse(own.file, own.type, headers, own.maxBytes);
      }
      if (!url.pathname.startsWith("/_t/")) return miss();
      const [, , id, ...rest] = url.pathname.split("/").map((p) => decodeURIComponent(p));
      const view = doc.plugins.find((p) => p.pluginId === id);
      if (view === undefined) return miss();
      const plugin = { ...view, dataFiles: view.dataFiles ?? [] };
      const file = pluginFile(plugin, rest.join("/")), kind = dataFile(plugin, file);
      return kind === undefined ? miss() : modelResponse(file, kind.media, headers, kind.maxBytes);
    } catch { return miss(); }
  }

  wire(ipcMain: Pick<IpcMain, "handle">): void {
    const bound = (e: { sender: WebContents; senderFrame: WebFrameMain | null }): Open => {
      const w = this.deps.window(), f = e.senderFrame, doc = f && !f.detached ? this.frames.get(f.url) : undefined;
      if (!w || w.webContents !== e.sender || !f || !doc || f.parent !== e.sender.mainFrame || (doc.frame && !doc.frame.detached && doc.frame !== f)) throw new Error("This character isn't shown");
      doc.frame = f;
      return doc;
    };
    ipcMain.handle("moss:figure-info", (e) => bound(e).info);
    ipcMain.handle("moss:figure-api", (e, plugin, method, params) => {
      const doc = bound(e);
      if (typeof method !== "string" || !CALLS.has(method) || ![doc.info.head, ...doc.info.parts].some((p) => p.plugin === plugin)) throw new Error("Unknown request");
      // Nothing the person presses is here: a page's word that they did (`byHand`) goes no further.
      const call = () => doc.links.call(plugin as string, method, method === "plugin.layer.call" ? { ...(params as object), byHand: undefined } : params);
      if (!counted(method, params)) return call();
      // (One that was taken away while its call waited opens no connection again.)
      return this.pace.turn(plugin as string).then(() => { if (this.frames.get(this.url(doc.info.id)) !== doc) throw new Error("This character isn't shown"); return call(); });
    });
  }
}
