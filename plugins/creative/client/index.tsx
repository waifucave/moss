import { kitText as editorText } from "@waifucave/moss-plugin-sdk/ui";
// The Creative plugin's components: the four panels (Vector, PDF, Design, Photo), each one editor parameterised by its app, and the Files
// panel's preview of a file the plugin opens, which opens it in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEntry, useHoldAwake, useRestartFrame, useTabTitle, usePluginApi, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { aboutSize, appById, appForMediaType, baseName, creditOf, type AppId, type CreativeApp } from "../shared/apps";
import { findBundled } from "../../../vendor/craft/bundle";
import { appearanceOf, editorTheme } from "../../../vendor/craft/host-theme";
import { EditPlace, type EditProps } from "../../../vendor/craft/edit";
import { FileView, onlyLooks, shortWhy, type ViewProps } from "../../../vendor/craft/view";
import { EditorLanguageNote } from "../../../vendor/craft/language";
import { CreativeToolbar, LibraryToolbar } from "./toolbar";
import { KeptOffer } from "../../office/client/kept-offer";
import { inWords } from "../../office/client/said";
import { PanelController, type PanelView } from "./controller";
import { editorFor, type EditorLike } from "./editor";
import { LibraryController, type LibraryView } from "./library";
import { lightEditor, type LightLike } from "./light";
import { LIBRARY, LIBRARY_NOTICE, libraryCredit } from "../shared/library";

type PanelProps = { props?: { tab?: string; privateChat?: boolean; closing?: boolean; app?: string; documentId?: string; usedLast?: boolean; session?: string; bot?: string } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: the download card until its editor is there, then a strip over the editor's canvas. */
export function CreativePanel({ tab, privateChat, closing, aside, save, app, documentId, usedLast, session, editor }: { /** The shell's word for the tab it is in, whether that chat is a private one, and that the person closes it with its changes (plugins/office/client/kept.ts). */ tab?: string; privateChat?: boolean; closing?: boolean; /** A file of the person's own (`file.edit`): where its saves go, and what hears of unsaved changes. */ aside?: { place: EditPlace; awaits?: true; onDirty(dirty: boolean, kept?: boolean | "older"): void; onSaved(save: number, saved: boolean): void }; /** Another number: Save, pressed outside the editor. */ save?: number; app: CreativeApp; documentId?: string; usedLast?: boolean; session?: string; editor?: EditorLike }) {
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
  const ctl = useMemo(() => new PanelController({ api, app, documentId, ...(session !== undefined ? { session } : {}), ...(aside !== undefined ? { aside: true as const, ...(aside.awaits === true ? { awaits: true as const } : {}), onRenamed: (path: string) => aside.place.renamed(path) } : {}), editor: ed, ...(app.bundled ? { bundle: () => findBundled(app, pluginId) } : {}) }), [api, app, ed, pluginId]);
  useEffect(() => ctl.setFront(usedLast !== false), [ctl, usedLast]);
  useEffect(() => ctl.setSession(session), [ctl, session]);
  useEffect(() => ctl.setPlace(tab, privateChat), [ctl, tab, privateChat, session]);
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
  const [away, setAway] = useState(false);
  useEffect(() => { if (closing === true) void ctl.forget().then(() => setAway(true)); }, [closing]);
  const holds = view.dirty && !away, kept = view.copied === undefined ? false : view.copied === "older" ? view.copied : true;
  useEffect(() => aside?.onDirty(holds, kept), [holds, kept]);
  const target = view.target?.path ?? (view.target?.kind === "grant" ? view.target.token : undefined);
  useEffect(() => { if (target) aside?.place.file(target, ctl.savedVersion); }, [target, ctl.savedVersion]);
  useEffect(() => { if (save !== undefined) void ctl.save().then((r) => aside?.onSaved(save, r.saved && !ctl.view.dirty)); }, [save]);
  useHoldAwake(holds, { kept });

  const started = view.fetched === "ready" && view.editor !== "idle";
  // The Quiet style: nothing over the canvas but its name and three buttons, and those rest on it.
  return (
    <div className="creative" data-creative-panel={app.id} data-creative-state={started ? view.editor : `download-${view.fetched}`} data-kept={view.dirty ? view.copied ?? "none" : undefined} onPointerDown={() => ctl.touched()}>
      <KeptOffer offer={view.offer} why={view.offer?.why} onKeep={() => void ctl.keepOffer()} onDiscard={() => ctl.discardOffer()} />
      <EditorLanguageNote started={ed.canvas?.lang} className="creative__held" quiet="creative__quiet" />
      {!started ? <DownloadCard app={app} view={view} ctl={ctl} /> : null}
      {view.sheet !== undefined ? (
        <div className="creative__sheet" role="dialog" aria-label={editorText("moss.kit.editor.saveAs")} data-creative-sheet="">
          <p>{inWords(view.sheet.text)}</p>
          <button type="button" className="creative__primary" onClick={() => ctl.answerSheet(true)}>{editorText("moss.kit.editor.continue")}</button>
          <button type="button" className="creative__quiet" onClick={() => ctl.answerSheet(false)}>{editorText("moss.kit.editor.cancel")}</button>
        </div>
      ) : null}
      {view.editor === "loading" ? <p className="creative__line" data-creative-starting="">{editorText("moss.kit.editor.starting", { app: app.title })} {app.id === "vectorcraft" ? editorText("moss.kit.editor.first") : ""}</p> : null}
      {view.editor === "failed" ? <p className="creative__line creative__line--error" role="alert">{editorText("moss.kit.editor.launchFailed", { app: app.title, why: view.editorError ?? editorText("moss.kit.editor.noReason") })}</p> : null}
      <div className="creative__work" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
        {started ? <CreativeToolbar app={app} view={view} ctl={ctl} canvas={ed.canvas} appearance={appearanceOf(tokens)} /> : null}
        <div ref={stage} className="creative__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"} />
      </div>
    </div>
  );
}

