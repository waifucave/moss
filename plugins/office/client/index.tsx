// The Office plugin's components: the three panels (Documents, Sheets, Slides), each one editor parameterised by its
// app, and the Files panel's preview of an office file, which opens it in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useHoldAwake, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { aboutSize, appById, appForFile, appForMediaType, baseName, creditOf, type AppId, type OfficeApp } from "../shared/apps";
import { PanelController, type PanelView } from "./controller";
import { editorFor, type EditorLike } from "./editor";

type PanelProps = { props?: { app?: string; session?: string; bot?: string } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: the download card until its editor is there, then a slim header above the editor's canvas. */
export function OfficePanel({ app, session, editor }: { app: OfficeApp; session?: string; editor?: EditorLike }) {
  const api = usePluginApi();
  const ed = useMemo(() => editor ?? editorFor(app), [editor, app]);
  const ctl = useMemo(() => new PanelController({ api, app, ...(session !== undefined ? { session } : {}), editor: ed }), [api, app, ed]);
  useEffect(() => ctl.setSession(session), [ctl, session]);
  const [view, setView] = useState<PanelView>(ctl.view);
  const stage = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const off = ctl.subscribe(() => setView(ctl.view));
    void ctl.init();
    return () => {
      off();
      ctl.dispose();
    };
  }, [ctl]);
  // The canvas is in the document before the editor starts: the editor looks it up by its id.
  useLayoutEffect(() => {
    if (stage.current !== null) ed.attach(stage.current);
  }, [ed]);
  useHoldAwake(view.dirty || view.held !== undefined);

  const started = view.fetched === "ready" && view.editor !== "idle";
  return (
    <div className="office" data-office-panel={app.id} data-office-state={started ? view.editor : `download-${view.fetched}`} onPointerDown={() => ctl.touched()}>
      {started ? <Header app={app} view={view} ctl={ctl} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
      {view.held !== undefined ? (
        <div className="office__held" role="status" data-office-held={view.held.name}>
          <span>{app.title} made {view.held.name}.</span>
          <button type="button" onClick={() => void ctl.saveHeld()}>Save as…</button>
          <button type="button" className="office__quiet" onClick={() => ctl.dismissHeld()}>Dismiss</button>
        </div>
      ) : null}
      {view.editor === "loading" ? <p className="office__line">Starting {app.title}…</p> : null}
      {view.editor === "failed" ? <p className="office__line office__line--error" role="alert">{app.title} couldn't start: {view.editorError ?? "no reason given"}</p> : null}
      <div ref={stage} className="office__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"} />
    </div>
  );
}

function DownloadCard({ app, view, ctl }: { app: OfficeApp; view: PanelView; ctl: PanelController }) {
  return (
    <section className="office__card" aria-label={`${app.title}: get the editor`}>
      <h2 className="office__title">{app.title}</h2>
      <p>{app.title} runs {app.kind} in this panel. It downloads once, {aboutSize(view.size)}, from {app.source}.</p>
      <p className="office__credit">{creditOf(app)}</p>
      {view.fetched === "fetching" ? (
        <div className="office__progress" data-office-progress="">
          <progress max={view.size} value={view.got ?? 0} />
          <span>Downloading… {mb(view.got ?? 0)} of {mb(view.size)} MB</span>
        </div>
      ) : view.fetched === "failed" ? (
        <>
          <p className="office__line office__line--error" role="alert">The download failed: {view.fetchError ?? "no reason given"}</p>
          <button type="button" className="office__primary" onClick={() => void ctl.getEditor()}>Try again</button>
        </>
      ) : view.fetched === "absent" ? (
        <button type="button" className="office__primary" onClick={() => void ctl.getEditor()}>Get the editor</button>
      ) : (
        <p className="office__line">Starting {app.title}…</p>
      )}
    </section>
  );
}

function Header({ app, view, ctl }: { app: OfficeApp; view: PanelView; ctl: PanelController }) {
  const ready = view.editor === "ready" && view.busy === undefined;
  return (
    <header className="office__bar">
      <div className="office__file">
        <span className="office__name" title={view.target?.kind === "path" ? view.target.path : view.name}>{view.name ?? `Untitled ${app.untitled.toLowerCase()}`}</span>
        {view.dirty ? <span className="office__dot" aria-label="Unsaved changes" title="Unsaved changes" data-office-dirty="" /> : null}
      </div>
      <div className="office__actions">
        <button type="button" disabled={!ready} onClick={() => void ctl.open()}>Open…</button>
        <button type="button" disabled={!ready} onClick={() => void ctl.save()} data-office-save="">Save</button>
        <button type="button" disabled={!ready} onClick={() => void ctl.saveAs()}>Save as…</button>
      </div>
      {view.busy !== undefined || view.note !== undefined ? (
        <p className={`office__note${view.note?.error === true ? " office__note--error" : ""}`} role="status" data-office-note="">{view.busy ?? view.note?.text}</p>
      ) : null}
      {view.busy === undefined && view.note?.saveAs === true ? (
        <button type="button" className="office__primary" disabled={!ready} onClick={() => void ctl.saveAs()} data-office-saveas-offer="">Save as…</button>
      ) : null}
      {view.busy === undefined && view.note?.missing !== undefined ? <p className="office__note office__note--detail" data-office-missing="">Missing: {view.note.missing}</p> : null}
    </header>
  );
}

