import { kitText as editorText } from "@waifucave/moss-plugin-sdk/ui";
// The strip over an editor's canvas (plugins/creative/client/quiet.tsx): the file actions are in the name's menu, and what the
// editor keeps out of sight (its layers, its options, Share) is asked of it there.
import { shortcut, type Appearance } from "../../../vendor/craft/host-theme";
import { askQuiet, QuietTop, useQuiet, useWants, type QuietItem } from "./quiet";
import { extOf, type AppId, type CreativeApp } from "../shared/apps";
import type { PanelView } from "./controller";
import type { LibraryView } from "./library";
import { LIBRARY } from "../shared/library";

/** What the strip needs of the panel's controller. */
export interface FileActions {
  open(): unknown;
  save(): unknown;
  saveAs(suggested?: string, mode?: "save" | "export" | "copy"): unknown;
  rename(name: string): unknown;
  history(action: "undo" | "redo"): unknown;
}

interface Words {
  /** The list at the left. */
  left: string;
  /** The editor's own commands that are about the file: they run in the editor, from the name's menu. */
  file: readonly (readonly [id: string, label: string])[];
  /** What the black button's card offers before the copy: an export the panel writes, or a command of the editor's own. */
  keep: readonly { id: string; label: string; save?: string; run?: string }[];
}

/** The picture format a copy of the document goes back into: the one it was opened from, else a PNG. */
export function pictureFormat(app: CreativeApp, kept: string | undefined): string {
  const ext = kept === undefined ? "" : extOf(kept);
  return app.exports.includes(ext) ? ext : "png";
}
const FORMAT_WORDS: Record<string, string> = { png: "PNG", jpg: "JPG", jpeg: "JPG", webp: "WebP", tif: "TIFF", tiff: "TIFF", bmp: "BMP", gif: "GIF" };

const toolbarWords = (): Partial<Record<AppId, Words>> => ({
  figcraft: {
    left: editorText("moss.kit.editor.layers"),
    file: [["file.versionHistory", editorText("moss.kit.editor.version")], ["file.saveVersion", editorText("moss.kit.editor.saveVersion")], ["file.colorProfile", editorText("moss.kit.editor.profile")]],
    keep: [{ id: "picture", label: editorText("moss.kit.editor.picture"), save: "png" }, { id: "pdf", label: editorText("moss.kit.editor.pdf"), save: "pdf" }],
  },
  vectorcraft: {
    left: editorText("moss.kit.editor.layers"),
    file: [["file.documentSetup", editorText("moss.kit.editor.setup")], ["file.info", editorText("moss.kit.editor.aboutFile")], ["file.print", editorText("moss.kit.editor.print")]],
    keep: [
      { id: "svg", label: editorText("moss.kit.editor.svg"), run: "file.export.svg" },
      { id: "picture", label: editorText("moss.kit.editor.picture"), run: "file.export.png" },
      { id: "pdf", label: editorText("moss.kit.editor.pdf"), run: "file.export.pdf" },
    ],
  },
  pdfcraft: {
    left: editorText("moss.kit.editor.pages"),
    file: [["print.dialog", editorText("moss.kit.editor.print")], ["file.properties", editorText("moss.kit.editor.aboutDoc")]],
    keep: [
      { id: "word", label: editorText("moss.kit.editor.word"), run: "export.docx" },
      { id: "picture", label: editorText("moss.kit.editor.picture"), run: "export.image" },
      { id: "print", label: editorText("moss.kit.editor.print"), run: "print.dialog" },
    ],
  },
  photocraft: {
    left: editorText("moss.kit.editor.layers"),
    file: [["image.imageSize", editorText("moss.kit.editor.size")], ["file.fileInfo", editorText("moss.kit.editor.aboutPicture")]],
    keep: [],
  },
});

