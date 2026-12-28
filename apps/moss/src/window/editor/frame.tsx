// One document per file. The SDK and editor globals live here, never in the conversation.
import { useEffect, useRef, useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { configureLayer, LayerRoot, setWindowStrings, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import type { LayerBridge, LayerMessage, MountInfo } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { resolveTokens } from "../../../../../packages/plugin-sdk/src/formats/theme";
import kit from "../../../../../packages/plugin-sdk/src/ui/locales/ja.json" with { type: "json" };
import board from "../../../../../plugins/whiteboard/locales/ja.json" with { type: "json" };
import ja from "../locales/ja.json" with { type: "json" };
import { DocumentsEdit, SheetsEdit, SlidesEdit } from "../../../../../plugins/office/client";
import { DesignEdit, PhotoEdit, VectorEdit, PdfEdit } from "../../../../../plugins/creative/client";
import { MediaPanel } from "../../../../../plugins/media/client";
import { appById } from "../../../../../plugins/media/shared/apps";
import { WhiteboardEdit, DataEdit } from "../../../../../plugins/whiteboard/client";
import { writeFromPage } from "../../../../../plugins/creative/client/large";
import type { EditProps } from "../../../../../vendor/craft/edit";
import { windowText } from "../../shared/window-words";
import { extensionOf, type EditorInfo, type EditorPort } from "../../shared/editors";

const port = (window as Window & typeof globalThis & { editor: EditorPort }).editor;
const send = (change: object) => window.parent.postMessage(change, "moss-app://app");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const tokens = () => {
  const appearance = scheme.matches ? "dark" : "light";
  return { ...resolveTokens(appearance, []), appearance };
};

function Media({ props }: { props: EditProps }) {
  const api = usePluginApi();
  const app = appById(props.extension === "ecproj" ? "effectcraft" : "filmcraft")!;
  const [why, setWhy] = useState<string>();
  useEffect(() => {
    if (!props.path) return;
    void api.host.call<{ failed?: string; unsaved?: string }>("open", { path: props.path, documentId: props.id, app: app.id }, { timeoutMs: 160_000 })
      .then(r => setWhy(r.failed ?? r.unsaved), e => setWhy(String(e)));
  }, [props.id]);
  return <>{why && <p role="alert">{why}</p>}<MediaPanel app={app} documentId={props.id} /></>;
}
const parts: Record<string, ComponentType<{ props: EditProps }>> = {
  DocumentsEdit, SheetsEdit, SlidesEdit, DesignEdit, PhotoEdit, VectorEdit, PdfEdit, WhiteboardEdit, DataEdit, VideoEdit: Media, MotionEdit: Media,
};

function Document({ info }: { info: EditorInfo }) {
  const Component = parts[info.component]!;
  const api = usePluginApi();
  const [name, setName] = useState(info.name);
  const [path, setPath] = useState(info.path);
  const [snapshot, setSnapshot] = useState(info.snapshot);
  const [place, setPlace] = useState<EditProps["place"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    const changed = (event: Event) => setDirty((event as CustomEvent<boolean>).detail);
    window.addEventListener("editor-held", changed);
    return () => window.removeEventListener("editor-held", changed);
  }, []);
  const extension = extensionOf(info.name);
  const report = (saved: { id: string; path: string; name: string }) => {
    setPath(saved.path);
    setName(saved.name);
    send({ name: saved.name, library: saved.id });
  };
  // Only an explicit press makes an editable file from a received snapshot.
  const copy = async () => {
    setBusy(true);
    try {
      const target = await port.place(name, extension);
      const response = await fetch("/snapshot");
      if (!response.ok || !api.files) throw new Error(windowText("moss.bots.filesMoved"));
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || await api.files.stat(target.path)) throw new Error(windowText("moss.bots.editor.changed"));
      await writeFromPage(api.files, target.path, bytes);
      report(target);
      setSnapshot(false);
      setError(undefined);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  // Look at the original even if the Library list is closed. No automatic reload underneath a keystroke.
  // The host checks the content again on Save, even between two observations here.
  useEffect(() => {
    if (!path || !api.files) return;
    let live = true, previous: string | undefined, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const f = await api.files!.stat(path);
        const revision = f ? JSON.stringify([f.id, f.modifiedAt, f.size]) : "missing";
        if (live && previous !== undefined && previous !== revision) setChanged(true);
        previous = revision;
      } catch { /* The host still checks at save. Resume when the environment reconnects. */ }
      if (live) timer = setTimeout(check, document.hidden ? 10000 : 2500);
    };
    void check();
    return () => { live = false; clearTimeout(timer); };
  }, [api, path]);
  const first = useRef(path);
  if (!snapshot && !first.current && info.snapshot) first.current = path;
  return <div className="editor-sheet">
    {snapshot ? <div className="editor-note"><span>{windowText("moss.bots.editor.kept")}</span>
      <button disabled={busy} onClick={() => void copy()}>{windowText("moss.bots.editor.copy")}</button></div> : null}
    {!snapshot && !path && <input className="editor-name" aria-label={windowText("moss.bots.editor.name")} value={name}
      onFocus={e => e.currentTarget.select()} onChange={e => setName(e.target.value)} />}
    {error && <p className="editor-note" role="alert">{error}</p>}
    {changed && <div className="editor-note" role="status"><span>{windowText(dirty ? "moss.bots.editor.keepBoth" : "moss.bots.editor.changed")}</span>
      {!dirty && <button onClick={() => location.reload()}>{windowText("moss.bots.editor.reopen")}</button>}
      <button onClick={() => setChanged(false)}>{windowText("moss.bots.close")}</button></div>}
    {!snapshot && <div className="editor-body"><Component props={{
      id: info.id, extension, path: first.current, place,
      onState: (_, s) => setDirty(s.dirty),
      onRenamed: (_, next) => { setPath(next); send({ name: next.split("/").pop() }); },
      onPlace: async (_, ask, ext) => {
        try {
          const saved = await port.place(name, ext);
          if (!api.files || await api.files.stat(saved.path)) throw new Error(windowText("moss.bots.editor.changed"));
          setError(undefined);
          setPlace({ ask, name: saved.name, path: saved.path });
          report(saved);
        } catch (e) { setPlace({ ask }); setError(String(e)); }
      },
    }} /></div>}
  </div>;
}