function DownloadCard({ app, view, ctl }: { app: CreativeApp; view: PanelView; ctl: PanelController }) {
  if (app.bundled) return view.fetched === "unbundled"
    ? <p role="alert" className="creative__line creative__line--error">{editorText("moss.kit.editor.missingEditor", { app: app.title })}</p>
    : <p className="creative__line">{editorText("moss.kit.editor.starting", { app: app.title })}</p>;
  return (
    <section className="creative__card" aria-label={editorText("moss.kit.editor.getNamed", { app: app.title })}>
      <h2 className="creative__title">{app.title}</h2>
      <p>{editorText("moss.kit.editor.runs", { app: app.title, kind: app.kind })}{editorText("moss.kit.editor.download", { size: aboutSize(view.size), host: app.source })}</p>
      <p className="creative__credit">{creditOf(app)}</p>
      {view.fetched === "fetching" ? (
        <div className="creative__progress" data-creative-progress="">
          <progress max={view.size} value={view.got ?? 0} />
          <span>{editorText("moss.kit.editor.progress", { got: mb(view.got ?? 0), total: mb(view.size) })}</span>
        </div>
      ) : view.fetched === "failed" ? (
        <>
          <p className="creative__line creative__line--error" role="alert">{editorText("moss.kit.editor.downloadFailed", { why: view.fetchError ?? editorText("moss.kit.editor.noReason") })}</p>
          <button type="button" className="creative__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.retry")}</button>
        </>
      ) : view.fetched === "absent" ? (
        <button type="button" className="creative__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.get")}</button>
      ) : (
        <p className="creative__line">{editorText("moss.kit.editor.starting", { app: app.title })}</p>
      )}
    </section>
  );
}

const panelFor = (id: AppId) => {
  const app = appById(id)!;
  return function Panel({ props }: PanelProps) {
    return <CreativePanel app={app} documentId={props?.documentId} usedLast={props?.usedLast} {...(props?.session !== undefined ? { session: props.session } : {})} tab={props?.tab} privateChat={props?.privateChat} closing={props?.closing} />;
  };
};

export const VectorPanel = panelFor("vectorcraft");
export const PdfPanel = panelFor("pdfcraft");
export const DesignPanel = panelFor("figcraft");
export const PhotoPanel = panelFor("photocraft");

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

export function PhotoOpen({ props }: { props: { path: string; extension?: string } }) {
  return <OpenIn app={appById("photocraft")} path={props.path} wayIn />;
}