export function CreativeToolbar({ app, view, ctl, canvas, appearance }: { app: CreativeApp; view: PanelView; ctl: FileActions; canvas?: HTMLCanvasElement; appearance: Appearance }) {
  const name = view.name ?? `Untitled ${app.untitled.toLowerCase()}`;
  const stem = name.replace(/\.[^.]*$/, "");
  const words = toolbarWords()[app.id];
  // A picture goes back into its own format from the black button: "Save a copy as a PNG…".
  const picture = app.beside === undefined ? undefined : pictureFormat(app, view.kept?.name);
  const state = useQuiet(canvas, appearance);
  const ask = (what: string) => { if (canvas !== undefined) askQuiet(canvas, app.id, what); };
  // The keyboard stays with the editor after a press up here: its own keys go on working.
  const history = (action: "undo" | "redo") => { canvas?.focus({ preventScroll: true }); return ctl.history(action); };
  const command = (id: string, more: Record<`data-${string}`, string> = {}) => ({ "data-creative-command": id, ...more }) as const;
  if (words === undefined) return null;
  return <QuietTop
    data={{ "data-creative-toolbar": "" }}
    name={name}
    title={view.target?.path ?? name}
    dirty={view.dirty}
    ready={view.editor === "ready" && view.busy === undefined && view.sheet === undefined}
    state={state}
    {...(view.target?.path !== undefined ? { rename: (name: string) => ctl.rename(name) } : {})}
    menu={[
      [
        ...(view.aside === true ? [] : [{ id: "open", label: editorText("moss.kit.editor.openMore"), run: () => ctl.open(), data: command("open") }]),
        ...(app.inPlace.length > 0 ? [{ id: "save", label: editorText("moss.kit.editor.save"), run: () => ctl.save(), keys: shortcut("S"), data: command("save", { "data-creative-save": "" }) }] : []),
        { id: "copy", label: view.aside === true && app.inPlace.length === 0 ? editorText("moss.kit.editor.save") : editorText("moss.kit.editor.saveAs"), run: () => ctl.saveAs(), data: command("copy", { "data-creative-save-as": "" }) },
        ...(app.exports.length > 0 ? [{ id: "export", label: editorText("moss.kit.editor.exportMore"), run: () => ctl.saveAs(undefined, "export"), data: command("export", { "data-creative-export": "" }) }] : []),
      ],
      words.file.map(([id, label]) => ({ id, label, run: () => ask(`run:${id}`) })),
    ]}
    left={{ label: words.left, press: () => ask("left") }}
    right={{ label: editorText("moss.kit.editor.options"), press: () => ask("right") }}
    undo={{ id: "undo", label: editorText("moss.kit.editor.undo"), run: () => history("undo"), keys: shortcut("Z"), data: command("undo") }}
    redo={{ id: "redo", label: editorText("moss.kit.editor.redo"), run: () => history("redo"), keys: shortcut("Z", true), data: command("redo") }}
    share={{
      keep: [
        ...(picture === undefined ? [] : [{ id: "picture", label: editorText("moss.kit.editor.asFormat", { format: FORMAT_WORDS[picture]! }), run: () => ctl.saveAs(`${stem}.${picture}`, "export"), data: { "data-quiet-share": "picture" } as const }]),
        ...words.keep.map((k) => ({ id: k.id, label: k.label, run: () => k.run !== undefined ? ask(`run:${k.run}`) : ctl.saveAs(`${stem}.${k.save}`, "export"), data: { "data-quiet-share": k.id } })),
        { id: "keep", label: editorText("moss.kit.editor.copy"), run: () => ctl.saveAs(undefined, "copy"), data: { "data-quiet-share": "copy" } },
      ],
      online: () => ask("share"),
    }}
    {...(view.note !== undefined ? { note: view.note } : {})}
    {...(view.busy !== undefined ? { busy: view.busy } : {})} {...(view.held === true ? { held: true } : {})}
  />;
}

/** What the library's strip needs of its controller. */
export interface LibraryActions {
  addPhotos(): unknown;
  exportShown(): unknown;
  backupTo(): unknown;
  restorePicked(): unknown;
}

/** The strip over the Photo library: the library is one file of its own, so its menu holds what goes in and out of it. */
export function LibraryToolbar({ view, ctl, canvas, appearance }: { view: LibraryView; ctl: LibraryActions; canvas?: HTMLCanvasElement; appearance: Appearance }) {
  const state = useQuiet(canvas, appearance);
  const ask = (what: string) => { if (canvas !== undefined) askQuiet(canvas, LIBRARY.id, what); };
  useWants(canvas, (what) => {
    if (what === "import") void ctl.addPhotos();
    if (what === "backup") void ctl.backupTo();
    if (what === "restore") void ctl.restorePicked();
  });
  const restore: QuietItem = { id: "restore", label: editorText("moss.kit.editor.restore"), run: () => ctl.restorePicked(), data: { "data-library-restore": "" } };
  // Until the person's own library is on show there is nothing to take from it: only bringing one back.
  const menu: QuietItem[][] = view.shown ? [
    [
      { id: "add", label: editorText("moss.kit.editor.photos"), run: () => ctl.addPhotos(), data: { "data-library-add": "" } },
      { id: "backup", label: editorText("moss.kit.editor.backup"), run: () => ctl.backupTo(), data: { "data-library-backup-to": "" } },
      restore,
    ],
    [{ id: "slideshow", label: editorText("moss.kit.editor.slide"), run: () => ask("run:view.slideshow") }],
  ] : [[restore]];
  return <QuietTop
    data={{ "data-creative-toolbar": "" }}
    name={LIBRARY.title}
    dirty={false}
    ready={view.editor === "ready" && view.busy === undefined}
    state={state}
    menu={menu}
    left={{ label: editorText("moss.kit.editor.library"), press: () => ask("left") }}
    right={{ label: editorText("moss.kit.editor.options"), press: () => ask("right") }}
    undo={{ id: "undo", label: editorText("moss.kit.editor.undo"), run: () => ask("run:edit.undo"), keys: shortcut("Z") }}
    redo={{ id: "redo", label: editorText("moss.kit.editor.redo"), run: () => ask("run:edit.redo"), keys: shortcut("Z", true) }}
    share={{
      keep: [
        { id: "export", label: editorText("moss.kit.editor.photo"), run: () => ctl.exportShown(), data: { "data-library-export": "", "data-quiet-share": "export" } },
        { id: "options", label: editorText("moss.kit.editor.withOptions"), run: () => ask("run:dialog.export"), data: { "data-quiet-share": "options" } },
        { id: "sheet", label: editorText("moss.kit.editor.sheet"), run: () => ask("run:dialog.contactSheet"), data: { "data-quiet-share": "sheet" } },
        { id: "print", label: editorText("moss.kit.editor.print"), run: () => ask("run:dialog.print"), data: { "data-quiet-share": "print" } },
      ],
      online: () => undefined,
    }}
    {...(view.note !== undefined ? { note: view.note } : {})}
    {...(view.busy !== undefined ? { busy: view.busy } : {})}
  />;
}
