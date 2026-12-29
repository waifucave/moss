import type { EditProps } from "../../../vendor/craft/edit";
import { kitText as editorText } from "@waifucave/moss-plugin-sdk/ui";
// The Media plugin's components: the panels (Video and Motion), one component parameterised by its app, and the Files panel's "Open in
// Video" / "Open in Motion" for a file the plugin takes (a project, or a media file the Files panel shows no preview of), which opens it
// in its panel.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useEntry, useHoldAwake, useRestartFrame, useTabTitle, useTokens, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { findBundled, type Bundled } from "../../../vendor/craft/bundle";
import { appearanceOf, editorTheme, type Appearance } from "../../../vendor/craft/host-theme";
import { EditorLanguageNote } from "../../../vendor/craft/language";
import { aboutSize, appById, appForFile, baseName, creditOf, kindOf, type AppId, type MediaApp } from "../shared/apps";
import { PanelController, type PanelView } from "./controller";
import type { EditorLike } from "./editor";
import { editorFor } from "./editors";
import { QuietBar } from "./quiet-bar";
import { KeptOffer } from "../../office/client/kept-offer";
import { inWords } from "../../office/client/said";

type PanelProps = { props?: { tab?: string; privateChat?: boolean; closing?: boolean; app?: string; documentId?: string; usedLast?: boolean; session?: string; bot?: string } };

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** One panel: a card until its editor is there, then the canvas with a strip over it. The editor comes with MOSS (`app.bundled`). */
export function MediaPanel({ aside, tab, privateChat, closing, app, documentId, usedLast, session, editor, bundle, onFile, sequenceFrom }: { /** A project in no session (controller.ts). */ aside?: { awaits: boolean }; /** The shell's word for the tab it is in, whether that chat is a private one, and that the person closes it with its changes (plugins/office/client/kept.ts). */ tab?: string; privateChat?: boolean; closing?: boolean; sequenceFrom?: string; onFile?: (path: string, version?: string) => void; app: MediaApp; documentId?: string; usedLast?: boolean; session?: string; editor?: EditorLike; /** Tests: where the bundled build is found. */ bundle?: () => Promise<Bundled | undefined> }) {
  const api = usePluginApi();
  const pluginId = useEntry()?.pluginId ?? "media";
  const restart = useRestartFrame();
  const ed = useMemo(() => editor ?? editorFor(app, restart), [editor, app, restart]);
  const ctl = useMemo(() => new PanelController({ api, app, documentId, sequenceFrom, ...(aside !== undefined ? { aside } : {}), ...(session !== undefined ? { session } : {}), editor: ed, bundle: bundle ?? (() => findBundled(app, pluginId)) }), [api, app, ed]);
  const tokens = useTokens();
  const appearance = appearanceOf(tokens);
  // The Quiet style: nothing over the canvas but its name and three buttons, and those rest on it; it is told MOSS's whole look.
  useEffect(() => ed.setTheme?.(editorTheme(tokens)), [ed, tokens]);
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
  // The shell's "Close X? It has changes that aren't saved" follows the shown project's own report.
  useTabTitle(view.name ?? (view.editor === "ready" ? app.untitled : undefined));
  const [away, setAway] = useState(false);
  useEffect(() => { if (closing === true) void ctl.forget().then(() => setAway(true)); }, [closing]);
  useHoldAwake(view.dirty && !away, { kept: view.kept === undefined ? false : view.kept === "older" ? view.kept : true });
  const target = view.target?.kind === "path" ? view.target.path : view.target?.token;
  useEffect(() => { if (target) onFile?.(target, ctl.savedVersion); }, [target, ctl.savedVersion]);

  const started = view.fetched === "ready" && view.editor !== "idle";
  return (
    <div className="media" data-media-panel={app.id} data-media-state={started ? view.editor : `download-${view.fetched}`} data-kept={view.dirty ? view.kept ?? "none" : undefined} onPointerDown={() => ctl.touched()}>
      <KeptOffer offer={view.offer} why={view.offer?.why} onKeep={() => void ctl.keepOffer()} onDiscard={() => ctl.discardOffer()} />
      <EditorLanguageNote started={ed.canvas?.lang} className="media__held" quiet="media__quiet" />
      {started ? null : view.fetched === "unbundled" ? <Unbundled app={app} /> : <DownloadCard app={app} view={view} ctl={ctl} />}
      {view.held !== undefined ? (
        <div className="media__held" role="status" data-media-held={view.held.name}>
          <span>{editorText("moss.kit.editor.made", { app: app.title, name: view.held.name })}</span>
          <button type="button" onClick={() => void ctl.saveHeld()}>{editorText("moss.kit.editor.saveAs")}</button>
          <button type="button" className="media__quiet" onClick={() => ctl.dismissHeld()}>{editorText("moss.kit.editor.dismiss")}</button>
        </div>
      ) : null}
      {view.sheet !== undefined ? (
        <div className="media__sheet" role="dialog" aria-label={editorText("moss.kit.editor.open")} data-media-sheet="">
          <p>{inWords(view.sheet.text)}</p>
          <button type="button" className="media__primary" onClick={() => ctl.answerSheet(true)}>{editorText("moss.kit.editor.continue")}</button>
          <button type="button" className="media__quiet" onClick={() => ctl.answerSheet(false)}>{editorText("moss.kit.editor.cancel")}</button>
        </div>
      ) : null}
      {view.missing.length > 0 ? (
        <ul className="media__missing" data-media-missing="" aria-label={editorText("moss.kit.editor.notFound")}>
          {view.missing.map((m) => (
            <li key={`${m.recorded}`} data-media-missing-item={m.name}>{m.name}: {inWords(m.why).replace(/(?<![。.])$/, ".")}{app.relinks ? editorText("moss.kit.editor.useImport") : ""}</li>
          ))}
        </ul>
      ) : null}
      {view.editor === "loading" ? <p className="media__line" data-media-starting="">{editorText("moss.kit.editor.starting", { app: app.title })}</p> : null}
      {view.editor === "failed" ? <p className="media__line media__line--error" role="alert">{editorText("moss.kit.editor.launchFailed", { app: app.title, why: view.editorError ?? editorText("moss.kit.editor.noReason") })}</p> : null}
      <div className="media__work" data-shown={started && view.editor !== "failed" ? "true" : "false"}>
        {started ? <QuietStrip app={app} view={view} ctl={ctl} editor={ed} appearance={appearance} /> : null}
        <div ref={stage} className="media__stage" data-shown={started && view.editor !== "failed" ? "true" : "false"} />
      </div>
    </div>
  );
}

