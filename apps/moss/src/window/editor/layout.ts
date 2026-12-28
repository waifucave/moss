import { createContext, useEffect, useRef, useState } from "react";

/** Width of the actual page after the bot and environment strips have taken their places. */
export const BesideEditor = createContext(false);
export function useEditorWidth() {
  const page = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!page.current || typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(([box]) => setWide((box?.contentRect.width ?? 0) >= 940));
    resize.observe(page.current);
    return () => resize.disconnect();
  }, []);
  return { page, wide };
}