async function start() {
  const info = await port.info();
  const strings = { lang: info.language, strings: info.language.startsWith("ja") ? { ...kit.strings, ...board.strings, ...ja.strings } : {} };
  setWindowStrings(strings);
  const mount = info.id, pluginId = info.plugin;
  let receive: (message: LayerMessage) => void = () => {};
  // A single, fixed root has no child spots, native views or navigation into Code.
  const bridge = {
    onMessage(fn) { receive = fn; return () => { receive = () => {}; }; },
    api: (_mount, method, params) => port.api(method, params),
    reportSize() {},
    holdAwake(held) {
      port.held(held);
      send({ held });
      window.dispatchEvent(new CustomEvent("editor-held", { detail: held }));
    },
    async reload() { location.reload(); return undefined; },
  } satisfies Partial<LayerBridge>;
  configureLayer({ bridge: bridge as LayerBridge, modules: { [pluginId]: { Editor: () => <Document info={info} /> } } });
  port.event((method, params) => receive({ type: "api-event", pluginId, method, params }));
  scheme.addEventListener("change", () => receive({ type: "tokens", tokens: { [mount]: tokens() } }));
  const root: MountInfo = {
    mount, pluginId, strings, component: "Editor", entryId: info.component, spot: "file.edit", props: {}, tokens: tokens(), css: [],
    context: { os: navigator.platform.startsWith("Mac") ? "macos" : navigator.platform.startsWith("Win") ? "windows" : "linux",
      material: "none", safeMode: false, window: { narrow: innerWidth < 900 } },
  };
  createRoot(document.getElementById("moss-root")!).render(<LayerRoot info={root} />);
}
void start().catch(() => send({ failed: true }));
