// The documents a bot's character is drawn in (shared/figures.ts). Each is a frame of its own origin with the plugins' own connections:
// the page around it never gets one, and the frame gets no other. Like the editors (editors.ts), only bundled plugins run there.
import type { BrowserWindow, IpcMain, WebContents, WebFrameMain } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { UiPluginView } from "@waifucave/moss-protocol";
import { LayerLinks } from "../../../desktop/src/main/layer-links";
import { dial } from "../../../desktop/src/main/protocol/client";
import { dataFile, modelResponse, ownDataFile, ownDataPlugin, pluginFile } from "../../../desktop/src/main/ui/files";
import { FIGURE, FIGURE_RENDERERS, type FigureInfo } from "../shared/figures";
import type { FigureSize } from "../shared/view";
import { daemonEndpoint, type DaemonClient } from "./client";

export const FIGURE_SCHEME = "moss-figure";
const page = '<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><link rel="stylesheet" href="/frame.css"><div id="moss-root"></div><script type="module" src="/frame.js"></script>';
const policy = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' blob: data:", "img-src 'self' data: blob:", "frame-ancestors moss-app://app", "base-uri 'none'", "form-action 'none'",
].join("; ");
/** What the frame's parts may ask the core, each on its own plugin's connection. */
const CALLS = new Set(["plugin.layer.call", "plugin.layer.watch", "plugin.layer.unwatch", "events.subscribe", "events.unsubscribe"]);

interface Open { info: FigureInfo; figure: string; plugins: UiPluginView[]; links: LayerLinks; frame?: WebFrameMain }
interface Deps {
  client(): DaemonClient | undefined;
  token(): string | undefined;
  home: string;
  assets: string;
  version: string;
  window(): BrowserWindow | undefined;
}

/** The renderers of the list that this window can draw with: bundled, and built into the frame. */
export function renderersOf(plugins: readonly UiPluginView[]): FigureInfo["renderers"] {
  return plugins.filter((p) => p.source === "bundled" && (FIGURE_RENDERERS as readonly string[]).includes(p.pluginId)).flatMap((p) => p.ui.flatMap((e) =>
    e.spot === FIGURE.renderers && typeof e.key === "string" && typeof e.component === "string" ? [{ plugin: p.pluginId, format: e.key, component: e.component }] : []));
}

/** The character the person gave a bot (its own value of the avatar plugin's setting), or none. */
export function figureOf(plugins: readonly { pluginId: string; settings: readonly { key: string; value?: unknown }[] }[]): string | undefined {
  const value = plugins.find((p) => p.pluginId === FIGURE.plugin)?.settings.find((s) => s.key === FIGURE.setting)?.value;
  return typeof value === "string" && value !== "" && value !== FIGURE.none ? value : undefined;
}

/** How large the person wants it at the top of its chat. */
export function sizeOf(plugins: readonly { pluginId: string; settings: readonly { key: string; value?: unknown }[] }[]): FigureSize {
  const value = plugins.find((p) => p.pluginId === FIGURE.plugin)?.settings.find((s) => s.key === FIGURE.size)?.value;
  return value === "medium" || value === "large" ? value : "small";
}

export class Figures {
  private readonly frames = new Map<string, Open>();
  constructor(private readonly deps: Deps) {}

  private url(id: string): string { return `${FIGURE_SCHEME}://${id}/`; }
  has(src: string): boolean { return this.frames.has(src); }
  drop(src: string): void { this.frames.get(src)?.links.closeAll(); this.frames.delete(src); }
  disconnect(): void { for (const f of this.frames.values()) f.links.closeAll(); }
  clear(): void { this.disconnect(); this.frames.clear(); }

  /** The document of a bot's character, or undefined where the bot has none (its face stays). `have`: the one the page shows already,
   *  answered again while it is still that character's. */
  async open(bot: unknown, have: unknown, language: string): Promise<{ src: string; size: FigureSize } | undefined> {
    const client = this.deps.client();
    if (client === undefined || typeof bot !== "string") return;
    const settings = (await client.request<{ plugins: { pluginId: string; settings: { key: string; value?: unknown }[] }[] }>("bot.pluginSettings", { id: bot })).plugins;
    const figure = figureOf(settings), size = sizeOf(settings);
    if (figure === undefined) return;
    const plugins = (await client.request<{ plugins: UiPluginView[] }>("plugin.ui", {})).plugins;
    const renderers = renderersOf(plugins);
    if (renderers.length === 0 || !plugins.some((p) => p.pluginId === FIGURE.plugin && p.source === "bundled")) return;
    const was = typeof have === "string" ? this.frames.get(have) : undefined;
    if (was !== undefined && was.figure === figure && was.info.bot === bot && was.info.language === language && JSON.stringify(was.info.renderers) === JSON.stringify(renderers)) {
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
    links.closeGone(new Set([FIGURE.plugin, ...renderers.map((r) => r.plugin)]));
    this.frames.set(src, { info: { id, bot, language, renderers }, figure, plugins, links });
    return { src, size };
  }

  /** The frame's own files, the files that come with a plugin's character (by the kinds its point declares), and the person's own models. */
  serve(request: Request, headers: Record<string, string>): Response {
    const url = new URL(request.url), doc = this.frames.get(this.url(url.host));
    const miss = () => new Response(null, { status: 404, headers });
    if (doc === undefined) return miss();
    if (url.pathname === "/") return new Response(page, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy } });
    try {
      if (url.pathname === "/frame.js") return modelResponse(join(this.deps.assets, "frame.js"), "text/javascript; charset=utf-8", headers, 64 * 1024 * 1024);
      if (url.pathname === "/frame.css") return modelResponse(join(this.deps.assets, "frame.css"), "text/css; charset=utf-8", headers, 1024 * 1024);
      if (url.pathname.startsWith("/_d/")) {
        if (ownDataPlugin(url.pathname) !== FIGURE.plugin) return miss();
        const own = ownDataFile(join(this.deps.home, "plugin-data"), FIGURE.plugin, url.pathname);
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
      if (typeof method !== "string" || !CALLS.has(method) || (plugin !== FIGURE.plugin && !doc.info.renderers.some((r) => r.plugin === plugin))) throw new Error("Unknown request");
      return doc.links.call(plugin as string, method, params);
    });
  }
}
