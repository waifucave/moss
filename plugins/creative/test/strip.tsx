// The panel's own strip over an editor's canvas, for the pictures CI takes of an editor's web build
// (scripts/craft/panel-page.ts): the same component, with file actions that do nothing.
import { createRoot } from "react-dom/client";
import type { Appearance } from "../../../vendor/craft/host-theme";
import { CreativeToolbar } from "../client/toolbar";
import { appById } from "../shared/apps";

export function mountStrip(id: string, canvas: HTMLCanvasElement, name: string, appearance: Appearance): void {
  const app = appById(id)!;
  const at = document.createElement("div");
  document.body.appendChild(at);
  const nothing = async () => undefined;
  createRoot(at).render(<CreativeToolbar app={app} canvas={canvas} appearance={appearance}
    view={{ fetched: "ready", size: app.size, editor: "ready", dirty: false, name }}
    ctl={{ open: nothing, save: nothing, saveAs: nothing, history: async (action) => { await (globalThis as unknown as Record<string, { execute(id: string, params: object): unknown }>)[id]?.execute(`edit.${action}`, {}); } }} />);
}
