// An editor is a separate document. The chat never gets a plugin connection or a disk path.
import { dialog, ipcMain, type BrowserWindow, type WebFrameMain, type WebContents } from "electron";
import { readUiPlugins } from "../../../desktop/src/main/ui/model";
import { StringStore, stringTable } from "../../../desktop/src/main/ui/strings";
import { IMPORT_MAP } from "../../../desktop/src/main/ui/documents";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join, relative, isAbsolute, sep } from "node:path";
import { homedir } from "node:os";
import { LayerLinks } from "../../../desktop/src/main/layer-links";
import { dial } from "../../../desktop/src/main/protocol/client";
import { FileGrants, grantMediaType, grantResponse, routePick } from "../../../desktop/src/main/ui/file-grants";
import { builtClientFile, builtClientUrl, mediaType, modelResponse, pluginFile, rangeResponse } from "../../../desktop/src/main/ui/files";
import type { UiPluginView } from "@waifucave/moss-protocol";
import { editorCatalogue, findEditor, extensionOf, letGo, type EditorInfo } from "../shared/editors";
import { fileNameOf, type FileName } from "./shown-files";
import { daemonEndpoint, type DaemonClient } from "./client";

export const EDITOR_SCHEME = "moss-editor";
// The frame's own window words import the bridge subpath. The SDK re-exports
// it, so they and the plugin must resolve to the same language table.
const imports = JSON.stringify({ imports: {
  ...IMPORT_MAP.imports,
  "@waifucave/moss-plugin-sdk/ui/bridge": IMPORT_MAP.imports["@waifucave/moss-plugin-sdk/ui"],
} });
const hash = createHash("sha256").update(imports).digest("base64");
const page = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/frame.css"><div id="moss-root"></div><script type="importmap">${imports}</script><script type="module" src="/frame.js"></script>`;
const policy = [
  "default-src 'none'", `script-src 'self' 'wasm-unsafe-eval' 'sha256-${hash}'`, "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "connect-src 'self' blob:",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "frame-ancestors moss-app://app",
  "base-uri 'none'", "form-action 'none'",
].join("; ");
interface Open {
  info: EditorInfo;
  plugin: UiPluginView;
  links: LayerLinks;
  grants: FileGrants;
  snapshot?: string;
  pending?: { name: string; path: string; id: string };
  frame?: WebFrameMain;
  held?: boolean;
}
interface Deps {
  client(): DaemonClient | undefined;
  token(): string | undefined;
  home: string;
  assets: string;
  version: string;
  window(): BrowserWindow | undefined;
  pressed(w: BrowserWindow, src: string): boolean;
  place(bot: string, file: FileName): Promise<{ path?: string }>;
}

