import { useEffect, useRef, useState } from "react";
import type { ViewProps } from "../../../../../vendor/craft/view";
import { bridge } from "../bridge";
import { windowText } from "../window-text";

// Forward the Library's existing, selection-bound piece requests. The frame gets no path and no Library RPC.
export function Preview({ view }: { view: ViewProps }) {
  const box = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const latest = useRef(view);
  latest.current = view;
  useEffect(() => {
    let live = true, address: string | undefined;
    const host = bridge();
    const need = (e: MessageEvent) => {
      if (!address || !box.current || e.source !== box.current.contentWindow || e.origin + "/" !== address) return;
      const { ask, at } = e.data ?? {};
      if (e.data?.failed) setFailed(true);
      if (Number.isSafeInteger(ask) && Number.isSafeInteger(at) && at >= -1) latest.current.onNeed?.(view.id, ask, at);
    };
    window.addEventListener("message", need);
    void host.editorOpen?.({ name: view.name, bot: "", kind: "file" }, "preview").then(url => {
      address = url;
      if (!live) { if (url) host.editorClose?.(url); return; }
      if (!url) setFailed(true);
      else setSrc(url);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; window.removeEventListener("message", need); if (address) host.editorClose?.(address); };
  }, [view.id]);
  useEffect(() => {
    if (src && view.piece) box.current?.contentWindow?.postMessage({ piece: view.piece }, src);
  }, [view.piece, src]);
  return failed ? <p role="alert">{windowText("moss.bots.editor.unavailable")}</p> :
    src ? <iframe ref={box} aria-label={view.name} src={src} className="file-frame" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" /> : null;
}
