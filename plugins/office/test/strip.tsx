// The panel's own strip over an editor's canvas, for the pictures CI takes of an editor's web build
// (scripts/craft/panel-page.ts): the same component, with file actions that do nothing.
import { createRoot } from "react-dom/client";
import type { Appearance } from "../../../vendor/craft/host-theme";
import type { EditorLike } from "../client/editor";
import { QuietBar, stepNames } from "../client/quiet-bar";
import { appById } from "../shared/apps";

export function mountStrip(id: string, editor: EditorLike, name: string, appearance: Appearance): void {
  const app = appById(id)!;
  const at = document.createElement("div");
  document.body.appendChild(at);
  const nothing = () => undefined;
  createRoot(at).render(<QuietBar app={app} canvas={editor.canvas} appearance={appearance}
    view={{ fetched: "ready", size: app.size, editor: "ready", dirty: false, name, target: { kind: "path", path: name } }}
    act={{ open: nothing, save: nothing, saveAs: nothing, rename: nothing, about: nothing, steps: async () => stepNames(await editor.call("execute", ["edit.undoHistory", {}])), undoSteps: (count) => editor.call("execute", ["edit.undoTo", { count }]), history: (action) => editor.call("execute", [`edit.${action}`, {}]) }} />);
}
