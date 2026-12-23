// The Creative plugin's components: the three panels (Vector, PDF, Design), each one editor parameterised by its app, and the Files
// panel's preview of a file the plugin opens, which opens it in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MossIcon, useEntry, useHoldAwake, useRestartFrame, useTabTitle, usePluginApi, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { aboutSize, appById, appForMediaType, baseName, creditOf, type AppId, type CreativeApp } from "../shared/apps";
import { findBundled } from "../../../vendor/craft/bundle";
import { appearanceOf, editorTheme } from "../../../vendor/craft/host-theme";
import { EditPlace, type EditProps } from "../../../vendor/craft/edit";
import { FileView, onlyLooks, type ViewProps } from "../../../vendor/craft/view";
import quietEditors from "../../../vendor/craft/quiet/editors.json";
import { CreativeToolbar } from "./toolbar";
import { PanelController, type PanelView } from "./controller";
import { editorFor, type EditorLike } from "./editor";
import { LibraryController, type LibraryView } from "./library";
import { lightEditor, type LightLike } from "./light";
import { LIBRARY, LIBRARY_NOTICE, libraryCredit } from "../shared/library";

type PanelProps = { props?: { app?: string; documentId?: string; usedLast?: boolean; session?: string; bot?: string } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: the download card until its editor is there, then a slim header above the editor's canvas. */
export function CreativePanel({ aside, save, app, documentId, usedLast, session, editor }: { /** A file of the person's own (`file.edit`): where its saves go, and what hears of unsaved changes. */ aside?: { place: EditPlace; onDirty(dirty: boolean): void; onSaved(save: number, saved: boolean): void }; /** Another number: Save, pressed outside the editor. */ save?: number; app: CreativeApp; documentId?: string; usedLast?: boolean; session?: string; editor?: EditorLike }) {
  const own = usePluginApi();
  const api = useMemo(() => (aside === undefined ? own : aside.place.api(own)), [own, aside?.place]);
  const restart = useRestartFrame();
  const ed = useMemo<EditorLike>(() => editor ?? editorFor(app, restart), [editor, app, restart]);
  const tokens = useTokens();
  const pluginId = useEntry()?.pluginId ?? "creative";
  useEffect(() => {
    // PdfCraft's craft-theme (its newer craft-libs rev) has no surface.control token: the pin is left out there.
    ed.setTheme?.(editorTheme(tokens, app.id === "pdfcraft" ? { controlPin: null } : {}));
  }, [app, ed, tokens]);
  const ctl = useMemo(() => new PanelController({ api, app, documentId, ...(session !== undefined ? { session } : {}), ...(aside !== undefined ? { aside: true as const } : {}), editor: ed, ...(app.bundled ? { bundle: () => findBundled(app, pluginId) } : {}) }), [api, app, ed, pluginId]);
  useEffect(() => ctl.setFront(usedLast !== false), [ctl, usedLast]);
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
  useTabTitle(view.name ?? (view.editor === "ready" ? `Untitled ${app.untitled.toLowerCase()}` : undefined));
  useEffect(() => aside?.onDirty(view.dirty), [view.dirty]);
  useEffect(() => { if (save !== undefined) void ctl.save().then((r) => aside?.onSaved(save, r.saved)); }, [save]);
  useHoldAwake(view.dirty);

  const started = view.fetched === "ready" && view.editor !== "idle";
  // The Quiet style: nothing over the canvas but its name and three buttons, and those rest on it.
  const quiet = quietEditors.includes(app.id);
  return (
    <div className="creative" data-creative-panel={app.id} data-creative-state={started ? view.editor : `download-${view.fetched}`} onPointerDown={() => ctl.touched()}>
      {!started ? <DownloadCard app={app} view={view} ctl={ctl} /> : quiet ? null : <Header app={app} view={view} ctl={ctl} />}
      {view.sheet !== undefined ? (
        <div className="creative__sheet" role="dialog" aria-label="Save as…" data-creative-sheet="">
          <p>{view.sheet.text}</p>
          <button type="button" className="creative__primary" onClick={() => ctl.answerSheet(true)}>Continue</button>
          <button type="button" className="creative__quiet" onClick={() => ctl.answerSheet(false)}>Cancel</button>
        </div>
      ) : null}
      {view.editor === "loading" ? <p className="creative__line" data-creative-starting="">Starting {app.title}… {app.id === "vectorcraft" ? "this can take up to a minute the first time." : ""}</p> : null}
      {view.editor === "failed" ? <p className="creative__line creative__line--error" role="alert">{app.title} couldn't start: {view.editorError ?? "no reason given"}</p> : null}
      <div className="creative__work" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
        {started && quiet ? <CreativeToolbar app={app} view={view} ctl={ctl} canvas={ed.canvas} appearance={appearanceOf(tokens)} /> : null}
        <div ref={stage} className="creative__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"} />
      </div>
    </div>
  );
}

function DownloadCard({ app, view, ctl }: { app: CreativeApp; view: PanelView; ctl: PanelController }) {
  if (app.bundled) return view.fetched === "unbundled"
    ? <p role="alert" className="creative__line creative__line--error">This build of MOSS is missing the {app.title} editor.</p>
    : <p className="creative__line">Starting {app.title}…</p>;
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
        {view.aside === true ? null : <button type="button" disabled={!ready} onClick={() => void ctl.open()} title="Open…" aria-label="Open…"><MossIcon name="folder-open" size={18} /></button>}
        {app.inPlace.length > 0 ? <button type="button" disabled={!ready} onClick={() => void ctl.save()} data-creative-save="" title="Save" aria-label="Save"><MossIcon name="save" size={18} /></button> : null}
        <button type="button" disabled={!ready} onClick={() => void ctl.saveAs()} data-creative-save-as="" {...(view.aside === true && app.inPlace.length === 0 ? { title: "Save", "aria-label": "Save" } : { title: "Save as…", "aria-label": "Save as…" })}><MossIcon name={view.aside === true && app.inPlace.length === 0 ? "save" : "save-as"} size={18} /></button>
        {app.exports.length > 0 ? <button type="button" disabled={!ready} onClick={() => void ctl.saveAs(undefined, "export")} data-creative-export="" title="Export…" aria-label="Export…"><MossIcon name="export-file" size={18} /></button> : null}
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
    return <CreativePanel app={app} documentId={props?.documentId} usedLast={props?.usedLast} {...(props?.session !== undefined ? { session: props.session } : {})} />;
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
    const documentId = crypto.randomUUID();
    const opening = api.shell?.openPanel?.(app.panel, { documentId });
    const panelRefused = (e: unknown) => `Open the ${app.title} panel from the bar (${e instanceof Error ? e.message : String(e)}).`;
    let refusedPanel: string | undefined = opening === undefined ? `Open the ${app.title} panel from the bar.` : undefined;
    const panel = (opening ?? Promise.resolve()).then(() => undefined, (e: unknown) => {
      refusedPanel = panelRefused(e);
      setSaid({ text: refusedPanel, error: true });
    });
    const send = (discard: boolean) => api.host.call<{ delivered: boolean; unsaved?: string; failed?: string; session?: string }>("open", { ...(refusedPanel === undefined ? { documentId } : {}), path: props.path, app: app.id, ...(props.mediaType !== undefined ? { mediaType: props.mediaType } : {}), ...(discard ? { discard: true } : {}) }, { timeoutMs: 160_000 });
    setSaid({ text: `Opening in ${app.title}…` });
    void (async () => {
      try {
        await panel;
        let r = await send(false);
        if (r.unsaved !== undefined) {
          // Unsaved work is replaced only on the person's own yes.
          const yes = await api.confirm(`${r.unsaved}. Open ${baseName(props.path)} in ${app.title} in its place? The unsaved changes are lost.`);
          if (!yes) return setSaid({ text: `${baseName(props.path)} wasn't opened: ${r.unsaved}.` });
          r = await send(true);
        }
        if (r.failed !== undefined) return setSaid({ text: `${baseName(props.path)} wasn't opened: ${r.failed}.`, error: true });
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


// ---- the Photo library ----

/** The Photo library panel: the download card until its editor is there, then a slim header above the editor's canvas. Its first state
 *  is "checking" (the download's status unanswered), which draws as a start, never as the button. */
export function LibraryPanel({ session, editor }: { session?: string; editor?: LightLike }) {
  const api = usePluginApi();
  const ed = useMemo(() => editor ?? lightEditor(), [editor]);
  const tokens = useTokens();
  const pluginId = useEntry()?.pluginId ?? "creative";
  useEffect(() => {
    ed.setTheme?.(editorTheme(tokens));
  }, [ed, tokens]);
  const ctl = useMemo(() => new LibraryController({ api, editor: ed, bundle: () => findBundled(LIBRARY, pluginId), ...(session !== undefined ? { session } : {}) }), [api, ed, pluginId]);
  useEffect(() => ctl.setSession(session), [ctl, session]);
  const [view, setView] = useState<LibraryView>(ctl.view);
  const stage = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const off = ctl.subscribe(() => setView(ctl.view));
    void ctl.init();
    return () => {
      off();
      ctl.dispose();
    };
  }, [ctl]);
  useLayoutEffect(() => {
    if (stage.current !== null) ed.attach(stage.current);
  }, [ed]);

  const started = view.fetched === "ready" && view.editor !== "idle";
  const idle = view.editor === "ready" && view.busy === undefined;
  const lib = view.library;
  return (
    <div className="creative" data-creative-panel={LIBRARY.id} data-creative-state={started ? (view.editor === "ready" && !view.shown ? "restoring" : view.editor) : `download-${view.fetched}`} data-library-photos={lib.photos ?? ""} data-library-backup={lib.backup} onPointerDown={() => ctl.touched()}>
      {started ? (
        <header className="creative__bar">
          <div className="creative__file"><span className="creative__name">{LIBRARY.title}{lib.photos !== undefined ? ` · ${lib.photos} photos` : ""}</span></div>
          <div className="creative__actions">
            <button type="button" disabled={!idle || !view.shown} onClick={() => void ctl.addPhotos()} data-library-add="" title="Add photos…" aria-label="Add photos…"><MossIcon name="photo-add" size={18} /></button>
            <button type="button" disabled={!idle || !view.shown} onClick={() => void ctl.exportShown()} data-library-export="" title="Export…" aria-label="Export…"><MossIcon name="export-file" size={18} /></button>
            <button type="button" disabled={!idle || !view.shown} onClick={() => void ctl.backupTo()} data-library-backup-to="" title="Back up…" aria-label="Back up…"><MossIcon name="photo-backup" size={18} /></button>
            <button type="button" disabled={!idle} onClick={() => void ctl.restorePicked()} data-library-restore="" title="Restore…" aria-label="Restore…"><MossIcon name="restore" size={18} /></button>
          </div>
          {view.busy !== undefined || view.note !== undefined ? <p className={`creative__note${view.note?.error === true ? " creative__note--error" : ""}`} role="status" data-creative-note="">{view.busy ?? view.note?.text}</p> : null}
        </header>
      ) : view.fetched === "unbundled" ? (
        <p role="alert" className="creative__line creative__line--error">This build of MOSS is missing the {LIBRARY.title} editor.</p>
      ) : (
        <section className="creative__card" aria-label={`${LIBRARY.title}: get the editor`}>
          <h2 className="creative__title">{LIBRARY.title}</h2>
          <p>{LIBRARY.title} is {LIBRARY.kind}, in this panel. It downloads once, {aboutSize(view.size)}, from {LIBRARY.source}.</p>
          <p className="creative__credit">{libraryCredit()}</p>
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
            <p className="creative__line">Starting {LIBRARY.title}…</p>
          )}
        </section>
      )}
      {view.notice ? (
        <p className="creative__line" role="status" data-library-notice="">{LIBRARY_NOTICE} <button type="button" className="creative__quiet" onClick={() => ctl.dismissNotice()}>Got it</button></p>
      ) : null}
      {lib.backup === "failed" || lib.restore === "failed" ? <p className="creative__line creative__line--error" role="alert" data-library-problem="">{lib.restoreError ?? lib.backupError}</p> : null}
      {view.editor === "loading" ? <p className="creative__line" data-creative-starting="">Starting {LIBRARY.title}…</p> : null}
      {view.editor === "failed" ? <p className="creative__line creative__line--error" role="alert">{LIBRARY.title} couldn't start: {view.editorError ?? "no reason given"}</p> : null}
      <div ref={stage} className="creative__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
        {view.editor === "ready" && !view.shown ? <div className="creative__cover" data-library-restoring="">{view.busy ?? "Opening your library…"}</div> : null}
      </div>
    </div>
  );
}

/** The Files panel's way in for a photo: "Open in Photo library" (a way in only; the stock image preview stays). */
export function LibraryOpen({ props }: { props: { path: string; extension?: string } }) {
  const api = usePluginApi();
  const [said, setSaid] = useState<{ text: string; error?: boolean } | undefined>(undefined);
  const press = () => {
    // The panel first, inside the press (the window takes it only from the person's own press), then the photo.
    const opening = api.shell?.openPanel?.(LIBRARY.panel);
    const panel = (opening ?? Promise.resolve()).then(() => undefined, (e: unknown) => setSaid({ text: `Open the ${LIBRARY.title} panel from the bar (${e instanceof Error ? e.message : String(e)}).`, error: true }));
    setSaid({ text: `Adding to ${LIBRARY.title}…` });
    void (async () => {
      try {
        const r = await api.host.call<{ delivered: boolean }>("addPhoto", { path: props.path }, { timeoutMs: 160_000 });
        await panel;
        setSaid({ text: r.delivered ? `Added to ${LIBRARY.title}.` : `It is added to ${LIBRARY.title} once its editor is there.` });
      } catch (e) {
        setSaid({ text: e instanceof Error ? e.message : String(e), error: true });
      }
    })();
  };
  return (
    <section className="creative__preview" data-creative-preview={LIBRARY.id} data-creative-open="">
      <p className="creative__name">{baseName(props.path)}</p>
      <button type="button" className="creative__primary" onClick={press}>Open in {LIBRARY.title}</button>
      {said !== undefined ? <p className={`creative__line${said.error === true ? " creative__line--error" : ""}`} role="status">{said.text}</p> : null}
    </section>
  );
}

export function PhotosPanel({ props }: PanelProps) {
  return <LibraryPanel {...(props?.session !== undefined ? { session: props.session } : {})} />;
}

/** A file only looked at (`file.view`): the app's editor with the file's bytes, no channel to the host half and no way to save. */
export function CreativeView({ app, props, editor }: { app: CreativeApp; props: ViewProps; editor?: EditorLike }) {
  const api = usePluginApi();
  const restart = useRestartFrame();
  const tokens = useTokens();
  const pluginId = useEntry()?.pluginId ?? "creative";
  const ed = useMemo<EditorLike>(() => editor ?? editorFor(app, restart), [editor, app, restart]);
  const ctl = useMemo(() => new PanelController({ api, app, editor: ed, view: true, ...(app.bundled ? { bundle: () => findBundled(app, pluginId) } : {}) }), [api, app, ed]);
  const [view, setView] = useState<PanelView>(ctl.view);
  const [, again] = useState(0);
  const file = useMemo(() => new FileView(ed, () => again((n) => n + 1)), [ed]);
  const stage = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    ed.setTheme?.(editorTheme(tokens, app.id === "pdfcraft" ? { controlPin: null } : {}));
  }, [app, ed, tokens]);
  // Before the editor starts: what changes a document never reaches it.
  useLayoutEffect(() => {
    if (stage.current !== null) ed.attach(stage.current);
    const canvas = stage.current?.querySelector("canvas") ?? undefined;
    return onlyLooks(window, canvas, app.id === "pdfcraft", () => file.touched());
  }, [ed, file]);
  useEffect(() => {
    const off = ctl.subscribe(() => setView(ctl.view));
    void ctl.init();
    return () => { off(); ctl.dispose(); };
  }, [ctl]);
  useEffect(() => () => file.end(), [file]);
  useEffect(() => file.give(props), [file, props]);

  const started = view.fetched === "ready" && view.editor !== "idle";
  const failed = view.editor === "failed" || file.says.failed === true;
  const shows = started && !failed && file.says.shown === props.id;
  return (
    <div className="creative" data-creative-view={app.id} data-creative-state={started ? view.editor : `download-${view.fetched}`} data-shown={shows ? "" : undefined}>
      {started ? null : <DownloadCard app={app} view={view} ctl={ctl} />}
      {failed ? <p className="creative__line creative__line--error" role="alert">{props.name} couldn't be shown here. Open it instead.</p> : started && !shows ? <p className="creative__line" role="status">Opening {props.name}…</p> : null}
      {shows && file.says.dropped === true ? <p className="creative__line" role="status">Changes aren't kept here. Open the file to change it.</p> : null}
      <div ref={stage} className="creative__stage" data-shown={started && !failed ? "true" : "false"} />
    </div>
  );
}

const viewFor = (id: AppId) => {
  const app = appById(id)!;
  return function View({ props }: { props: ViewProps }) {
    return <CreativeView app={app} props={props} />;
  };
};

export const PdfView = viewFor("pdfcraft");
export const VectorView = viewFor("vectorcraft");
export const DesignView = viewFor("figcraft");

/** A file of the person's own, in no session (`file.edit`): the panel's editor, with its first save where the page says. */
export function CreativeEdit({ app, props, editor }: { app: CreativeApp; props: EditProps; editor?: EditorLike }) {
  const api = usePluginApi();
  const latest = useRef(props);
  latest.current = props;
  const place = useMemo(() => new EditPlace(() => latest.current, (ext) => !app.inPlace.includes(ext)), [props.id]);
  useEffect(() => place.given(props.place), [place, props.place]);
  useEffect(() => () => place.end(), [place]);
  const aside = useMemo(() => ({ place, onDirty: (dirty: boolean) => { if (!dirty) place.saved(); latest.current.onState?.(latest.current.id, { dirty }); }, onSaved: (save: number, saved: boolean) => { if (saved) place.saved(); latest.current.onState?.(latest.current.id, { dirty: !saved, saved: save }); } }), [place]);
  const documentId = useMemo(() => crypto.randomUUID(), [props.id]);
  const [why, setWhy] = useState<string | undefined>(undefined);
  // The file, or after the editor had to start again the one this document was saved as.
  const at = useMemo(() => props.path ?? props.place?.path, [props.id]);
  useEffect(() => {
    setWhy(undefined);
    if (at === undefined) return;
    api.host.call<{ unsaved?: string; failed?: string }>("open", { path: at, app: app.id, documentId, discard: true }).then((r) => { if (r.failed !== undefined) setWhy(r.failed); }, (e: unknown) => setWhy(e instanceof Error ? e.message : String(e)));
  }, [at, documentId]);
  return (
    <>
      {why !== undefined ? <p className="creative__line creative__line--error" role="alert">{at === undefined ? why : `${baseName(at)} wasn't opened: ${why}`}</p> : null}
      <CreativePanel key={props.id} aside={aside} {...(props.save !== undefined ? { save: props.save } : {})} app={app} documentId={documentId} {...(editor !== undefined ? { editor } : {})} />
    </>
  );
}

const editFor = (id: AppId) => {
  const app = appById(id)!;
  return function Edit({ props }: { props: EditProps }) {
    return <CreativeEdit app={app} props={props} />;
  };
};

export const PdfEdit = editFor("pdfcraft");
export const VectorEdit = editFor("vectorcraft");
export const DesignEdit = editFor("figcraft");
