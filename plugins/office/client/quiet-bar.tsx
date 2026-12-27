import { kitText as editorText } from "@waifucave/moss-plugin-sdk/ui";
// The Office editors' strip in the Quiet style (plugins/creative/client/quiet.tsx): the file's name with its menu, undo,
// all options and the one black button, over the canvas. What the panel has to say rests under it as a small card.
import type { ReactNode } from "react";
import { shortcut, type Appearance } from "../../../vendor/craft/host-theme";
import { askQuiet, QuietTop, useQuiet, useWants, type QuietItem } from "../../creative/client/quiet";
import type { AppId, OfficeApp } from "../shared/apps";
import type { PanelView } from "./controller";

/** What the strip needs of the panel. */
export interface OfficeActions {
  open(): unknown;
  save(): unknown;
  saveAs(): unknown;
  rename(name: string): unknown;
  history(action: "undo" | "redo"): unknown;
  /** The names of the steps Undo goes back through, the last one first, and going back several. */
  steps(): Promise<readonly string[]>;
  undoSteps(count: number): unknown;
  about(): unknown;
}

interface Words {
  /** The list at the left. */
  left: string;
  /** The black button, and what it asks of the editor. */
  main: { label: string; ask: string; keys?: string };
  /** Pages of the editor's own about the file, from the name's menu. */
  pages: readonly (readonly [ask: string, label: string])[];
}

const toolbarWords = (): Partial<Record<AppId, Words>> => ({
  wordcraft: {
    left: editorText("moss.kit.editor.outline"),
    main: { label: editorText("moss.kit.editor.share"), ask: "main" },
    pages: [["page:export", editorText("moss.kit.editor.exportMore")], ["page:print", editorText("moss.kit.editor.print")], ["page:info", editorText("moss.kit.editor.aboutDoc")]],
  },
  gridcraft: {
    left: editorText("moss.kit.editor.sheets"),
    main: { label: editorText("moss.kit.editor.share"), ask: "main" },
    pages: [["page:print", editorText("moss.kit.editor.print")], ["page:info", editorText("moss.kit.editor.aboutBook")]],
  },
  deckcraft: {
    left: editorText("moss.kit.editor.slides"),
    main: { label: editorText("moss.kit.editor.present"), ask: "main" },
    pages: [["page:export", editorText("moss.kit.editor.exportMore")], ["page:print", editorText("moss.kit.editor.print")], ["page:info", editorText("moss.kit.editor.aboutSlides")]],
  },
});

/** The steps' names in what the editor answers. */
export function stepNames(answer: unknown): string[] {
  const said = answer as { undo?: unknown; result?: { undo?: unknown } } | null | undefined;
  const names = said?.undo ?? said?.result?.undo;
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [];
}

export function QuietBar({ app, view, act, canvas, appearance, children }: { app: OfficeApp; view: PanelView; act: OfficeActions; canvas?: HTMLCanvasElement; appearance: Appearance; children?: ReactNode }) {
  const state = useQuiet(canvas, appearance);
  useWants(canvas, (what) => { if (what === "copy") void act.saveAs(); });
  const words = toolbarWords()[app.id];
  if (words === undefined) return null;
  const name = view.name ?? `Untitled ${app.untitled.toLowerCase()}`;
  const ask = (what: string) => { if (canvas !== undefined) askQuiet(canvas, app.id, what); };
  // The keyboard stays with the editor after a press up here: its own keys go on working.
  const history = (action: "undo" | "redo") => { canvas?.focus({ preventScroll: true }); return act.history(action); };
  const page = ([what, label]: readonly [string, string]): QuietItem => ({ id: what, label, run: () => ask(what), data: { "data-office-page": what } });
  return (
    <>
      <QuietTop
        kind="office"
        data={{ "data-office-strip": "" }}
        name={name}
        title={view.target?.path ?? name}
        dirty={view.dirty}
        ready={view.editor === "ready" && view.busy === undefined}
        state={state}
        {...(view.target?.path !== undefined ? { rename: (name: string) => act.rename(name) } : {})}
        menu={[
          [
            ...(view.aside === true ? [] : [{ id: "open", label: editorText("moss.kit.editor.openMore"), run: () => act.open() }]),
            { id: "save", label: editorText("moss.kit.editor.save"), run: () => act.save(), keys: shortcut("S"), data: { "data-office-save": "" } },
            { id: "copy", label: editorText("moss.kit.editor.saveAs"), run: () => act.saveAs() },
          ],
          words.pages.map(page),
          [{ id: "about", label: editorText("moss.kit.editor.about", { app: app.title }), run: () => act.about() }],
        ]}
        left={{ label: words.left, press: () => ask("left") }}
        right={{ label: editorText("moss.kit.editor.options"), press: () => ask("right") }}
        undo={{ id: "undo", label: editorText("moss.kit.editor.undo"), run: () => history("undo"), keys: shortcut("Z") }}
        redo={{ id: "redo", label: editorText("moss.kit.editor.redo"), run: () => history("redo"), keys: shortcut("Z", true) }}
        {...(app.id === "wordcraft" ? { steps: { list: () => act.steps(), undo: (count: number) => { canvas?.focus({ preventScroll: true }); return act.undoSteps(count); } } } : {})}
        main={{ id: "main", label: words.main.label, run: () => ask(words.main.ask) }}
      />
      {children !== undefined ? <div className="office__said">{children}</div> : null}
    </>
  );
}
