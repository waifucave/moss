import { createContext, useContext, useCallback, useEffect, useRef, useState } from "react";
import type { LibraryHost } from "../../../../../plugins/moss/plugins/panel/client/library/entry";
import { BesideEditor } from "./layout";
import { findEditor, type EditorCatalogue } from "../../shared/editors";
import { bridge } from "../bridge";
import { sentFile, shownFile, type OpenFile, type Tabs } from "../FileTabs";
import { windowText } from "../window-text";

export const Catalogue = createContext<EditorCatalogue>({ editors: [], viewers: [] });
export function useCatalogue(revision: number, connection: string) {
  const [catalogue, set] = useState<EditorCatalogue>({ editors: [], viewers: [] });
  useEffect(() => {
    let live = true;
    if (connection === "connected") void bridge().editorCatalogue?.().then(c => { if (live) set(c); }, () => {});
    return () => { live = false; };
  }, [revision, connection]);
  return catalogue;
}

export const OpenEditor = createContext<LibraryHost["openEditor"]>(undefined);
export function useEditorOpen(open: Tabs["open"], bot: string | undefined, close: (state: { open: false }) => void) {
  const edit = useCallback<NonNullable<LibraryHost["openEditor"]>>((name, item) => {
    if (!bot) return;
    // The Library also lists sessions and bots that no longer have a conversation in this window.
    const file = sentFile(bot, { name, kind: item?.kind === "picture" ? "image" : "file", library: item?.id });
    open(item ? file : { ...file, key: crypto.randomUUID(), draft: true });
    close({ open: false });
  }, [bot, open, close]);
  return bot && bridge().editorOpen ? edit : undefined;
}

export const editing = (file: OpenFile, catalog: EditorCatalogue) => !file.previewOnly && !!bridge().editorOpen && (file.unsaved || !!findEditor(catalog.editors, file.name));

export function EditorDeck({ tabs }: { tabs: Tabs }) {
  const catalog = useContext(Catalogue);
  if (!bridge().editorOpen) return null;
  return <>{tabs.files.map(file => editing(file, catalog) ?
    <EditorTab key={file.key} file={file} tabs={tabs} /> : null)}</>;
}

function EditorTab({ file, tabs }: { file: OpenFile; tabs: Tabs }) {
  const { editors } = useContext(Catalogue);
  const iframe = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const wide = useContext(BesideEditor);
  const front = tabs.front?.key === file.key;
  useEffect(() => {
    let live = true, address: string | undefined;
    void bridge().editorOpen!(shownFile(file), file.draft ? "draft" : "open").then(url => {
      address = url;
      if (!live) { if (url) bridge().editorClose?.(url); return; }
      if (!url) setFailed(true);
      else setSrc(url);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; if (address) bridge().editorClose?.(address); };
  }, [file.key]);
  useEffect(() => {
    if (!src) return;
    const message = (e: MessageEvent) => {
      if (!iframe.current || e.source !== iframe.current.contentWindow || e.origin + "/" !== src) return;
      if (typeof e.data?.held === "boolean") tabs.held(file.key, e.data.held);
      if (typeof e.data?.name === "string" && findEditor(editors, e.data.name)) tabs.named(file.key, e.data.name, typeof e.data.library === "string" ? e.data.library : undefined);
      if (e.data?.failed) setFailed(true);
    };
    window.addEventListener("message", message);
    return () => window.removeEventListener("message", message);
  }, [src, file.key, tabs.held, tabs.named, editors]);
  useEffect(() => { if (file.closing && src) iframe.current?.contentWindow?.postMessage({ closing: true }, src.slice(0, -1)); }, [file.closing, src]);
  useEffect(() => {
    if (failed && !file.draft) tabs.preview(file.key);
  }, [failed, file.key, file.draft, tabs.preview]);
  if (failed && !file.draft) return null;
  return <section className="editor-tab" data-wide={wide || undefined} aria-label={file.name} hidden={!front} inert={!front}>
    {failed ? <p role="alert">{windowText("moss.bots.editor.unavailable")}</p> :
      src && <iframe aria-label={file.name} ref={iframe} src={src} allow={findEditor(editors, file.name)?.isolated ? "cross-origin-isolated" : undefined} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />}
  </section>;
}