/** The Quiet strip, and what the panel has to say under it: a word on what was done goes by itself, the rest stays. */
function QuietStrip({ app, view, ctl, editor, appearance }: { app: MediaApp; view: PanelView; ctl: PanelController; editor: EditorLike; appearance: Appearance }) {
  const [about, setAbout] = useState(false);
  const says = view.busy ?? view.note?.text;
  const act = {
    open: () => ctl.open(),
    importPicked: () => ctl.importPicked(),
    save: () => ctl.save(),
    saveAs: () => ctl.saveAs(),
    rename: (name: string) => ctl.rename(name),
    history: (action: "undo" | "redo") => editor.call("execute", [`edit.${action}`, {}]).catch(() => undefined),
    about: () => setAbout((v) => !v),
  };
  return (
    <QuietBar app={app} view={view} act={act} canvas={editor.canvas} appearance={appearance}>
      {about || says !== undefined ? (
        <div key={says ?? "about"} className="media__word" data-passing={(!about && view.busy === undefined && view.note?.error !== true) || undefined}>
          {about ? <p className="media__note" data-media-about="">{creditOf(app)}</p> : null}
          {says !== undefined ? <p className={`media__note${view.note?.error === true ? " media__note--error" : ""}`} role="status" data-media-note="">{inWords(says)}</p> : null}
        </div>
      ) : undefined}
    </QuietBar>
  );
}

/** An editor MOSS builds that this MOSS doesn't ship (a development tree before the release staged it). */
function Unbundled({ app }: { app: MediaApp }) {
  return (
    <section className="media__card" aria-label={app.title} data-media-unbundled="">
      <h2 className="media__title">{app.title}</h2>
      <p>{editorText("moss.kit.editor.missingBundle", { app: app.title, kind: app.kind })}</p>
      <p className="media__credit">{creditOf(app)}</p>
    </section>
  );
}

function DownloadCard({ app, view, ctl }: { app: MediaApp; view: PanelView; ctl: PanelController }) {
  return (
    <section className="media__card" aria-label={editorText("moss.kit.editor.getNamed", { app: app.title })}>
      <h2 className="media__title">{app.title}</h2>
      <p>{editorText("moss.kit.editor.runs", { app: app.title, kind: app.kind })}{app.bundled === undefined ? editorText("moss.kit.editor.download", { size: aboutSize(view.size), host: app.source }) : ""}</p>
      <p className="media__credit">{creditOf(app)}</p>
      {view.fetched === "fetching" ? (
        <div className="media__progress" data-media-progress="">
          <progress max={view.size} value={view.got ?? 0} />
          <span>{editorText("moss.kit.editor.progress", { got: mb(view.got ?? 0), total: mb(view.size) })}</span>
        </div>
      ) : view.fetched === "failed" ? (
        <>
          <p className="media__line media__line--error" role="alert">{editorText("moss.kit.editor.downloadFailed", { why: view.fetchError ?? editorText("moss.kit.editor.noReason") })}</p>
          <button type="button" className="media__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.retry")}</button>
        </>
      ) : view.fetched === "checking" ? (
        <p className="media__line" data-media-checking="">{editorText("moss.kit.editor.check")}</p>
      ) : view.fetched === "absent" ? (
        <button type="button" className="media__primary" onClick={() => void ctl.getEditor()}>{editorText("moss.kit.editor.get")}</button>
      ) : (
        <p className="media__line">{editorText("moss.kit.editor.starting", { app: app.title })}</p>
      )}
    </section>
  );
}


