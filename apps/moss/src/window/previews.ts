import { useEffect, useState } from "react";
import type { Attachment } from "../shared/view";
import { bridge } from "./bridge";

/** What was drawn of a file already: asked for once while the window is open. */
const looks = new Map<string, Promise<{ picture?: string; text?: string }>>();
/** A small preview of a file: the one it came with, else the library's; undefined while that is asked for. */
export function usePreview(file: Pick<Attachment, "library" | "preview">, want = true): { picture?: string; text?: string } | undefined {
  const [look, setLook] = useState<{ picture?: string; text?: string }>();
  const id = want && file.preview === undefined ? file.library : undefined;
  useEffect(() => {
    if (id === undefined || bridge().libraryPreview === undefined) return;
    let live = true;
    const got = looks.get(id) ?? bridge().libraryPreview!(id).catch(() => ({}));
    looks.set(id, got);
    if (looks.size > 300) looks.delete(looks.keys().next().value!);
    void got.then((l) => { if (live) setLook(l); });
    return () => { live = false; };
  }, [id]);
  return file.preview !== undefined ? { picture: file.preview } : look;
}
