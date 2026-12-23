// The Office plugin's components: the three panels (Documents, Sheets, Slides), each one editor parameterised by its
// app, and the Files panel's preview of an office file, which opens it in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MossIcon, useEntry, useHoldAwake, useTabTitle, usePluginApi, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { aboutSize, appById, appForFile, appForMediaType, baseName, creditOf, type AppId, type OfficeApp } from "../shared/apps";
import { PanelController, type PanelView } from "./controller";
import { editorFor, findBundled, type Bundled, type CellFormat, type EditorLike } from "./editor";
import { followAppearance } from "../../../vendor/craft/own-appearance";
import { EditPlace, type EditProps } from "../../../vendor/craft/edit";
import { FileView, onlyLooks, type ViewProps } from "../../../vendor/craft/view";
import { appearanceOf, editorTheme } from "./craft-theme";
import { lookOf, SheetsToolbar, type Look } from "./toolbar";

type PanelProps = { props?: { app?: string; documentId?: string; usedLast?: boolean; session?: string; bot?: string } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: the download card until its editor is there, then a slim header above the editor's canvas. An editor MOSS
 *  builds itself (`app.bundled`) has no download: it starts from the plugin's own folder, in MOSS's look (the layer's
 *  tokens, live), and with the look setting's "MOSS toolbar" its own chrome is off and MOSS's toolbar stands in. */
export function OfficePanel({ aside, save, app, documentId, usedLast, session, editor, bundle }: { /** A file of the person's own (`file.edit`): where its saves go, and what hears of unsaved changes. */ aside?: { place: EditPlace; onDirty(dirty: boolean): void; onSaved(save: number, saved: boolean): void }; /** Another number: Save, pressed outside the editor. */ save?: number; app: OfficeApp; documentId?: string; usedLast?: boolean; session?: string; editor?: EditorLike; /** Tests: where the bundled build is found (`null`: none is looked for). */ bundle?: (() => Promise<Bundled | undefined>) | null }) {
  const own = usePluginApi();
  const api = useMemo(() => (aside === undefined ? own : aside.place.api(own)), [own, aside?.place]);
  const pluginId = useEntry()?.pluginId ?? "office";
  const tokens = useTokens();
  const ed = useMemo(() => editor ?? editorFor(app), [editor, app]);
  // The look the editor starts in: read once, before the start (the editor reads its chrome only then).
  const lookAtStart = useMemo<Promise<Look>>(() => (app.bundled === undefined ? Promise.resolve("themed") : lookOf(api)), [api, app]);
  const [look, setLook] = useState<Look | undefined>(undefined);
  useEffect(() => void lookAtStart.then(setLook), [lookAtStart]);
  const ctl = useMemo(() => {
    const find = bundle === null ? undefined : bundle ?? (app.bundled !== undefined ? () => findBundled(app, pluginId) : undefined);
    return new PanelController({
      api, app, documentId, ...(session !== undefined ? { session } : {}), ...(aside !== undefined ? { aside: true as const } : {}), editor: ed,
      // The editor's own title row never shows (the panel's bar or MOSS's toolbar names the file); with MOSS's toolbar its File tab goes too.
      ...(find !== undefined ? { bundle: find, beforeStart: () => lookAtStart.then((l) => ed.setChrome?.(l === "toolbar" ? "none" : "notitlebar")) } : {}),
    });
  }, [api, app, ed]);
  // MOSS's look, live: every change of the tokens (a theme, light and dark) reaches the editor.
  useEffect(() => {
    if (app.bundled !== undefined) ed.setTheme?.(editorTheme(tokens));
  }, [app, ed, tokens]);
  // MOSS's light or dark, live, for an editor that has its own and isn't told MOSS's theme.
  const appearance = appearanceOf(tokens);
  const dress = useMemo(() => followAppearance(app.id, ed), [app, ed]);
  useEffect(() => () => dress.stop(), [dress]);
  useEffect(() => dress.set(appearance), [dress, appearance]);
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
  useTabTitle(view.name ?? (view.editor === "ready" ? `Untitled ${app.untitled.toLowerCase()}` : undefined));
  useEffect(() => aside?.onDirty(view.dirty), [view.dirty]);
  useEffect(() => { if (save !== undefined) void ctl.save().then((r) => aside?.onSaved(save, r.saved)); }, [save]);
  useHoldAwake(view.dirty || view.held !== undefined);

  const started = view.fetched === "ready" && view.editor !== "idle";
  return (
    <div className="office" data-office-panel={app.id} data-office-state={started ? view.editor : `download-${view.fetched}`} onPointerDown={() => ctl.touched()}>
      {started && look === "toolbar" ? <ToolbarBar app={app} view={view} ctl={ctl} editor={ed} /> : started ? <Header app={app} view={view} ctl={ctl} /> : view.fetched === "unbundled" ? <Unbundled app={app} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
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

/** An editor MOSS builds that this MOSS doesn't ship (a development tree before the release staged it). */
function Unbundled({ app }: { app: OfficeApp }) {
  return (
    <section className="office__card" aria-label={app.title} data-office-unbundled="">
      <h2 className="office__title">{app.title}</h2>
      <p>{app.title} runs {app.kind} that comes with MOSS, and this copy of MOSS doesn't have it.</p>
      <p className="office__credit">{creditOf(app)}</p>
    </section>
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

/** The file's name and its unsaved mark: the panel's one title. */
function FileName({ app, view }: { app: OfficeApp; view: PanelView }) {
  // A name that doesn't fit fades out at its end (no "…"), as the shell's tabs do.
  const el = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const n = el.current;
    if (n === null) return;
    const check = () => n.toggleAttribute("data-fade", n.scrollWidth > n.clientWidth + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(n);
    return () => ro.disconnect();
  }, [view.name]);
  return (
    <div className="office__file">
      <span ref={el} className="office__name" title={view.target?.kind === "path" ? view.target.path : view.name}>{view.name ?? `Untitled ${app.untitled.toLowerCase()}`}</span>
      {view.dirty ? <span className="office__dot" aria-label="Unsaved changes" title="Unsaved changes" data-office-dirty="" /> : null}
    </div>
  );
}

/** Open…, Save, Save as… and (for MOSS's own build) About. */
function FileActions({ app, view, ctl, about, setAbout }: { app: OfficeApp; view: PanelView; ctl: PanelController; about: boolean; setAbout: (v: boolean) => void }) {
  const ready = view.editor === "ready" && view.busy === undefined;
  return (
    <div className="office__actions">
      {view.aside === true ? null : <button type="button" disabled={!ready} onClick={() => void ctl.open()} title="Open…" aria-label="Open…"><MossIcon name="folder-open" size={18} /></button>}
      <button type="button" disabled={!ready} onClick={() => void ctl.save()} data-office-save="" title="Save" aria-label="Save"><MossIcon name="save" size={18} /></button>
      <button type="button" disabled={!ready} onClick={() => void ctl.saveAs()} title="Save as…" aria-label="Save as…"><MossIcon name="save-as" size={18} /></button>
      {app.bundled !== undefined ? <button type="button" className="office__quiet" aria-expanded={about} onClick={() => setAbout(!about)} title="About" aria-label="About"><MossIcon name="info" size={18} /></button> : null}
    </div>
  );
}

/** Sheets with MOSS's toolbar: one row, the file's name first, Save, the editor's commands (showing the active cell's
 *  format), Open… and Save as…; what doesn't fit, and About, in More. Its notes under it. */
function ToolbarBar({ app, view, ctl, editor }: { app: OfficeApp; view: PanelView; ctl: PanelController; editor: EditorLike }) {
  const [about, setAbout] = useState(false);
  const [format, setFormat] = useState<CellFormat>({});
  useEffect(() => editor.onFormat?.(setFormat), [editor]);
  const ready = view.editor === "ready" && view.busy === undefined;
  return (
    <header className="office__bar office__bar--toolbar">
      <SheetsToolbar
        editor={editor}
        format={format}
        disabled={view.editor !== "ready"}
        name={<FileName app={app} view={view} />}
        save={{ key: "file:save", label: "Save", run: () => void ctl.save(), disabled: !ready, attrs: { "data-office-save": "" } }}
        file={[
          ...(view.aside === true ? [] : [{ key: "file:open", label: "Open…", run: () => void ctl.open(), disabled: !ready }]),
          { key: "file:saveas", label: "Save as…", run: () => void ctl.saveAs(), disabled: !ready },
        ]}
        about={() => setAbout((v) => !v)}
      />
      <Notes app={app} view={view} ctl={ctl} about={about} />
    </header>
  );
}

function Header({ app, view, ctl }: { app: OfficeApp; view: PanelView; ctl: PanelController }) {
  const [about, setAbout] = useState(false);
  return (
    <header className="office__bar">
      <FileName app={app} view={view} />
      <FileActions app={app} view={view} ctl={ctl} about={about} setAbout={setAbout} />
      <Notes app={app} view={view} ctl={ctl} about={about} />
    </header>
  );
}

/** What the panel has to say: About, a save's or an open's line, its Save as… offer, what is missing. */
function Notes({ app, view, ctl, about }: { app: OfficeApp; view: PanelView; ctl: PanelController; about: boolean }) {
  const ready = view.editor === "ready" && view.busy === undefined;
  return (
    <>
      {about ? <p className="office__note" data-office-about="">{creditOf(app)} Its licence and notice files (LICENSE-MIT, LICENSE-APACHE, NOTICE) come with it.</p> : null}
      {view.busy !== undefined || view.note !== undefined ? (
        <p className={`office__note${view.note?.error === true ? " office__note--error" : ""}`} role="status" data-office-note="">{view.busy ?? view.note?.text}</p>
      ) : null}
      {view.busy === undefined && view.note?.saveAs === true ? (
        <button type="button" className="office__primary" disabled={!ready} onClick={() => void ctl.saveAs()} data-office-saveas-offer="">Save as…</button>
      ) : null}
      {view.busy === undefined && view.note?.missing !== undefined ? <p className="office__note office__note--detail" data-office-missing="">Missing: {view.note.missing}</p> : null}
    </>
  );
}

const panelFor = (id: AppId) => {
  const app = appById(id)!;
  return function Panel({ props }: PanelProps) {
    return <OfficePanel app={app} documentId={props?.documentId} usedLast={props?.usedLast} {...(props?.session !== undefined ? { session: props.session } : {})} />;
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
    const documentId = crypto.randomUUID();
    const opening = api.shell?.openPanel?.(app.panel, { documentId });
    const panelRefused = (e: unknown) => `Open the ${app.title} panel from the bar (${e instanceof Error ? e.message : String(e)}).`;
    let refusedPanel: string | undefined = opening === undefined ? `Open the ${app.title} panel from the bar.` : undefined;
    const panel = (opening ?? Promise.resolve()).then(() => undefined, (e: unknown) => {
      refusedPanel = panelRefused(e);
      setSaid({ text: refusedPanel, error: true });
    });
    const send = (discard: boolean) => api.host.call<{ delivered: boolean; unsaved?: string; failed?: string; session?: string }>("open", { ...(refusedPanel === undefined ? { documentId } : {}), path: props.path, ...(props.mediaType !== undefined ? { mediaType: props.mediaType } : {}), ...(discard ? { discard: true } : {}) }, { timeoutMs: 120_000 });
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

/** A file only looked at (`file.view`): the app's editor with the file's bytes, no channel to the host half and no way to save. */
export function OfficeView({ app, props, editor }: { app: OfficeApp; props: ViewProps; editor?: EditorLike }) {
  const api = usePluginApi();
  const tokens = useTokens();
  const pluginId = useEntry()?.pluginId ?? "office";
  const ed = useMemo<EditorLike>(() => editor ?? editorFor(app), [editor, app]);
  const ctl = useMemo(() => new PanelController({ api, app, editor: ed, view: true, ...(app.bundled ? { bundle: () => findBundled(app, pluginId) } : {}), beforeStart: async () => ed.setChrome?.("none") }), [api, app, ed]);
  const [view, setView] = useState<PanelView>(ctl.view);
  const [, again] = useState(0);
  const file = useMemo(() => new FileView(ed, () => again((n) => n + 1)), [ed]);
  const stage = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (app.bundled !== undefined) ed.setTheme?.(editorTheme(tokens));
  }, [app, ed, tokens]);
  const appearance = appearanceOf(tokens);
  const dress = useMemo(() => followAppearance(app.id, ed), [app, ed]);
  useEffect(() => () => dress.stop(), [dress]);
  useEffect(() => dress.set(appearance), [dress, appearance]);
  // Before the editor starts: what changes a document never reaches it.
  useLayoutEffect(() => {
    if (stage.current !== null) ed.attach(stage.current);
    const canvas = stage.current?.querySelector("canvas") ?? undefined;
    return onlyLooks(window, canvas, true, () => file.touched());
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
    <div className="office" data-office-view={app.id} data-office-state={started ? view.editor : `download-${view.fetched}`} data-shown={shows ? "" : undefined}>
      {started ? null : view.fetched === "unbundled" ? <Unbundled app={app} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
      {failed ? <p className="office__line office__line--error" role="alert">{props.name} couldn't be shown here. Open it instead.</p> : started && !shows ? <p className="office__line" role="status">Opening {props.name}…</p> : null}
      {shows && file.says.dropped === true ? <p className="office__line" role="status">Changes aren't kept here. Open the file to change it.</p> : null}
      <div ref={stage} className="office__stage" data-shown={started && !failed ? "true" : "false"} />
    </div>
  );
}

const viewFor = (id: AppId) => {
  const app = appById(id)!;
  return function View({ props }: { props: ViewProps }) {
    return <OfficeView app={app} props={props} />;
  };
};

export const DocumentsView = viewFor("wordcraft");
export const SheetsView = viewFor("gridcraft");
export const SlidesView = viewFor("deckcraft");

/** A file of the person's own, in no session (`file.edit`): the panel's editor, with its first save where the page says. */
export function OfficeEdit({ app, props, editor }: { app: OfficeApp; props: EditProps; editor?: EditorLike }) {
  const api = usePluginApi();
  const latest = useRef(props);
  latest.current = props;
  const place = useMemo(() => new EditPlace(() => latest.current, () => false), [props.id]);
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
      {why !== undefined ? <p className="office__line office__line--error" role="alert">{at === undefined ? why : `${baseName(at)} wasn't opened: ${why}`}</p> : null}
      <OfficePanel key={props.id} aside={aside} {...(props.save !== undefined ? { save: props.save } : {})} app={app} documentId={documentId} {...(editor !== undefined ? { editor } : {})} />
    </>
  );
}

const editFor = (id: AppId) => {
  const app = appById(id)!;
  return function Edit({ props }: { props: EditProps }) {
    return <OfficeEdit app={app} props={props} />;
  };
};

export const DocumentsEdit = editFor("wordcraft");
export const SheetsEdit = editFor("gridcraft");
export const SlidesEdit = editFor("deckcraft");
