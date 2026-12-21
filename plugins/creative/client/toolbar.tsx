import { MossIcon, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { commandKey } from "../../../vendor/craft/host-theme";
import type { CreativeApp } from "../shared/apps";
import type { PanelController, PanelView } from "./controller";

const icons = {
  open: "folder-open", save: "save", copy: "save-as", export: "export-file", undo: "undo", redo: "redo",
} as const satisfies Record<string, MossIconName>;

export function CreativeToolbar({ app, view, ctl }: { app: CreativeApp; view: PanelView; ctl: PanelController }) {
  const name = view.name ?? `Untitled ${app.untitled.toLowerCase()}`;
  const label = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = label.current!;
    const measure = () => setCut(el.scrollWidth > el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [name]);
  const ready = view.editor === "ready" && view.busy === undefined && view.sheet === undefined;
  const mod = commandKey();
  function button(id: keyof typeof icons, text: string, press: () => unknown, key?: string) {
    return <button type="button" aria-label={text} title={key ? `${text} (${mod}+${key})` : text}
      disabled={!ready} data-creative-command={id} data-creative-save={id === "save" ? "" : undefined}
      data-creative-save-as={id === "copy" ? "" : undefined} data-creative-export={id === "export" ? "" : undefined}
      onClick={() => void press()}>
      <MossIcon name={icons[id]} size={18} />
    </button>;
  }
  return <header className="creative__commands">
    <div role="group" aria-label={`${app.title} commands`} data-creative-toolbar="">
      <div className="creative__file">
        <span ref={label} className="creative__name" data-cut={cut || undefined} title={view.target?.kind === "path" ? view.target.path : name}>{name}</span>
        {view.dirty && <span className="creative__dot" aria-label="Unsaved changes" title="Unsaved changes" data-creative-dirty="" />}
      </div>
      {button("open", "Open…", () => ctl.open())}
      {button("save", "Save", () => ctl.save(), "S")}
      {button("copy", "Save as…", () => ctl.saveAs())}
      {button("export", "Export…", () => ctl.saveAs(undefined, "export"))}
      {button("undo", "Undo", () => ctl.history("undo"), "Z")}
      {button("redo", "Redo", () => ctl.history("redo"), "Shift+Z")}
    </div>
    {(view.busy || view.note) && <p className={`creative__note${view.note?.error ? " creative__note--error" : ""}`} role="status" data-creative-note="">{view.busy ?? view.note?.text}</p>}
  </header>;
}
