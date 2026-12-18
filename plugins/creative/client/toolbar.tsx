import { useLayoutEffect, useRef, useState } from "react";
import { commandKey } from "../../../vendor/craft/host-theme";
import type { CreativeApp } from "../shared/apps";
import type { PanelController, PanelView } from "./controller";

const paths = {
  open: "M3 18V5h7l2 3h9v3M3 19l3-8h16l-3 8Z",
  save: "M4 4h12l4 4v12H4ZM8 4v6h7V4M8 20v-6h8v6",
  copy: "M5 4h11l4 4v3M5 4v16h5M9 4v6h6V4M13 18l6-6 2 2-6 6-3 1Z",
  export: "M12 15V3m-5 5 5-5 5 5M4 13v7h16v-7",
  undo: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  redo: "m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13",
};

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
  function button(id: keyof typeof paths, text: string, press: () => unknown, key?: string) {
    return <button type="button" aria-label={text} title={key ? `${text} (${mod}+${key})` : text}
      disabled={!ready} data-creative-command={id} data-creative-save={id === "save" ? "" : undefined}
      data-creative-save-as={id === "copy" ? "" : undefined} data-creative-export={id === "export" ? "" : undefined}
      onClick={() => void press()}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[id]} /></svg>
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
