import { createContext, useCallback, useEffect, useRef, useState } from "react";
import type { LibraryHost } from "../../../../../plugins/moss/plugins/panel/client/library/entry";
import type { Attachment } from "../../shared/view";
import { editorOf } from "../../shared/editors";
import { bridge } from "../bridge";
import { sentFile, shownFile, type OpenFile, type Tabs } from "../FileTabs";
import { windowText } from "../window-text";

export const OpenEditor = createContext<LibraryHost["openEditor"]>(undefined);
export function useEditorOpen(open: Tabs["open"], bot: string | undefined, side: { open: boolean; file?: Attachment; owner?: string }, close: (state: { open: false }) => void) {
  // A window without the file bar can still receive a chat file in the side strip.
  useEffect(() => {
    if (!bot || !side.open || !side.file || !bridge().editorOpen || !editorOf(side.file.name)) return;
    open(sentFile(side.owner ?? bot, side.file));
    close({ open: false });
  }, [bot, side, open, close]);
  const edit = useCallback<NonNullable<LibraryHost["openEditor"]>>((name, item) => {
    if (!bot) return;
    const owner = item?.bot?.id ?? bot;
    const file = sentFile(owner, { name, kind: item?.kind === "picture" ? "image" : "file", library: item?.id });
    open(item ? file : { ...file, key: crypto.randomUUID(), draft: true });
    close({ open: false });
  }, [bot, open, close]);
  return bot && bridge().editorOpen ? edit : undefined;
}

export function EditorDeck({ tabs }: { tabs: Tabs }) {
  if (!bridge().editorOpen) return null;
  return <>{tabs.files.map(file => editorOf(file.name) ?
    <EditorTab key={file.key} file={file} tabs={tabs} /> : null)}</>;
}

function EditorTab({ file, tabs }: { file: OpenFile; tabs: Tabs }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [wide, setWide] = useState(false);
  const front = tabs.front?.key === file.key;
  useEffect(() => {
    let live = true, address: string | undefined;
    void bridge().editorOpen!(shownFile(file), !!file.draft, document.documentElement.lang).then(url => {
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
      if (typeof e.data?.name === "string" && editorOf(e.data.name)) tabs.named(file.key, e.data.name, typeof e.data.library === "string" ? e.data.library : undefined);
      if (e.data?.failed) setFailed(true);
    };
    window.addEventListener("message", message);
    return () => window.removeEventListener("message", message);
  }, [src, file.key, tabs.held, tabs.named]);
  useEffect(() => {
    const parent = iframe.current?.closest(".middle");
    if (!parent || !front || !src || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(([box]) => setWide((box?.contentRect.width ?? 0) >= 940));
    resize.observe(parent);
    return () => resize.disconnect();
  }, [front, src]);
  if (failed && !file.draft) return null;
  return <section className="editor-tab" data-wide={wide || undefined} aria-label={file.name} hidden={!front} inert={!front}>
    {failed ? <p role="alert">{windowText("moss.bots.editor.unavailable")}</p> :
      src && <iframe title={file.name} ref={iframe} src={src} allow={editorOf(file.name)?.plugin === "media" ? "cross-origin-isolated" : undefined} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />}
  </section>;
}