function OpenIn({ app, path, mediaType, wayIn }: { app: CreativeApp | undefined; path: string; mediaType?: string; wayIn?: boolean }) {
  const api = usePluginApi();
  const props = { path, ...(mediaType !== undefined ? { mediaType } : {}) };
  const [said, setSaid] = useState<{ text: string; error?: boolean } | undefined>(undefined);
  if (app === undefined) return <p className="creative__line">{editorText("moss.kit.editor.noCreative", { file: baseName(props.path) })}</p>;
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
      <button type="button" className="creative__primary" onClick={press}>{editorText("moss.kit.editor.openIn", { app: app.title })}</button>
      {said !== undefined ? <p className={`creative__line${said.error === true ? " creative__line--error" : ""}`} role="status">{inWords(said.text)}</p> : null}
    </section>
  );
}


// ---- the Photo library ----

/** The Photo library panel: the download card until its editor is there, then a strip over the editor's canvas. Its first state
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

  // Files that wait for a place are unsaved work: the panel isn't put to sleep, and closing it or quitting asks first.
  useHoldAwake(view.made !== undefined);

  const started = view.fetched === "ready" && view.editor !== "idle";
  const lib = view.library;
  return (
    <div className="creative" data-creative-panel={LIBRARY.id} data-creative-state={started ? (view.editor === "ready" && !view.shown ? "restoring" : view.editor) : `download-${view.fetched}`} data-library-photos={lib.photos ?? ""} data-library-backup={lib.backup} onPointerDown={() => ctl.touched()}>
      <EditorLanguageNote started={ed.canvas?.lang} className="creative__held" quiet="creative__quiet" />
      {started ? null : view.fetched === "unbundled" ? (
        <p role="alert" className="creative__line creative__line--error">{editorText("moss.kit.editor.missingEditor", { app: LIBRARY.title })}</p>
      ) : (
        <section className="creative__card" aria-label={editorText("moss.kit.editor.getNamed", { app: LIBRARY.title })}>
          <h2 className="creative__title">{LIBRARY.title}</h2>
          <p>{editorText("moss.kit.editor.kind", { app: LIBRARY.title, kind: LIBRARY.kind })}{editorText("moss.kit.editor.download", { size: aboutSize(view.size), host: LIBRARY.source })}</p>
          <p className="creative__credit">{libraryCredit()}</p>
          {view.fetched === "fetching" ? (
            <div className="creative__progress" data-creative-progress="">
              <progress max={view.size} value={view.got ?? 0} />
              <span>{editorText("moss.kit.editor.progress", { got: mb(view.got ?? 0), total: mb(view.size) })}</span>
            </div>
          ) : view.fetched === "failed" ? (
            <>
              <p className="creative__line creative__line--error" role="alert">{editorText("moss.kit.editor.downloadFailed", { why: view.fetchError ?? editorText("moss.kit.editor.noReason") })}</p>
              <button type="button" className="creative__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.retry")}</button>
            </>
          ) : view.fetched === "absent" ? (
            <button type="button" className="creative__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.get")}</button>
          ) : (
            <p className="creative__line">{editorText("moss.kit.editor.starting", { app: LIBRARY.title })}</p>
          )}
        </section>
      )}
      {view.notice ? (
        <p className="creative__line" role="status" data-library-notice="">{LIBRARY_NOTICE} <button type="button" className="creative__quiet" onClick={() => ctl.dismissNotice()}>{editorText("moss.kit.editor.gotIt")}</button></p>
      ) : null}
      {lib.backup === "failed" || lib.restore === "failed" ? <p className="creative__line creative__line--error" role="alert" data-library-problem="">{lib.restoreError ?? lib.backupError}</p> : null}
      {view.editor === "loading" ? <p className="creative__line" data-creative-starting="">{editorText("moss.kit.editor.starting", { app: LIBRARY.title })}</p> : null}
      {view.editor === "failed" ? <p className="creative__line creative__line--error" role="alert">{editorText("moss.kit.editor.launchFailed", { app: LIBRARY.title, why: view.editorError ?? editorText("moss.kit.editor.noReason") })}</p> : null}
      <div className="creative__work" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
        {started ? <LibraryToolbar view={view} ctl={ctl} canvas={ed.canvas} appearance={appearanceOf(tokens)} /> : null}
        {view.made !== undefined ? (
          <div className="creative__ask" role="dialog" aria-label={inWords(view.made.text)} data-library-made="">
            <p role="status">{inWords(view.made.text)}</p>
            <button type="button" className="creative__ask-main" disabled={view.busy !== undefined} onClick={() => void ctl.saveMade()}>{view.made.many ? editorText("moss.kit.editor.saveMany") : editorText("moss.kit.editor.saveOne")}</button>
            <button type="button" disabled={view.busy !== undefined} onClick={() => ctl.dropMade()}>{editorText("moss.kit.editor.noSave")}</button>
          </div>
        ) : view.lost !== undefined ? (
          <div className="creative__ask" role="dialog" aria-label={view.lost} data-library-lost="">
            <p role="status">{view.lost}</p>
            <button type="button" className="creative__ask-main" onClick={() => ctl.lostRead()}>{editorText("moss.kit.editor.ok")}</button>
          </div>
        ) : null}
        <div ref={stage} className="creative__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
          {view.editor === "ready" && !view.shown ? <div className="creative__cover" data-library-restoring="">{view.busy !== undefined ? inWords(view.busy) : editorText("moss.kit.editor.openingLibrary")}</div> : null}
        </div>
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
      <button type="button" className="creative__primary" onClick={press}>{editorText("moss.kit.editor.openIn", { app: LIBRARY.title })}</button>
      {said !== undefined ? <p className={`creative__line${said.error === true ? " creative__line--error" : ""}`} role="status">{inWords(said.text)}</p> : null}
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
  const why = view.editor === "failed" ? `${app.title} couldn't start${view.editorError === undefined ? "." : `: ${shortWhy(view.editorError)}`}` : file.says.why;
  const shows = started && !failed && file.says.shown === props.id;
  return (
    <div className="creative" data-creative-view={app.id} data-creative-state={started ? view.editor : `download-${view.fetched}`} data-shown={shows ? "" : undefined}>
      {started ? null : <DownloadCard app={app} view={view} ctl={ctl} />}
      {failed ? (
        <div className="creative__unshown" role="alert" data-view-failed="">
          <p className="creative__line">{editorText("moss.kit.editor.previewFailed", { file: props.name })}{why === undefined ? "" : ` ${why}`}</p>
          <button type="button" className="creative__primary" onClick={() => (view.editor === "failed" ? restart() : file.again())}>{editorText("moss.kit.editor.retry")}</button>
        </div>
      ) : started && !shows ? <p className="creative__line" role="status">{editorText("moss.kit.editor.opening", { file: props.name })}</p> : null}
      {shows && file.says.dropped === true ? <p className="creative__line" role="status">{editorText("moss.kit.editor.readOnly")}</p> : null}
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
export const PhotoView = viewFor("photocraft");

/** A file of the person's own, in no session (`file.edit`): the panel's editor, with its first save where the page says. */
export function CreativeEdit({ app, props, editor }: { app: CreativeApp; props: EditProps; editor?: EditorLike }) {
  const api = usePluginApi();
  const latest = useRef(props);
  latest.current = props;
  const place = useMemo(() => new EditPlace(() => latest.current, (ext) => !app.inPlace.includes(ext)), [props.id]);
  useEffect(() => place.given(props.place), [place, props.place]);
  useEffect(() => () => place.end(), [place]);
  const aside = useMemo(() => ({ place, ...((props.path ?? props.place?.path) !== undefined ? { awaits: true as const } : {}), onDirty: (dirty: boolean, kept?: boolean | "older") => { if (!dirty) place.saved(); latest.current.onState?.(latest.current.id, { dirty, ...(dirty && kept ? { kept } : {}) }); }, onSaved: (save: number, saved: boolean) => { if (saved) place.saved(); latest.current.onState?.(latest.current.id, { dirty: !saved, saved: save }); } }), [place]);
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
      {why !== undefined ? <p className="creative__line creative__line--error" role="alert">{at === undefined ? why : editorText("moss.kit.editor.openFailed", { file: baseName(at), why })}</p> : null}
      <CreativePanel key={props.id} aside={aside} closing={props.closing} {...(props.save !== undefined ? { save: props.save } : {})} app={app} documentId={documentId} {...(editor !== undefined ? { editor } : {})} />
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
export const PhotoEdit = editFor("photocraft");
