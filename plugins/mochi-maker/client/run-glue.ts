// What the panel gives `runPanelTool` besides the editor's `window.mochi`: its export and file writers, on the file layer.
import type { MossDesktop } from "./editor-files";
import type { RunDeps } from "./run-tool";

/** The editor page's `window.mochiEditor`, as far as the exports need it. */
export interface EditorHandle {
  desktop?: { exportToFolder(only?: "motions"): Promise<void>; /** The open project's folder; null until it is saved to one. */ dir?: string | null; dirty?: boolean } | null;
  editor?: { name?: string };
}

export function exporters(desktop: MossDesktop, editor: () => EditorHandle | undefined): Pick<RunDeps, "exportViaEditor" | "writeInProject" | "about"> {
  const into = async <T,>(sub: string, body: () => Promise<T>): Promise<T> => {
    // The folder is the open project's as the editor has it: a model made or imported since has none, whatever was open before.
    const dir = editor()?.desktop?.dir;
    if (dir !== undefined) desktop.project = dir ?? undefined;
    desktop.exportInto = sub;
    desktop.lastExport = undefined;
    try {
      return await body();
    } finally {
      desktop.exportInto = undefined;
    }
  };
  return {
    about() {
      const e = editor(), name = e?.editor?.name, unsaved = e?.desktop?.dirty;
      return { ...(name !== undefined ? { name } : {}), folder: e?.desktop?.dir ?? null, ...(unsaved !== undefined ? { unsaved } : {}) };
    },
    async exportViaEditor(only, sub) {
      const d = editor()?.desktop;
      if (d === undefined || d === null) throw new Error("This editor build has no file layer to export through.");
      await into(sub, () => d.exportToFolder(only));
      if (desktop.lastExport === undefined) throw new Error("The editor wrote nothing: is a model open?");
      return desktop.lastExport;
    },
    async writeInProject(sub, files) {
      const r = await into(sub, () => desktop.exportToFolder(files));
      if (r === null) throw new Error("Nothing was written.");
      return r;
    },
  };
}
