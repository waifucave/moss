// The Media editors' strip in the Quiet style (plugins/creative/client/quiet.tsx): the project's name with its menu, undo,
// all options and Export, over the canvas. What the panel has to say rests under it as a small card.
import type { ReactNode } from "react";
import { shortcut, type Appearance } from "../../../vendor/craft/host-theme";
import { askQuiet, QuietTop, useQuiet, useWants, type QuietItem } from "../../creative/client/quiet";
import type { AppId, MediaApp } from "../shared/apps";
import type { PanelView } from "./controller";

/** What the strip needs of the panel. */
export interface MediaActions {
  open(): unknown;
  importPicked(): unknown;
  save(): unknown;
  saveAs(): unknown;
  rename(name: string): unknown;
  history(action: "undo" | "redo"): unknown;
  about(): unknown;
}

/** Pages of the editor's own about the project, from the name's menu. */
const PAGES: Partial<Record<AppId, readonly (readonly [ask: string, label: string])[]>> = {
  filmcraft: [["page:export", "All export settings"]],
};

export function QuietBar({ app, view, act, canvas, appearance, children }: { app: MediaApp; view: PanelView; act: MediaActions; canvas?: HTMLCanvasElement; appearance: Appearance; children?: ReactNode }) {
  const state = useQuiet(canvas, appearance);
  useWants(canvas, (what) => { if (what === "import") void act.importPicked(); });
  const name = view.name ?? app.untitled;
  const ask = (what: string) => { if (canvas !== undefined) askQuiet(canvas, app.id, what); };
  // The keyboard stays with the editor after a press up here: its own keys go on working.
  const history = (action: "undo" | "redo") => { canvas?.focus({ preventScroll: true }); return act.history(action); };
  const page = ([what, label]: readonly [string, string]): QuietItem => ({ id: what, label, run: () => ask(what), data: { "data-media-page": what } });
  return (
    <>
      <QuietTop
        kind="media"
        data={{ "data-media-strip": "" }}
        name={name}
        title={view.target?.kind === "path" ? view.target.path : name}
        dirty={view.dirty}
        ready={view.editor === "ready" && view.busy === undefined && view.sheet === undefined}
        state={state}
        {...(view.target?.kind === "path" ? { rename: (name: string) => act.rename(name) } : {})}
        menu={[
          [
            { id: "open", label: "Open…", run: () => act.open() },
            { id: "import", label: "Import…", run: () => act.importPicked(), data: { "data-media-import": "" } },
            { id: "save", label: "Save", run: () => act.save(), keys: shortcut("S"), data: { "data-media-save": "" } },
            { id: "copy", label: "Save as…", run: () => act.saveAs(), data: { "data-media-save-as": "" } },
          ],
          (PAGES[app.id] ?? []).map(page),
          [{ id: "about", label: `About ${app.title}`, run: () => act.about() }],
        ]}
        left={{ label: "Media", press: () => ask("left") }}
        right={{ label: "All options", press: () => ask("right") }}
        undo={{ id: "undo", label: "Undo", run: () => history("undo"), keys: shortcut("Z") }}
        redo={{ id: "redo", label: "Redo", run: () => history("redo"), keys: shortcut("Z", true) }}
        main={{ id: "main", label: "Export", run: () => ask("main") }}
      />
      {children !== undefined ? <div className="media__said">{children}</div> : null}
    </>
  );
}
