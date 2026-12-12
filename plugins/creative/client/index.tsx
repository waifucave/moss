// The Creative plugin's components: the three panels (Vector, PDF, Design), each one editor parameterised by its app, and the Files
// panel's preview of a file the plugin opens, which opens it in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useHoldAwake, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { aboutSize, appById, appForMediaType, baseName, creditOf, type AppId, type CreativeApp } from "../shared/apps";
import { PanelController, type PanelView } from "./controller";
import { editorFor, type EditorLike } from "./editor";

type PanelProps = { props?: { app?: string; session?: string; bot?: string } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: the download card until its editor is there, then a slim header above the editor's canvas. */
export function CreativePanel({ app, session, editor }: { app: CreativeApp; session?: string; editor?: EditorLike }) {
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
  // The shell's "Close X? It has changes that aren't saved" follows the shown document's own report.
  useHoldAwake(view.dirty);

  const started = view.fetched === "ready" && view.editor !== "idle";
  return (
    <div className="creative" data-creative-panel={app.id} data-creative-state={started ? view.editor : `download-${view.fetched}`} onPointerDown={() => ctl.touched()}>
      {started ? <Header app={app} view={view} ctl={ctl} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
      {view.sheet !== undefined ? (
        <div className="creative__sheet" role="dialog" aria-label="Save as…" data-creative-sheet="">
          <p>{view.sheet.text}</p>
          <button type="button" className="creative__primary" onClick={() => ctl.answerSheet(true)}>Continue</button>
          <button type="button" className="creative__quiet" onClick={() => ctl.answerSheet(false)}>Cancel</button>
        </div>
      ) : null}
      {view.editor === "loading" ? <p className="creative__line" data-creative-starting="">Starting {app.title}… {app.id === "vectorcraft" ? "this can take up to a minute the first time." : ""}</p> : null}
      {view.editor === "failed" ? <p className="creative__line creative__line--error" role="alert">{app.title} couldn't start: {view.editorError ?? "no reason given"}</p> : null}
      <div ref={stage} className="creative__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"} />
    </div>
  );
}

function DownloadCard({ app, view, ctl }: { app: CreativeApp; view: PanelView; ctl: PanelController }) {
  return (
    <section className="creative__card" aria-label={`${app.title}: get the editor`}>
      <h2 className="creative__title">{app.title}</h2>
      <p>{app.title} runs {app.kind} in this panel. It downloads once, {aboutSize(view.size)}, from {app.source}.</p>
      <p className="creative__credit">{creditOf(app)}</p>
      {view.fetched === "fetching" ? (
        <div className="creative__progress" data-creative-progress="">
          <progress max={view.size} value={view.got ?? 0} />
          <span>Downloading… {mb(view.got ?? 0)} of {mb(view.size)} MB</span>
        </div>
      ) : view.fetched === "failed" ? (
        <>
          <p className="creative__line creative__line--error" role="alert">The download failed: {view.fetchError ?? "no reason given"}</p>
          <button type="button" className="creative__primary" onClick={() => void ctl.getEditor()}>Try again</button>
        </>
      ) : view.fetched === "absent" ? (
        <button type="button" className="creative__primary" onClick={() => void ctl.getEditor()}>Get the editor</button>
      ) : (
        <p className="creative__line">Starting {app.title}…</p>
      )}
    </section>
  );
}

function Header({ app, view, ctl }: { app: CreativeApp; view: PanelView; ctl: PanelController }) {
  const ready = view.editor === "ready" && view.busy === undefined && view.sheet === undefined;
  return (
    <header className="creative__bar">
      <div className="creative__file">
        <span className="creative__name" title={view.target?.kind === "path" ? view.target.path : view.name}>{view.name ?? `Untitled ${app.untitled.toLowerCase()}`}</span>
        {view.dirty ? <span className="creative__dot" aria-label="Unsaved changes" title="Unsaved changes" data-creative-dirty="" /> : null}
      </div>
      <div className="creative__actions">
        <button type="button" disabled={!ready} onClick={() => void ctl.open()}>Open…</button>
        {app.inPlace.length > 0 ? <button type="button" disabled={!ready} onClick={() => void ctl.save()} data-creative-save="">Save</button> : null}
        <button type="button" disabled={!ready} onClick={() => void ctl.saveAs()} data-creative-save-as="">Save as…</button>
        {app.exports.length > 0 ? <button type="button" disabled={!ready} onClick={() => void ctl.saveAs(undefined, "export")} data-creative-export="">Export…</button> : null}
      </div>
      {view.busy !== undefined || view.note !== undefined ? (
        <p className={`creative__note${view.note?.error === true ? " creative__note--error" : ""}`} role="status" data-creative-note="">{view.busy ?? view.note?.text}</p>
      ) : null}
    </header>
  );
}

const panelFor = (id: AppId) => {
  const app = appById(id)!;
  return function Panel({ props }: PanelProps) {
    return <CreativePanel app={app} {...(props?.session !== undefined ? { session: props.session } : {})} />;
  };
};

export const VectorPanel = panelFor("vectorcraft");
export const PdfPanel = panelFor("pdfcraft");
export const DesignPanel = panelFor("figcraft");

/** The Files panel's preview of a file the plugin opens: its name and a button that opens it in its panel. */
export function CreativePreview({ props }: { props: { path: string; mediaType: string } }) {
  return <OpenIn app={appForMediaType(props.mediaType)} path={props.path} mediaType={props.mediaType} />;
}

/** The Files panel's `file.open` ways in: "Open in Vector" for the files Vector opens, "Open in PDF" for a .pdf. */
export function VectorOpen({ props }: { props: { path: string; extension?: string } }) {
  return <OpenIn app={appById("vectorcraft")} path={props.path} wayIn />;
}
export function PdfOpen({ props }: { props: { path: string; extension?: string } }) {
  return <OpenIn app={appById("pdfcraft")} path={props.path} wayIn />;
}

export function DesignOpen({ props }: { props: { path: string; extension?: string } }) {
  return <OpenIn app={appById("figcraft")} path={props.path} wayIn />;
}

function OpenIn({ app, path, mediaType, wayIn }: { app: CreativeApp | undefined; path: string; mediaType?: string; wayIn?: boolean }) {
  const api = usePluginApi();
  const props = { path, ...(mediaType !== undefined ? { mediaType } : {}) };
  const [said, setSaid] = useState<{ text: string; error?: boolean } | undefined>(undefined);
  if (app === undefined) return <p className="creative__line">No Creative editor opens {baseName(props.path)}.</p>;
  const press = () => {
    // The panel first, inside the press (the window takes it only from the person's own press), then the file.
    const opening = api.shell?.openPanel?.(app.panel);
    const panelRefused = (e: unknown) => `Open the ${app.title} panel from the bar (${e instanceof Error ? e.message : String(e)}).`;
    let refusedPanel: string | undefined = opening === undefined ? `Open the ${app.title} panel from the bar.` : undefined;
    const panel = (opening ?? Promise.resolve()).then(() => undefined, (e: unknown) => {
      refusedPanel = panelRefused(e);
      setSaid({ text: refusedPanel, error: true });
    });
    const send = (discard: boolean) => api.host.call<{ delivered: boolean; unsaved?: string; failed?: string; session?: string }>("open", { path: props.path, app: app.id, ...(props.mediaType !== undefined ? { mediaType: props.mediaType } : {}), ...(discard ? { discard: true } : {}) }, { timeoutMs: 160_000 });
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
    <section className="creative__preview" data-creative-preview={app.id} {...(wayIn === true ? { "data-creative-open": "" } : {})}>
      <p className="creative__name">{baseName(props.path)}</p>
      <button type="button" className="creative__primary" onClick={press}>Open in {app.title}</button>
      {said !== undefined ? <p className={`creative__line${said.error === true ? " creative__line--error" : ""}`} role="status">{said.text}</p> : null}
    </section>
  );
}