// Convert only a disk location the engine itself returned under bot.file's read rules.
export function editorPath(path: string, computer: string, home: string): string | undefined {
  if (!isAbsolute(path) || !computer) return;
  for (const [base, prefix] of [[home, ".moss/"], [homedir(), ""]] as const) {
    const rel = relative(base, path);
    if (rel && !isAbsolute(rel) && !rel.split(sep).includes("..")) return "home/" + computer + "/" + prefix + rel.split(sep).join("/");
  }
  const disk = path.split(sep).join("/").replace(/^([a-z]):\//i, "$1/").replace(/^\//, "");
  if (!disk.split("/").some(part => !part || part === "." || part === "..")) return "disk/" + computer + "/" + disk;
}

export class Editors {
  private readonly strings = new StringStore();
  private frames = new Map<string, Open>();
  constructor(private deps: Deps) {}
  // Closing a tab must also close its streams and watches, including pending calls.
  private connection(src: string, pluginId: string) {
    const deps = this.deps;
    const links = new LayerLinks({
      appClient: deps.client, dial: () => dial(daemonEndpoint(deps.home)), appToken: deps.token,
      pid: process.pid, appVersion: deps.version, log: () => {},
      onEvent: (plugin, method, params) => {
        const frame = this.frames.get(src)?.frame;
        if (plugin === pluginId && frame && !frame.detached && this.address(frame.url) === src) frame.send("moss:editor-event", method, params);
      },
    });
    links.closeGone(new Set([pluginId]));
    return links;
  }
  // Design, PDF and Motion set control flags with history.replaceState after boot.
  private address(src: string) { return src.split(/[?#]/, 1)[0]!; }
  private url(id: string) { return EDITOR_SCHEME + "://" + id + "/"; }
  has(src: string) { return this.frames.has(this.address(src)); }
  get dirty() { return [...this.frames.values()].some(e => e.held); }
  /** The person discards what isn't saved: each editor that holds some lets its copy of it go first. Done once none holds any, or a second is up. */
  letGo() { return letGo([...this.frames.values()]); }
  drop(src: string) {
    this.frames.get(src)?.links.closeAll();
    this.frames.delete(src);
  }
  disconnect() { for (const doc of this.frames.values()) doc.links.closeAll(); }
  clear() { this.disconnect(); this.frames.clear(); }

  private async available(client: DaemonClient) {
    const { plugins } = await client.request<{ plugins: UiPluginView[] }>("plugin.ui", {});
    return plugins.filter(p => p.clientBuild || p.clientEntry);
  }

  async catalogue(language: string) {
    const client = this.deps.client();
    return editorCatalogue(client ? await this.available(client) : [], language);
  }

  async open(file: unknown, mode: unknown, language: string) {
    if (mode !== "draft" && mode !== "preview" && mode !== "open") return;
    const client = this.deps.client(), name = (file as { name?: unknown })?.name;
    if (!client || typeof name !== "string" || !name || name.length > 255 || /[\\/\0]/.test(name)) return;
    const available = await this.available(client);
    const { editors, viewers } = editorCatalogue(available, language, mode === "open");
    for (const doc of this.frames.values()) doc.links.closeGone(new Set(available.filter(p => p.pluginId === doc.info.plugin).map(p => p.pluginId)));
    const editor = findEditor(editors, name);
    const viewer = viewers.find(v => v.fields.extensions.includes(extensionOf(name)) && (mode === "preview" || v.plugin === editor?.plugin));
    const part = mode === "preview" ? viewer : editor;
    if (!part || (mode === "draft" && editor?.fields.makes !== extensionOf(name))) return;
    const plugin = available.find(p => p.pluginId === part.plugin);
    if (!plugin || !plugin.capabilities?.includes("files")) return;
    const [clientView] = readUiPlugins([plugin]);
    if (!clientView) return;
    const locale = stringTable(this.strings, { plugins: [clientView], lang: language, builtIn: {} }, clientView.topId);
    const ownUrl = (file: string) => "/_p/" + plugin.pluginId + "/" + file.split("/").map(encodeURIComponent).join("/");
    const module = plugin.clientBuild ? builtClientUrl(plugin.pluginId, plugin.clientBuild) : ownUrl(plugin.clientEntry!);
    const css = (plugin.css ?? []).map(ownUrl);
    let path: string | undefined, snapshot: string | undefined;
    if (mode === "open") {
      const shown = fileNameOf(file);
      if (!shown) return;
      const own = "library" in shown.file && /^p\.([^/]+)\/([^/\\]+)$/.exec(shown.file.library);
      const { computers } = await client.request<{ computers: { name: string; self?: boolean; link?: string }[] }>("computer.list", {});
      const self = computers.find(c => c.self || c.link === "self")?.name;
      if (!self) return;
      if (own && own[1] === self && own[2] === name) {
        const { root } = await client.request<{ root?: string }>("library.own", {});
        if (!root) return;
        path = root.replace(/\/$/, "") + "/" + name;
      } else {
        const disk = (await this.deps.place(shown.bot, shown.file)).path;
        if (!disk || extensionOf(basename(disk)) !== extensionOf(name)) return;
        // A kept or fetched file is a read-only snapshot. It can become a new Library file, never a save target.
        if (/^from-[0-9a-f]{24}$/.test(basename(dirname(disk)))) snapshot = disk;
        else path = editorPath(disk, self, this.deps.home);
        if (!path && !snapshot) return;
      }
    }
    const id = randomUUID(), src = this.url(id);
    const info: EditorInfo = {
      id, name, path, language, locale, plugin: plugin.pluginId, component: part.component, module, css,
      entryId: part.ref.slice(plugin.pluginId.length + 1), spot: mode === "preview" ? "file.view" : editor!.spot,
      viewer: viewer?.component, snapshot: !!snapshot, preview: mode === "preview",
    };
    this.frames.set(src, { plugin, snapshot, links: this.connection(src, plugin.pluginId), grants: new FileGrants(), info });
    return src;
  }

  serve(request: Request, headers: Record<string, string>) {
    const url = new URL(request.url), doc = this.frames.get(this.url(url.host));
    const miss = () => new Response(null, { status: 404 });
    if (!doc) return miss();
    if (url.pathname === "/") return new Response(page, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy } });
    if (url.pathname === "/snapshot" && doc.snapshot) return rangeResponse(doc.snapshot, grantMediaType(doc.info.name), headers, 512 * 1024 * 1024, request.headers.get("range"));
    if (url.pathname.startsWith("/_g/")) return grantResponse(doc.grants, doc.info.plugin, url.pathname.slice(4), request.headers.get("range"), headers);
    const prefix = "/_p/" + doc.info.plugin + "/";
    try {
      if (doc.plugin.clientBuild && url.pathname === builtClientUrl(doc.info.plugin, doc.plugin.clientBuild)) {
        const build = doc.plugin.clientBuild;
        const bytes = builtClientFile(doc.plugin, build.sha256.slice(0, 16), build.file);
        return bytes ? new Response(bytes, { headers: { ...headers, "Content-Type": "text/javascript" } }) : miss();
      }
      const runtime = /^\/frame\.(js|css)$/.test(url.pathname) || /^\/_moss\/(sdk-ui|vendor\/react(?:-all|-jsx-runtime|-dom|-dom-client)?)\.js$/.test(url.pathname);
      const file = runtime ? join(this.deps.assets, url.pathname.slice(1))
        : url.pathname.startsWith(prefix) ? pluginFile(doc.plugin, decodeURIComponent(url.pathname.slice(prefix.length))) : undefined;
      const type = file && mediaType(file);
      return file && type ? modelResponse(file, type, headers, 512 * 1024 * 1024) : miss();
    } catch { return miss(); }
  }

  wire() {
    const bound = (e: { sender: WebContents; senderFrame: WebFrameMain | null }) => {
      const w = this.deps.window(), f = e.senderFrame, doc = f && !f.detached && this.frames.get(this.address(f.url));
      if (!w || w.webContents !== e.sender || !f || !doc || f.parent !== e.sender.mainFrame || (doc.frame && !doc.frame.detached && doc.frame !== f)) throw new Error("Editor closed");
      doc.frame = f;
      return { w, doc, f };
    };
    ipcMain.handle("moss:editor-info", e => bound(e).doc.info);
    ipcMain.on("moss:editor-held", (e, held) => {
      try { bound(e).doc.held = held === true; } catch { /* a last message after close */ }
    });
    ipcMain.handle("moss:editor-place", async (e, name, extension) => {
      const { w, f, doc } = bound(e), client = this.deps.client();
      if (doc.info.preview || !client || typeof name !== "string" || typeof extension !== "string" || !this.deps.pressed(w, f.url)) throw new Error("Press Save to choose a file.");
      doc.pending = await client.request<{ id: string; name: string; path: string }>("library.place", { name, extension });
      return doc.pending;
    });
    ipcMain.handle("moss:editor-placed", (e, id) => {
      const { doc } = bound(e);
      if (!doc.pending || id !== doc.pending.id) return false;
      doc.info = { ...doc.info, name: doc.pending.name, path: doc.pending.path, snapshot: false };
      doc.pending = undefined;
      doc.snapshot = undefined;
      return true;
    });
    ipcMain.handle("moss:editor-api", (e, method, params, active) => {
      const { w, f, doc } = bound(e), id = doc.info.plugin;
      // A file.view gets its bytes only through the Library. It never needs a plugin channel.
      if (doc.info.preview) throw new Error("Read-only preview");
      if (method === "files.pickOpen" || method === "files.pickSave") {
        return routePick({
          method, params, plugin: { id, capabilities: doc.plugin.capabilities ?? [] }, windowId: w.id,
          takeGesture: () => active === true && this.deps.pressed(w, f.url), grants: doc.grants,
          register: async ({ pluginId, token, path, kind, access }) => {
            const client = this.deps.client();
            if (!client) throw new Error("Disconnected");
            await client.request("plugin.grant.add", { pluginId, token, path, kind, access });
            return "ok";
          },
          dialog: async (_, r) => {
            if (r.kind === "save") {
              const pick = await dialog.showSaveDialog(w, { defaultPath: r.suggestedName, filters: r.filters });
              return pick.canceled || !pick.filePath ? [] : [pick.filePath];
            }
            return (await dialog.showOpenDialog(w, { properties: r.multiple ? ["openFile", "multiSelections"] : ["openFile"], filters: r.filters })).filePaths;
          },
          log: () => {}, refuse: why => new Error(why),
        });
      }
      if (!["plugin.layer.call", "plugin.layer.watch", "plugin.layer.unwatch", "events.subscribe", "events.unsubscribe"].includes(method)) throw new Error("Unknown editor request");
      return doc.links.call(id, method, method === "plugin.layer.call" ? { ...(params as object), byHand: undefined } : params, 180_000);
    });
  }
}
