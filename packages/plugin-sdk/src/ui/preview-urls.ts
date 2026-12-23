// The addresses of pictures a box shows before they are sent (`URL.createObjectURL`): each holds the whole picture until it is given back.
import { useEffect, useRef } from "react";

/** Gives back every address that is no longer shown, and all of them when the box goes. */
export function usePreviewUrls(urls: readonly (string | undefined)[]): void {
  const shown = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const now = new Set(urls.filter((u): u is string => u !== undefined));
    for (const u of shown.current) if (!now.has(u)) URL.revokeObjectURL(u);
    shown.current = now;
  });
  useEffect(() => () => { for (const u of shown.current) URL.revokeObjectURL(u); shown.current = new Set(); }, []);
}
