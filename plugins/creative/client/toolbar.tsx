// Design's strip over its canvas (plugins/creative/client/quiet.tsx): the file actions are in the name's menu, and what the
// editor keeps out of sight (its layers, its options, Share) is asked of it there.
import { commandKey, type Appearance } from "../../../vendor/craft/host-theme";
import { askQuiet, QuietTop, useQuiet } from "./quiet";
import type { CreativeApp } from "../shared/apps";
import type { PanelView } from "./controller";

/** What the strip needs of the panel's controller. */
export interface FileActions {
  open(): unknown;
  save(): unknown;
  saveAs(suggested?: string, mode?: "save" | "export" | "copy"): unknown;
  history(action: "undo" | "redo"): unknown;
}

/** The editor's own commands that are about the file: they run in the editor, from the name's menu. */
const FILE = [
  ["file.versionHistory", "Version history"],
  ["file.saveVersion", "Save a version…"],
  ["file.colorProfile", "Color profile…"],
] as const;

export function CreativeToolbar({ app, view, ctl, canvas, appearance }: { app: CreativeApp; view: PanelView; ctl: FileActions; canvas?: HTMLCanvasElement; appearance: Appearance }) {
  const name = view.name ?? `Untitled ${app.untitled.toLowerCase()}`;
  const stem = name.replace(/\.[^.]*$/, "");
  const state = useQuiet(canvas, appearance);
  const mod = commandKey();
  const ask = (what: string) => { if (canvas !== undefined) askQuiet(canvas, app.id, what); };
  // The keyboard stays with the editor after a press up here: its own keys go on working.
  const history = (action: "undo" | "redo") => { canvas?.focus({ preventScroll: true }); return ctl.history(action); };
  const command = (id: string, more: Record<`data-${string}`, string> = {}) => ({ "data-creative-command": id, ...more }) as const;
  return <QuietTop
    data={{ "data-creative-toolbar": "" }}
    name={name}
    title={view.target?.kind === "path" ? view.target.path : name}
    dirty={view.dirty}
    ready={view.editor === "ready" && view.busy === undefined && view.sheet === undefined}
    state={state}
    menu={[
      [
        ...(view.aside === true ? [] : [{ id: "open", label: "Open…", run: () => ctl.open(), data: command("open") }]),
        { id: "save", label: "Save", run: () => ctl.save(), keys: `${mod}+S`, data: command("save", { "data-creative-save": "" }) },
        { id: "copy", label: "Save as…", run: () => ctl.saveAs(), data: command("copy", { "data-creative-save-as": "" }) },
        { id: "export", label: "Export…", run: () => ctl.saveAs(undefined, "export"), data: command("export", { "data-creative-export": "" }) },
      ],
      FILE.map(([id, label]) => ({ id, label, run: () => ask(`run:${id}`) })),
    ]}
    left={{ label: "Layers", press: () => ask("left") }}
    right={{ label: "All options", press: () => ask("right") }}
    undo={{ id: "undo", label: "Undo", run: () => history("undo"), keys: `${mod}+Z`, data: command("undo") }}
    redo={{ id: "redo", label: "Redo", run: () => history("redo"), keys: `${mod}+Shift+Z`, data: command("redo") }}
    share={{
      keep: [
        { id: "picture", label: "Export as a picture…", run: () => ctl.saveAs(`${stem}.png`, "export"), data: { "data-quiet-share": "picture" } },
        { id: "pdf", label: "Export as a PDF…", run: () => ctl.saveAs(`${stem}.pdf`, "export"), data: { "data-quiet-share": "pdf" } },
        { id: "keep", label: "Save a copy…", run: () => ctl.saveAs(undefined, "copy"), data: { "data-quiet-share": "copy" } },
      ],
      online: () => ask("share"),
    }}
    {...(view.note !== undefined ? { note: view.note } : {})}
    {...(view.busy !== undefined ? { busy: view.busy } : {})}
  />;
}
