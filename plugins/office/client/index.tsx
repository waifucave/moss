import { kitText as editorText } from "@waifucave/moss-plugin-sdk/ui";
// The Office plugin's components: the three panels (Documents, Sheets, Slides), each one editor parameterised by its
// app, and the Files panel's preview of an office file, which opens it in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEntry, useHoldAwake, useRestartFrame, useTabTitle, usePluginApi, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { aboutSize, appById, appForFile, appForMediaType, baseName, creditOf, type AppId, type OfficeApp } from "../shared/apps";
import { PanelController, type PanelView } from "./controller";
import { editorFor, findBundled, type Bundled, type EditorLike } from "./editor";
import { EditPlace, type EditProps } from "../../../vendor/craft/edit";
import { FileView, onlyLooks, shortWhy, type ViewProps } from "../../../vendor/craft/view";
import { EditorLanguageNote } from "../../../vendor/craft/language";
import { appearanceOf, editorTheme, type Appearance } from "./craft-theme";
import { QuietBar, stepNames } from "./quiet-bar";
import { KeptOffer } from "./kept-offer";
import { inWords, saidParts } from "./said";

type PanelProps = { props?: { app?: string; documentId?: string; usedLast?: boolean; session?: string; bot?: string; tab?: string; privateChat?: boolean; closing?: boolean } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: a card until its editor is there, then the canvas with a strip over it. The editor comes with MOSS
 *  (`app.bundled`) and starts from the plugin's own folder, in MOSS's look (the layer's tokens, live), its own chrome off. */
export function OfficePanel({ tab, privateChat, closing, aside, save, app, documentId, usedLast, session, editor, bundle }: { /** The shell's word for the tab it is in, whether that chat is a private one, and that the person closes it with its changes (kept.ts). */ tab?: string; privateChat?: boolean; closing?: boolean; /** A file of the person's own (`file.edit`): where its saves go, and what hears of unsaved changes. */ aside?: { place: EditPlace; awaits?: true; onDirty(dirty: boolean, kept?: boolean | "older"): void; onSaved(save: number, saved: boolean): void }; /** Another number: Save, pressed outside the editor. */ save?: number; app: OfficeApp; documentId?: string; usedLast?: boolean; session?: string; editor?: EditorLike; /** Tests: where the bundled build is found (`null`: none is looked for). */ bundle?: (() => Promise<Bundled | undefined>) | null }) {
  const own = usePluginApi();
  const api = useMemo(() => (aside === undefined ? own : aside.place.api(own)), [own, aside?.place]);
  const pluginId = useEntry()?.pluginId ?? "office";
  const tokens = useTokens();
  const ed = useMemo(() => editor ?? editorFor(app), [editor, app]);
  const ctl = useMemo(() => {
    const find = bundle === null ? undefined : bundle ?? (app.bundled !== undefined ? () => findBundled(app, pluginId) : undefined);
    return new PanelController({
      api, app, documentId, ...(session !== undefined ? { session } : {}), ...(aside !== undefined ? { aside: true as const, ...(aside.awaits === true ? { awaits: true as const } : {}), onRenamed: (path: string) => aside.place.renamed(path) } : {}), editor: ed,
      // The editor's own title row, File tab and ribbon never show: the strip names the file, and the bar's More has the rest.
      ...(find !== undefined ? { bundle: find, beforeStart: async () => {
        ed.setChrome?.("none");
        if (app.id !== "wordcraft" || !ed.canvas) return;
        const author = (await api.settings.get<string>("commentAuthor"))?.trim();
        if (author) ed.canvas.setAttribute("data-author", author);
        else ed.canvas.removeAttribute("data-author");
      } } : {}),
    });
  }, [api, app, ed]);
  // MOSS's look, live: every change of the tokens (a theme, light and dark) reaches the editor.
  useEffect(() => ed.setTheme?.(editorTheme(tokens)), [ed, tokens]);
  const appearance = appearanceOf(tokens);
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
  useTabTitle(view.name ?? (view.editor === "ready" ? `Untitled ${app.untitled.toLowerCase()}` : undefined));
  const [away, setAway] = useState(false);
  useEffect(() => { if (closing === true) void ctl.forget().then(() => setAway(true)); }, [closing]);
  const holds = (view.dirty || view.held !== undefined) && !away, kept = view.held !== undefined || view.kept === undefined ? false : view.kept === "older" ? view.kept : true;
  useEffect(() => aside?.onDirty(view.dirty && !away, kept), [view.dirty, away, kept]);
  const target = view.target?.path ?? (view.target?.kind === "grant" ? view.target.token : undefined);
  useEffect(() => { if (target) aside?.place.file(target, ctl.savedVersion); }, [target, ctl.savedVersion]);
  useEffect(() => { if (save !== undefined) void ctl.save().then((r) => aside?.onSaved(save, r.saved && !ctl.view.dirty)); }, [save]);
  useHoldAwake(holds, { kept });

  const started = view.fetched === "ready" && view.editor !== "idle";
  return (
    <div className="office" data-office-panel={app.id} data-office-state={started ? view.editor : `download-${view.fetched}`} data-kept={view.dirty ? view.kept ?? "none" : undefined} onPointerDown={() => ctl.touched()}>
      <KeptOffer offer={view.offer} why={view.offer?.why} onKeep={() => void ctl.keepOffer()} onDiscard={() => ctl.discardOffer()} />
      <EditorLanguageNote started={ed.canvas?.lang} className="office__held" quiet="office__quiet" />
      {started ? null : view.fetched === "unbundled" ? <Unbundled app={app} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
      {view.held !== undefined ? (
        <div className="office__held" role="status" data-office-held={view.held.name}>
          <span>{editorText("moss.kit.editor.made", { app: app.title, name: view.held.name })}</span>
          <button type="button" onClick={() => void ctl.saveHeld()}>{editorText("moss.kit.editor.saveAs")}</button>
          <button type="button" className="office__quiet" onClick={() => ctl.dismissHeld()}>{editorText("moss.kit.editor.dismiss")}</button>
        </div>
      ) : null}
      {view.editor === "loading" ? <p className="office__line">{editorText("moss.kit.editor.starting", { app: app.title })}</p> : null}
      {view.editor === "failed" ? <p className="office__line office__line--error" role="alert">{editorText("moss.kit.editor.launchFailed", { app: app.title, why: view.editorError ?? editorText("moss.kit.editor.noReason") })}</p> : null}
      <div className="office__work" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
        {started ? <QuietStrip app={app} view={view} ctl={ctl} editor={ed} appearance={appearance} /> : null}
        <div ref={stage} className="office__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"} />
      </div>
    </div>
  );
}

/** An editor MOSS builds that this MOSS doesn't ship (a development tree before the release staged it). */
function Unbundled({ app }: { app: OfficeApp }) {
  return (
    <section className="office__card" aria-label={app.title} data-office-unbundled="">
      <h2 className="office__title">{app.title}</h2>
      <p>{editorText("moss.kit.editor.missingBundle", { app: app.title, kind: app.kind })}</p>
      <p className="office__credit">{creditOf(app)}</p>
    </section>
  );
}

function DownloadCard({ app, view, ctl }: { app: OfficeApp; view: PanelView; ctl: PanelController }) {
  return (
    <section className="office__card" aria-label={editorText("moss.kit.editor.getNamed", { app: app.title })}>
      <h2 className="office__title">{app.title}</h2>
      <p>{editorText("moss.kit.editor.runs", { app: app.title, kind: app.kind })}{app.bundled === undefined ? editorText("moss.kit.editor.download", { size: aboutSize(view.size), host: app.source }) : ""}</p>
      <p className="office__credit">{creditOf(app)}</p>
      {view.fetched === "fetching" ? (
        <div className="office__progress" data-office-progress="">
          <progress max={view.size} value={view.got ?? 0} />
          <span>{editorText("moss.kit.editor.progress", { got: mb(view.got ?? 0), total: mb(view.size) })}</span>
        </div>
      ) : view.fetched === "failed" ? (
        <>
          <p className="office__line office__line--error" role="alert">{editorText("moss.kit.editor.downloadFailed", { why: view.fetchError ?? editorText("moss.kit.editor.noReason") })}</p>
          <button type="button" className="office__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.retry")}</button>
        </>
      ) : view.fetched === "absent" ? (
        <button type="button" className="office__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.get")}</button>
      ) : (
        <p className="office__line">{editorText("moss.kit.editor.starting", { app: app.title })}</p>
      )}
    </section>
  );
}

