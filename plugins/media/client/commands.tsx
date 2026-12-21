import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import type { MediaApp } from "../shared/apps";
import type { PanelController, PanelView } from "./controller";

export function Header({ app, view, ctl }: { app: MediaApp; view: PanelView; ctl: PanelController }) {
  const ready = view.editor === "ready" && view.busy === undefined && view.sheet === undefined;
  return (
    <header className="media__bar">
      <div className="media__file">
        <span className="media__name" title={view.target?.kind === "path" ? view.target.path : view.name}>{view.name ?? `Untitled ${app.untitled.toLowerCase()}`}</span>
        {view.dirty ? <span className="media__dot" aria-label="Unsaved changes" title="Unsaved changes" data-media-dirty="" /> : null}
      </div>
      <div className="media__actions">
        <button type="button" disabled={!ready} onClick={() => void ctl.open()} title="Open…" aria-label="Open…"><MossIcon name="folder-open" size={18} /></button>
        <button type="button" disabled={!ready} onClick={() => void ctl.importPicked()} data-media-import="" title="Import…" aria-label="Import…"><MossIcon name="import-file" size={18} /></button>
        <button type="button" disabled={!ready} onClick={() => void ctl.save()} data-media-save="" title="Save" aria-label="Save"><MossIcon name="save" size={18} /></button>
        <button type="button" disabled={!ready} onClick={() => void ctl.saveAs()} data-media-save-as="" title="Save as…" aria-label="Save as…"><MossIcon name="save-as" size={18} /></button>
      </div>
      {view.busy !== undefined || view.note !== undefined ? (
        <p className={`media__note${view.note?.error === true ? " media__note--error" : ""}`} role="status" data-media-note="">{view.busy ?? view.note?.text}</p>
      ) : null}
    </header>
  );
}
