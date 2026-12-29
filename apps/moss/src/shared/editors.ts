// Only the active entries of plugin.ui reach the Library. The page sees this
// catalogue, never the plugins' disk roots or an editor's file grants.
interface FilePart {
  plugin: string;
  ref: string;
  component: string;
  isolated?: boolean;
}
export interface Editor extends FilePart {
  spot: string;
  fields: { title: string; extensions: string[]; makes?: string };
}
export interface EditorCatalogue {
  editors: Editor[];
  viewers: (FilePart & { fields: { extensions: string[] } })[];
}

type Offer = { pluginId: string; capabilities?: readonly string[]; isolated?: boolean; ui: readonly Record<string, unknown>[] };

export function editorCatalogue(plugins: readonly Offer[], language = "en", kept = false): EditorCatalogue {
  const editors: EditorCatalogue["editors"] = [], openers: Editor[] = [], viewers: EditorCatalogue["viewers"] = [];
  for (const { pluginId: plugin, capabilities, isolated, ui } of plugins) {
    if (!capabilities?.includes("files")) continue;
    for (const entry of ui) {
      const { id, spot, component, title, makes } = entry;
      if (entry.hide || typeof id !== "string" || typeof component !== "string" || !Array.isArray(entry.extensions)) continue;
      const extensions = entry.extensions.filter((e): e is string => typeof e === "string");
      if (!extensions.length) continue;
      const part = { plugin, ref: plugin + "#" + id, component, isolated };
      if (spot === "file.view") {
        // The Library can display these directly. A kept copy has no path,
        // so its read-only frame needs the plugin's byte viewer instead.
        viewers.push({ ...part, fields: { extensions: kept ? extensions : extensions.filter(e => !nativePreview.has(e)) } });
      } else if (spot === "file.edit" || spot === "file.open") {
        const names = title as Record<string, string> | undefined;
        const text = typeof title === "string" ? title : names?.[language] ?? names?.[language.split("-")[0]!] ?? names?.en;
        if (!text) continue;
        const fields = { title: text, extensions, ...(spot === "file.edit" && typeof makes === "string" ? { makes } : {}) };
        const editor = { ...part, fields, spot };
        (spot === "file.edit" ? editors : openers).push(editor);
      }
    }
  }
  // Prefer editing in place over asking the plugin to open its own panel.
  for (const opener of openers) {
    const extensions = opener.fields.extensions.filter(ext => !editors.some(e => e.fields.extensions.includes(ext)));
    if (extensions.length) editors.push({ ...opener, fields: { ...opener.fields, extensions } });
  }
  return { editors, viewers };
}

const nativePreview = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "csv", "json"]);
export function snapshotMedia(ext: string): "video" | "audio" | undefined {
  if (["mp4", "m4v", "mov", "mkv", "webm", "avi"].includes(ext)) return "video";
  if (["wav", "mp3", "m4a", "aac", "flac", "ogg", "aif", "aiff"].includes(ext)) return "audio";
  return undefined;
}

export const extensionOf = (name: string) => /\.([a-z0-9+_-]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
export const findEditor = (editors: readonly Editor[], name: string) => editors.find(e => e.fields.extensions.includes(extensionOf(name)));

export interface EditorInfo {
  id: string;
  component: string;
  viewer?: string;
  entryId: string;
  locale: import("@waifucave/moss-plugin-sdk/ui/bridge").StringTable;
  module: string;
  css: string[];
  spot: string;
  plugin: string;
  name: string;
  path?: string;
  language: string;
  snapshot?: boolean;
  preview?: boolean;
}
export interface EditorPort {
  info(): Promise<EditorInfo>;
  api(method: string, params: unknown): Promise<unknown>;
  event(receive: (method: string, params: unknown) => void): void;
  held(value: boolean): void;
  /** MOSS closes with changes the person discarded: the editor lets its copy of them go, and holds nothing then. */
  closing(receive: () => void): void;
  placed(id: string): Promise<boolean>;
  place(name: string, extension: string): Promise<{ name: string; id: string; path: string }>;
}

/** The editors that hold changes hear that the person discards them; done once none holds any, or after `ms`. */
export async function letGo(docs: readonly { held?: boolean; frame?: { detached: boolean; send(channel: string): void } }[], ms = 1_000): Promise<void> {
  for (const doc of docs) if (doc.held && doc.frame && !doc.frame.detached) doc.frame.send("moss:editor-closing");
  for (const until = Date.now() + ms; docs.some(doc => doc.held) && Date.now() < until;) await new Promise(done => setTimeout(done, 20));
}
