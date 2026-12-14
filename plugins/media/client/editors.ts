// The editors of this document, one per app, for the document's life (a module starts once per document).
import type { MediaApp } from "../shared/apps";
import { EffectEditor } from "./effect-editor";
import { FilmEditor, type EditorLike } from "./editor";

const editors = new Map<string, EditorLike>();

/** The class that runs each app's editor. */
const make = (app: MediaApp): EditorLike => (app.id === "effectcraft" ? new EffectEditor(app) : new FilmEditor(app));

export function editorFor(app: MediaApp): EditorLike {
  let e = editors.get(app.id);
  if (e === undefined) editors.set(app.id, (e = make(app)));
  return e;
}
