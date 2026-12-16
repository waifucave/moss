// The list's and the side panel's widths, and the handles on their edges. The handle is the shell's own Divider (MOSS Code's: a circle
// with two chevrons at the pointer's height, the whole line highlighted, arrows to move it, a double click for the default), drawn
// with MOSS's colours (window.css). A width a drag or a key press set is kept on this computer (the window's local storage) and the
// window's CSS variables carry it; under the narrow breakpoint the list folds to faces and the panel lies over the conversation, so
// neither handle is drawn there (window.css).
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { clampWidth, Divider } from "../../../../plugins/moss/plugins/shell/client/Divider";

/** The list's default width: wider than the shell's 264 px sidebar already, so it stays (the owner's "a lil larger"). */
export const LIST_DEFAULT = 300;
export const LIST_MIN = 220;
export const LIST_MAX = 440;
export const PANEL_DEFAULT = 340;
export const PANEL_MIN = 280;
export const PANEL_MAX = 600;
/** The conversation keeps at least this much between the list and the panel. */
export const CONVERSATION_MIN = 360;
export const LIST_KEY = "moss.listWidth";
export const PANEL_KEY = "moss.panelWidth";

const kept = (key: string, min: number, max: number): number | undefined => {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : undefined;
  } catch {
    return undefined;
  }
};
const keep = (key: string, px: number | undefined): void => {
  try {
    if (px === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(px));
  } catch {
    // No storage: the width holds until the window reloads.
  }
};

/** The most each may be in a window this wide, the other drawn at `other` (0 when the panel is closed). */
export function edgeLimits(win: number, other: number, min: number, max: number): { min: number; max: number } {
  return { min, max: Math.max(min, Math.min(max, win - other - CONVERSATION_MIN)) };
}

export interface Edges {
  style: CSSProperties;
  resizing: boolean;
  handles: (panelOpen: boolean) => ReactNode;
}

export function useEdges(): Edges {
  const [list, setList] = useState<number>(() => kept(LIST_KEY, LIST_MIN, LIST_MAX) ?? LIST_DEFAULT);
  const [panel, setPanel] = useState<number>(() => kept(PANEL_KEY, PANEL_MIN, PANEL_MAX) ?? PANEL_DEFAULT);
  const [win, setWin] = useState<number>(() => window.innerWidth);
  const [resizing, setResizing] = useState(false);
  // What a drag ended on, read when it ends (the state's own value is a render behind).
  const now = useRef({ list, panel });
  now.current = { list, panel };
  useEffect(() => {
    const on = () => setWin(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const handles = (panelOpen: boolean) => {
    const panelNow = panelOpen ? panel : 0;
    const l = edgeLimits(win, panelNow, LIST_MIN, LIST_MAX);
    const p = edgeLimits(win, list, PANEL_MIN, PANEL_MAX);
    return (
      <>
        <Divider
          which="sidebar" className="cl-sidebar-resizer" label="Resize the list" now={list} min={l.min} max={l.max} grows={1}
          from={() => clampWidth(list, l.min, l.max)} onStart={() => setResizing(true)} onMove={(w) => { now.current.list = w; setList(w); }}
          onEnd={(moved) => { setResizing(false); if (moved) keep(LIST_KEY, now.current.list); }}
          onReset={() => { setResizing(false); keep(LIST_KEY, undefined); setList(LIST_DEFAULT); }}
        />
        {panelOpen && (
          <Divider
            which="panel" className="cl-panel-resizer" label="Resize the side panel" now={panel} min={p.min} max={p.max} grows={-1}
            from={() => clampWidth(panel, p.min, p.max)} onStart={() => setResizing(true)} onMove={(w) => { now.current.panel = w; setPanel(w); }}
            onEnd={(moved) => { setResizing(false); if (moved) keep(PANEL_KEY, now.current.panel); }}
            onReset={() => { setResizing(false); keep(PANEL_KEY, undefined); setPanel(PANEL_DEFAULT); }}
          />
        )}
      </>
    );
  };
  // Drawn at what the window allows now (a kept width wider than a smaller window's room gives way, and is kept for a wider one).
  const listNow = clampWidth(list, LIST_MIN, Math.max(LIST_MIN, Math.min(LIST_MAX, win - CONVERSATION_MIN)));
  const panelNow = clampWidth(panel, PANEL_MIN, Math.max(PANEL_MIN, Math.min(PANEL_MAX, win - listNow - CONVERSATION_MIN)));
  return { style: { "--list-w": `${listNow}px`, "--panel-w": `${panelNow}px` } as CSSProperties, resizing, handles };
}