const panelFor = (id: AppId) => {
  const app = appById(id)!;
  return function Panel({ props }: PanelProps) {
    return <OfficePanel app={app} {...(props?.session !== undefined ? { session: props.session } : {})} />;
  };
};

export const DocumentsPanel = panelFor("wordcraft");
export const SheetsPanel = panelFor("gridcraft");
export const SlidesPanel = panelFor("deckcraft");

/** The Files panel's preview of an office file, and its `file.open` entry for the formats with no preview: its name and a
 *  button that opens it in its panel. The preview names the media type; the entry only the file. */
export function OfficePreview({ props }: { props: { path: string; mediaType?: string; extension?: string } }) {
  const api = usePluginApi();
  const app = props.mediaType !== undefined ? appForMediaType(props.mediaType) : appForFile(props.path);
  const [said, setSaid] = useState<{ text: string; error?: boolean } | undefined>(undefined);
  if (app === undefined) return <p className="office__line">No Office editor opens {baseName(props.path)}.</p>;
  const press = () => {
    // The panel first, inside the press (the window takes it only from the person's own press), then the file. A refusal
    // is said, never swallowed: the person then opens the panel from the bar, and the file waits for it there.
    const opening = api.shell?.openPanel?.(app.panel);
    const panelRefused = (e: unknown) => `Open the ${app.title} panel from the bar (${e instanceof Error ? e.message : String(e)}).`;
    let refusedPanel: string | undefined = opening === undefined ? `Open the ${app.title} panel from the bar.` : undefined;
    const panel = (opening ?? Promise.resolve()).then(() => undefined, (e: unknown) => {
      refusedPanel = panelRefused(e);
      setSaid({ text: refusedPanel, error: true });
    });
    const send = (discard: boolean) => api.host.call<{ delivered: boolean; unsaved?: string; failed?: string; session?: string }>("open", { path: props.path, ...(props.mediaType !== undefined ? { mediaType: props.mediaType } : {}), ...(discard ? { discard: true } : {}) }, { timeoutMs: 120_000 });
    setSaid({ text: `Opening in ${app.title}…` });
    void (async () => {
      try {
        let r = await send(false);
        if (r.unsaved !== undefined) {
          // Unsaved work is replaced only on the person's own yes.
          const yes = await api.confirm(`${r.unsaved}. Open ${baseName(props.path)} in ${app.title} in its place? The unsaved changes are lost.`);
          if (!yes) return setSaid({ text: `${baseName(props.path)} wasn't opened: ${r.unsaved}.` });
          r = await send(true);
        }
        if (r.failed !== undefined) return setSaid({ text: `${baseName(props.path)} wasn't opened: ${r.failed}.`, error: true });
        await panel;
        const where = r.delivered ? `Opened in ${app.title}.` : `It opens in ${app.title} once its editor is there.`;
        if (refusedPanel === undefined) return setSaid({ text: `${where}` });
        // The panel didn't open here: say where the file went. A panel already open (on this tab or another) took it, or it
        // waits for the panel to open.
        const went = r.delivered
          ? `${baseName(props.path)} opened in the ${app.title} panel that was already open${r.session !== undefined ? ` (session ${r.session})` : ""}.`
          : `${baseName(props.path)} opens there once the panel is open.`;
        setSaid({ text: `${refusedPanel} ${went}`, error: true });
      } catch (e) {
        setSaid({ text: e instanceof Error ? e.message : String(e), error: true });
      }
    })();
  };
  return (
    <section className="office__preview" data-office-preview={app.id}>
      <p className="office__name">{baseName(props.path)}</p>
      <button type="button" className="office__primary" onClick={press}>Open in {app.title}</button>
      {said !== undefined ? <p className={`office__line${said.error === true ? " office__line--error" : ""}`} role="status">{said.text}</p> : null}
    </section>
  );
}
