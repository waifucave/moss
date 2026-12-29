import { useLayoutEffect, useState, type ComponentType } from "react";
import type { ViewPiece, ViewProps } from "../../../../../vendor/craft/view";
import { snapshotMedia, extensionOf, type EditorInfo } from "../../shared/editors";
import { windowText } from "../../shared/window-words";

export type Viewer = ComponentType<{ props: ViewProps }>;

// Kept files use the same read-only views as Code. Give those the piece they ask for, never a writable path.
export function Snapshot({ info, View }: { info: EditorInfo; View?: Viewer }) {
  const [piece, setPiece] = useState<ViewPiece>();
  const [failed, setFailed] = useState(false);
  const extension = extensionOf(info.name);
  useLayoutEffect(() => {
    if (!info.preview) return;
    const receive = (e: MessageEvent) => {
      if (e.source === parent && e.origin === "moss-app://app" && e.data?.piece) setPiece({ ...e.data.piece, id: info.id });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [info]);
  if (!View) {
    const Player = snapshotMedia(extension);
    return Player ? <Player controls src="/snapshot" /> : <p role="status">{windowText("moss.bots.editor.noPreview")}</p>;
  }
  if (failed) return <p role="alert">{windowText("moss.bots.filesMoved")}</p>;
  const onNeed = async (id: string, ask: number, at: number) => {
    if (info.preview) { parent.postMessage({ ask, at }, "moss-app://app"); return; }
    if (at < 0) { setPiece(undefined); return; }
    try {
      const r = await fetch("/snapshot", { headers: { Range: "bytes=" + at + "-" + (at + 524287) } });
      if (!r.ok) throw new Error();
      const bytes = new Uint8Array(await r.arrayBuffer());
      const size = Number(r.headers.get("Content-Range")?.split("/")[1] ?? bytes.length);
      if (!bytes.length || !Number.isSafeInteger(size) || size < at + bytes.length) throw new Error();
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      setPiece({ id, ask, at, dataBase64: btoa(binary), ...(at + bytes.length < size ? { next: at + bytes.length } : {}) });
    } catch { setFailed(true); }
  };
  return <View props={{ id: info.id, name: info.name, extension, onNeed, piece }} />;
}