const panelFor = (id: AppId) => {
  const app = appById(id)!;
  return function Panel({ props }: PanelProps) {
    return <MediaPanel app={app} documentId={props?.documentId} usedLast={props?.usedLast} {...(props?.session !== undefined ? { session: props.session } : {})} tab={props?.tab} privateChat={props?.privateChat} closing={props?.closing} />;
  };
};

export const VideoPanel = panelFor("filmcraft");
export const MotionPanel = panelFor("effectcraft");

/** The Files panel's "Open in Video" for a file the plugin takes: its name and a button that opens it in its panel (a project opens; a
 *  media file is imported into the open project, and is only read). */
export function MediaOpen({ props }: { props: { path: string; extension?: string } }) {
  const api = usePluginApi();
  const app = appForFile(props.path);
  const [said, setSaid] = useState<{ text: string; error?: boolean } | undefined>(undefined);
  if (app === undefined) return <p className="media__line">{editorText("moss.kit.editor.noMedia", { file: baseName(props.path) })}</p>;
  const kind = kindOf(app, props.path);
  const press = () => {
    // The panel first, inside the press (the window takes it only from the person's own press), then the file. A refusal is said,
    // never swallowed: the person then opens the panel from the bar, and the file waits for it there.
    const documentId = crypto.randomUUID();
    const opening = api.shell?.openPanel?.(app.panel, { documentId });
    const panelRefused = (e: unknown) => `Open the ${app.title} panel from the bar (${e instanceof Error ? e.message : String(e)}).`;
    let refusedPanel: string | undefined = opening === undefined ? `Open the ${app.title} panel from the bar.` : undefined;
    const panel = (opening ?? Promise.resolve()).then(() => undefined, (e: unknown) => {
      refusedPanel = panelRefused(e);
      setSaid({ text: refusedPanel, error: true });
    });
    const send = (discard: boolean) => api.host.call<{ delivered: boolean; unsaved?: string; failed?: string; session?: string; note?: string }>("open", { ...(refusedPanel === undefined ? { documentId } : {}), path: props.path, ...(discard ? { discard: true } : {}) }, { timeoutMs: 160_000 });
    setSaid({ text: `${kind === "media" ? "Importing" : "Opening"} in ${app.title}…` });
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
        const where = r.delivered ? `${kind === "media" ? "Imported" : "Opened"} in ${app.title}.${r.note !== undefined ? ` ${r.note}` : ""}` : `It ${kind === "media" ? "imports" : "opens"} in ${app.title} once its editor is there.`;
        if (refusedPanel === undefined) return setSaid({ text: `${where}` });
        // The panel didn't open here: say where the file went. A panel already open (on this tab or another) took it, or it waits for the panel to open.
        const went = r.delivered
          ? `${baseName(props.path)} went to the ${app.title} panel that was already open${r.session !== undefined ? ` (session ${r.session})` : ""}.`
          : `${baseName(props.path)} goes there once the panel is open.`;
        setSaid({ text: `${refusedPanel} ${went}`, error: true });
      } catch (e) {
        setSaid({ text: e instanceof Error ? e.message : String(e), error: true });
      }
    })();
  };
  return (
    <section className="media__preview" data-media-open={app.id}>
      <p className="media__name">{baseName(props.path)}</p>
      <button type="button" className="media__primary" onClick={press}>{editorText("moss.kit.editor.openIn", { app: app.title })}</button>
      {kind === "media" ? <p className="media__line">{editorText("moss.kit.editor.importInto")}</p> : null}
      {said !== undefined ? <p className={`media__line${said.error === true ? " media__line--error" : ""}`} role="status">{inWords(said.text)}</p> : null}
    </section>
  );
}

function Media({ props, ...tests }: { props: EditProps; editor?: EditorLike; /** Tests: where the bundled build is found. */ bundle?: () => Promise<Bundled | undefined> }) {
  const api = usePluginApi();
  const app = appById(props.extension === "ecproj" ? "effectcraft" : "filmcraft")!;
  const [why, setWhy] = useState<string>();
  useEffect(() => {
    if (!props.path) return;
    void api.host.call<{ failed?: string; unsaved?: string }>("open", { path: props.path, documentId: props.id, app: app.id }, { timeoutMs: 160_000 })
      .then(r => setWhy(r.failed ?? r.unsaved), e => setWhy(String(e)));
  }, [props.id]);
  return <>{why && <p role="alert">{why}</p>}<MediaPanel aside={{ awaits: props.path !== undefined }} app={app} documentId={props.id} sequenceFrom={props.path} onFile={props.onFile} closing={props.closing} {...tests} /></>;
}
export const VideoEdit = Media;
export const MotionEdit = Media;