/** The Quiet strip, and what the panel has to say under it: a word on what was done goes by itself, the rest stays. */
function QuietStrip({ app, view, ctl, editor, appearance }: { app: OfficeApp; view: PanelView; ctl: PanelController; editor: EditorLike; appearance: Appearance }) {
  const [about, setAbout] = useState(false);
  const says = about || view.busy !== undefined || view.note !== undefined;
  const passing = !about && view.busy === undefined && view.note?.error !== true && view.note?.saveAs !== true && view.note?.missing === undefined;
  const act = {
    open: () => ctl.open(),
    save: () => ctl.save(),
    saveAs: () => ctl.saveAs(),
    rename: (name: string) => ctl.rename(name),
    history: (action: "undo" | "redo") => editor.call("execute", [`edit.${action}`, {}]).catch(() => undefined),
    steps: async () => stepNames(await editor.call("execute", ["edit.undoHistory", {}])),
    undoSteps: (count: number) => editor.call("execute", ["edit.undoTo", { count }]).catch(() => undefined),
    about: () => setAbout((v) => !v),
  };
  return (
    <QuietBar app={app} view={view} act={act} canvas={editor.canvas} appearance={appearance}>
      {says ? <div key={view.busy ?? view.note?.text ?? "about"} className="office__word" data-passing={passing || undefined}><Notes app={app} view={view} ctl={ctl} about={about} /></div> : undefined}
    </QuietBar>
  );
}

