// The same Make entries as Code's Library, plus file types that Code opens from its Files panel.
import office from "../../../../plugins/office/moss.json" with { type: "json" };
import creative from "../../../../plugins/creative/moss.json" with { type: "json" };
import boards from "../../../../plugins/whiteboard/moss.json" with { type: "json" };
import media from "../../../../plugins/media/moss.json" with { type: "json" };
import { APPS } from "../../../../plugins/creative/shared/apps";

export interface Editor {
  plugin: string;
  ref: string;
  component: string;
  fields: { title: string; extensions: string[]; makes?: string };
}

export const editors: Editor[] = [office, creative, boards, media].flatMap(({ id, contributes }) =>
  contributes.ui.flatMap((entry): Editor[] => {
    const video = id === "media" && entry.spot === "file.open";
    if ((!video && entry.spot !== "file.edit") || !("extensions" in entry) || !entry.extensions) return [];
    const component = video ? (entry.id === "open-video" ? "VideoEdit" : "MotionEdit") : entry.component;
    if (!component || !entry.title) return [];
    const extensions = component === "PhotoEdit" ? [...APPS.find(a => a.id === "photocraft")!.opens]
      : component === "DataEdit" ? boards.contributes.ui.find(e => e.id === "open-data")!.extensions! : entry.extensions;
    return [{ plugin: id, ref: id + "#" + entry.id, component,
      fields: { title: entry.title, extensions, ...("makes" in entry && entry.makes ? { makes: entry.makes } : {}) } }];
  }));

// Leave native image, text and media previews alone. For packaged formats use the plugin's own file.view.
export const viewers = [office, creative, boards].flatMap(manifest => manifest.contributes.ui.flatMap(entry =>
  entry.spot === "file.view" && "extensions" in entry && entry.extensions
    ? [{ ref: manifest.id + "#" + entry.id, fields: { extensions: entry.extensions.filter(e => e !== "svg") } }]
    : []));

export const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
export const editorOf = (name: string) => editors.find(e => e.fields.extensions.includes(extensionOf(name)));

export interface EditorInfo {
  id: string;
  component: string;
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