/** What the panel has to say: About, a save's or an open's line, its Save as… offer, what is missing. */
function Notes({ app, view, ctl, about }: { app: OfficeApp; view: PanelView; ctl: PanelController; about: boolean }) {
  const ready = view.editor === "ready" && view.busy === undefined;
  return (
    <>
      {about ? <p className="office__note" data-office-about="">{creditOf(app)}{editorText("moss.kit.editor.licence")}</p> : null}
      {view.busy !== undefined || view.note !== undefined ? (
        <p className={`office__note${view.note?.error === true ? " office__note--error" : ""}`} role="status" data-office-note="">{inWords(view.busy ?? view.note?.text ?? "")}</p>
      ) : null}
      {view.busy === undefined && view.note?.saveAs === true ? (
        <button type="button" className="office__primary" disabled={!ready} onClick={() => void ctl.saveAs()} data-office-saveas-offer="">{editorText("moss.kit.editor.saveAs")}</button>
      ) : null}
      {view.busy === undefined && view.note?.missing !== undefined ? <p className="office__note office__note--detail" data-office-missing="">{editorText("moss.kit.editor.missing", { name: saidParts(view.note.missing) })}</p> : null}
    </>
  );
}

const panelFor = (id: AppId) => {
  const app = appById(id)!;
  return function Panel({ props }: PanelProps) {
    return <OfficePanel app={app} documentId={props?.documentId} usedLast={props?.usedLast} {...(props?.session !== undefined ? { session: props.session } : {})} tab={props?.tab} privateChat={props?.privateChat} closing={props?.closing} />;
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
  if (app === undefined) return <p className="office__line">{editorText("moss.kit.editor.noOffice", { file: baseName(props.path) })}</p>;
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
      <button type="button" className="office__primary" onClick={press}>{editorText("moss.kit.editor.openIn", { app: app.title })}</button>
      {said !== undefined ? <p className={`office__line${said.error === true ? " office__line--error" : ""}`} role="status">{inWords(said.text)}</p> : null}
    </section>
  );
}

/** A file only looked at (`file.view`): the app's editor with the file's bytes, no channel to the host half and no way to save. */
export function OfficeView({ app, props, editor }: { app: OfficeApp; props: ViewProps; editor?: EditorLike }) {
  const restart = useRestartFrame();
  const api = usePluginApi();
  const tokens = useTokens();
  const pluginId = useEntry()?.pluginId ?? "office";
  const ed = useMemo<EditorLike>(() => editor ?? editorFor(app), [editor, app]);
  const ctl = useMemo(() => new PanelController({ api, app, editor: ed, view: true, ...(app.bundled ? { bundle: () => findBundled(app, pluginId) } : {}), beforeStart: async () => ed.setChrome?.("none") }), [api, app, ed]);
  const [view, setView] = useState<PanelView>(ctl.view);
  const [, again] = useState(0);
  const file = useMemo(() => new FileView(ed, () => again((n) => n + 1)), [ed]);
  const stage = useRef<HTMLDivElement | null>(null);
  useEffect(() => ed.setTheme?.(editorTheme(tokens)), [ed, tokens]);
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
  const why = view.editor === "failed" ? `${app.title} couldn't start${view.editorError === undefined ? "." : `: ${shortWhy(view.editorError)}`}` : file.says.why;
  const shows = started && !failed && file.says.shown === props.id;
  return (
    <div className="office" data-office-view={app.id} data-office-state={started ? view.editor : `download-${view.fetched}`} data-shown={shows ? "" : undefined}>
      {started ? null : view.fetched === "unbundled" ? <Unbundled app={app} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
      {failed ? (
        <div className="office__unshown" role="alert" data-view-failed="">
          <p className="office__line">{editorText("moss.kit.editor.previewFailed", { file: props.name })}{why === undefined ? "" : ` ${why}`}</p>
          <button type="button" className="office__primary" onClick={() => (view.editor === "failed" ? restart() : file.again())}>{editorText("moss.kit.editor.retry")}</button>
        </div>
      ) : started && !shows ? <p className="office__line" role="status">{editorText("moss.kit.editor.opening", { file: props.name })}</p> : null}
      {shows && file.says.dropped === true ? <p className="office__line" role="status">{editorText("moss.kit.editor.readOnly")}</p> : null}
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
      {why !== undefined ? <p className="office__line office__line--error" role="alert">{at === undefined ? why : editorText("moss.kit.editor.openFailed", { file: baseName(at), why })}</p> : null}
      <OfficePanel key={props.id} aside={aside} closing={props.closing} {...(props.save !== undefined ? { save: props.save } : {})} app={app} documentId={documentId} {...(editor !== undefined ? { editor } : {})} />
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
